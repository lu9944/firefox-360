/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";

const SETTINGS_PREF = "browser.proxy_switcher.settings";
const DETECTION_CACHE_TTL_MS = 10 * 60 * 1000;
const PROBE_CONNECT_TIMEOUT_MS = 4000;
const PROBE_READ_TIMEOUT_MS = 5000;
const PROBE_MAX_HTTP_BYTES = 8192;

// These are only used to ask the proxy endpoint how it answers. The request
// does not prove that the target is reachable through the proxy.
const PROBE_HOST = "example.com";
const PROBE_PORT = 443;

const PROXY_TYPE_DIRECT = 0;
const PROXY_TYPE_MANUAL = 1;
const PROXY_TYPE_SYSTEM = 5;

const MANUAL_PREFS = [
  "network.proxy.type",
  "network.proxy.http",
  "network.proxy.http_port",
  "network.proxy.ssl",
  "network.proxy.ssl_port",
  "network.proxy.socks",
  "network.proxy.socks_port",
  "network.proxy.socks_version",
  "network.proxy.socks_remote_dns",
  "network.proxy.socks5_remote_dns",
  "network.proxy.share_proxy_settings",
  "network.proxy.no_proxies_on",
];

const socketTransportService = Cc[
  "@mozilla.org/network/socket-transport-service;1"
].getService(Ci.nsISocketTransportService);

export class ProxySwitcherError extends Error {
  /**
   * @param {string} code Stable machine-readable error code.
   * @param {object} [details] Extra data for the UI.
   */
  constructor(code, details = {}) {
    super(code);
    this.name = "ProxySwitcherError";
    this.code = code;
    Object.assign(this, details);
  }
}

function cloneDefaults() {
  return {
    schemaVersion: 1,
    presets: [],
    bypassRules: [],
    bypassLocalNames: true,
  };
}

function normalizeHostKey(host) {
  return String(host || "")
    .trim()
    .replace(/^\[(.*)\]$/, "$1")
    .toLowerCase();
}

function normalizeBypassRule(rule) {
  return String(rule || "").trim();
}

function bypassRuleSet(rules) {
  return new Set(
    rules
      .map(normalizeBypassRule)
      .filter(Boolean)
      .map(rule => rule.toLowerCase())
  );
}

function byteArrayToAscii(bytes) {
  let result = "";
  for (let i = 0; i < bytes.length; i++) {
    result += String.fromCharCode(bytes[i]);
  }
  return result;
}

function hasHttpHeaderEnd(bytes) {
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 10 && bytes[i + 1] === 10) {
      return true;
    }
    if (
      i + 3 < bytes.length &&
      bytes[i] === 13 &&
      bytes[i + 1] === 10 &&
      bytes[i + 2] === 13 &&
      bytes[i + 3] === 10
    ) {
      return true;
    }
  }
  return false;
}

export const ProxySwitcher = {
  _activeToken: null,
  _generation: 0,
  _detectionCache: new Map(),

  /**
   * Parse and normalize an address in the form `host:port` or `[IPv6]:port`.
   *
   * @param {string} value
   * @returns {{host: string, port: number, address: string}}
   */
  parseAddress(value) {
    const input = String(value || "").trim();
    if (!input) {
      throw new ProxySwitcherError("invalid-address");
    }

    let host;
    let portText;
    if (input.startsWith("[")) {
      const end = input.indexOf("]");
      if (end < 0 || input[end + 1] !== ":") {
        throw new ProxySwitcherError("invalid-address");
      }
      host = input.slice(1, end);
      portText = input.slice(end + 2);
    } else {
      const separator = input.lastIndexOf(":");
      if (separator <= 0) {
        throw new ProxySwitcherError("invalid-address");
      }
      host = input.slice(0, separator);
      portText = input.slice(separator + 1);
      if (host.includes(":")) {
        throw new ProxySwitcherError("invalid-address");
      }
    }

    host = host.trim();
    if (!host || host.length > 253 || /[\s/?#]/.test(host)) {
      throw new ProxySwitcherError("invalid-address");
    }
    if (!/^[a-zA-Z0-9._:[\]-]+$/.test(host)) {
      throw new ProxySwitcherError("invalid-address");
    }

    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ProxySwitcherError("invalid-address");
    }

    return {
      host: host.toLowerCase(),
      port,
      address: this.formatAddress(host, port),
    };
  },

  /**
   * @param {string} host
   * @param {number} port
   * @returns {string}
   */
  formatAddress(host, port) {
    return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
  },

  /**
   * @returns {object} The stored settings, with `parseError` when the pref
   *   contains invalid JSON.
   */
  getSettings() {
    const raw = Services.prefs.getStringPref(SETTINGS_PREF, "");
    if (!raw) {
      return cloneDefaults();
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (ex) {
      return { ...cloneDefaults(), parseError: true, raw };
    }

    const settings = this._coerceSettings(parsed, false);
    return settings;
  },

  /**
   * @param {object} draft
   * @returns {object} The normalized settings that were saved.
   */
  saveSettings(draft) {
    const oldSettings = this.getSettings();
    const next = this._coerceSettings(draft, true);
    const before = this._getEffectiveSelection(oldSettings);

    Services.prefs.setStringPref(SETTINGS_PREF, JSON.stringify(next));

    if (before.mode === "preset") {
      const oldPreset = oldSettings.presets.find(p => p.id === before.presetId);
      const newPreset = next.presets.find(p => p.id === before.presetId);
      if (
        oldPreset &&
        newPreset &&
        oldPreset.host === newPreset.host &&
        oldPreset.port === newPreset.port &&
        oldPreset.protocol === newPreset.protocol
      ) {
        try {
          if (!Services.prefs.prefIsLocked("network.proxy.no_proxies_on")) {
            Services.prefs.setStringPref(
              "network.proxy.no_proxies_on",
              this._bypassString(next)
            );
          }
        } catch (ex) {
          // The settings themselves are saved; the active bypass rules are
          // picked up the next time the preset is selected.
        }
      }
    }

    return next;
  },

  /**
   * @returns {string|null} A locked pref name, if proxy settings are managed.
   */
  getLockedPref() {
    return MANUAL_PREFS.find(pref => Services.prefs.prefIsLocked(pref)) || null;
  },

  /**
   * @returns {object} The effective state derived from native prefs.
   */
  getEffectiveSelection() {
    return this._getEffectiveSelection(this.getSettings());
  },

  /**
   * Switch to a saved preset.
   *
   * @param {string} id
   * @returns {Promise<object>} The effective selection after switching.
   */
  async selectPreset(id) {
    const token = this._beginOperation();
    try {
      const settings = this.getSettings();
      const preset = settings.presets.find(p => p.id === id);
      if (!preset) {
        throw new ProxySwitcherError("not-found");
      }

      let protocol = preset.protocol;
      if (protocol === "auto") {
        const result = await this._detectWithToken(
          preset.host,
          preset.port,
          token
        );
        this._checkToken(token);
        protocol = result.protocol;
      }

      this._checkToken(token);
      this._applyPreset(preset, protocol, settings);
      return this._getEffectiveSelection(settings);
    } finally {
      if (this._activeToken === token) {
        this._activeToken = null;
      }
    }
  },

  /**
   * Switch to the system proxy or a direct connection.
   *
   * @param {"system"|"direct"} mode
   * @returns {object}
   */
  selectMode(mode) {
    const token = this._beginOperation();
    try {
      this._checkToken(token);
      if (Services.prefs.prefIsLocked("network.proxy.type")) {
        throw new ProxySwitcherError("locked", {
          pref: "network.proxy.type",
        });
      }

      let type;
      if (mode === "system") {
        type = PROXY_TYPE_SYSTEM;
      } else if (mode === "direct") {
        type = PROXY_TYPE_DIRECT;
      } else {
        throw new ProxySwitcherError("invalid-mode");
      }
      Services.prefs.setIntPref("network.proxy.type", type);
      return this._getEffectiveSelection(this.getSettings());
    } finally {
      if (this._activeToken === token) {
        this._activeToken = null;
      }
    }
  },

  /**
   * Probe an endpoint. SOCKS5 without authentication is preferred, then HTTP.
   *
   * @param {string} host
   * @param {number} port
   * @param {{force?: boolean}} [options]
   * @returns {Promise<{protocol: "http"|"socks5", cached: boolean}>}
   */
  async detect(host, port, options = {}) {
    const token = this._beginOperation();
    try {
      return await this._detectWithToken(host, port, token, options);
    } finally {
      if (this._activeToken === token) {
        this._activeToken = null;
      }
    }
  },

  /**
   * Cancel a pending probe or switch.
   */
  cancelPending() {
    const token = this._activeToken;
    if (!token) {
      return;
    }
    token.canceled = true;
    try {
      token.cancelHook?.();
    } catch (ex) {}
    for (const transport of token.transports) {
      try {
        transport.close(Ci.nsresult.NS_BINDING_ABORTED);
      } catch (ex) {}
    }
    token.transports.clear();
    token.cancelHook = null;
    if (this._activeToken === token) {
      this._activeToken = null;
    }
  },

  _beginOperation() {
    this.cancelPending();
    const token = {
      generation: ++this._generation,
      canceled: false,
      transports: new Set(),
      cancelHook: null,
    };
    this._activeToken = token;
    return token;
  },

  _checkToken(token) {
    if (token.canceled || token !== this._activeToken) {
      throw new ProxySwitcherError("canceled");
    }
  },

  async _detectWithToken(host, port, token, options = {}) {
    const key = `${normalizeHostKey(host)}:${port}`;
    if (!options.force) {
      const cached = this._detectionCache.get(key);
      if (cached && Date.now() - cached.time < DETECTION_CACHE_TTL_MS) {
        return { protocol: cached.protocol, cached: true };
      }
    }

    let socks5Error;
    try {
      await this._probeSocks5(host, port, token);
      this._checkToken(token);
      this._detectionCache.set(key, {
        protocol: "socks5",
        time: Date.now(),
      });
      return { protocol: "socks5", cached: false };
    } catch (ex) {
      if (ex instanceof ProxySwitcherError && ex.code === "canceled") {
        throw ex;
      }
      socks5Error = ex;
    }

    let httpError;
    try {
      await this._probeHttp(host, port, token);
      this._checkToken(token);
      this._detectionCache.set(key, {
        protocol: "http",
        time: Date.now(),
      });
      return { protocol: "http", cached: false };
    } catch (ex) {
      if (ex instanceof ProxySwitcherError && ex.code === "canceled") {
        throw ex;
      }
      httpError = ex;
    }

    throw new ProxySwitcherError("detect-failed", {
      socks5Code: socks5Error?.code || "unrecognized",
      httpCode: httpError?.code || "unrecognized",
    });
  },

  _openConnection(host, port, token) {
    let transport;
    try {
      transport = socketTransportService.createTransport(
        [],
        host,
        port,
        null,
        null
      );
      transport.setTimeout(
        Ci.nsISocketTransport.TIMEOUT_CONNECT,
        Math.ceil(PROBE_CONNECT_TIMEOUT_MS / 1000)
      );
      transport.setTimeout(
        Ci.nsISocketTransport.TIMEOUT_READ_WRITE,
        Math.ceil(PROBE_READ_TIMEOUT_MS / 1000)
      );
      token.transports.add(transport);

      const output = transport.openOutputStream(0, 0, 0);
      const input = transport.openInputStream(0, 0, 0);
      return { transport, output, input };
    } catch (ex) {
      if (transport) {
        try {
          transport.close(Ci.nsresult.NS_ERROR_FAILURE);
        } catch (closeEx) {}
      }
      throw this._mapProbeError(ex);
    }
  },

  _closeConnection(connection) {
    if (!connection) {
      return;
    }
    try {
      connection.input?.close();
    } catch (ex) {}
    try {
      connection.output?.close();
    } catch (ex) {}
    try {
      connection.transport?.close(Ci.nsresult.NS_OK);
    } catch (ex) {}
  },

  _writeBytes(output, bytes) {
    const binary = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
      Ci.nsIBinaryOutputStream
    );
    binary.setOutputStream(output);
    binary.writeByteArray(bytes, bytes.length);
    binary.flush();
  },

  _readBytes(connection, token, { maxBytes, complete, timeoutMs }) {
    return new Promise((resolve, reject) => {
      const binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
        Ci.nsIBinaryInputStream
      );
      binary.setInputStream(connection.input);

      const bytes = [];
      let timer;
      let settled = false;

      const finish = (error, result) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        token.cancelHook = null;
        this._closeConnection(connection);
        token.transports.delete(connection.transport);
        if (error) {
          reject(error);
        } else {
          resolve(result);
        }
      };

      timer = setTimeout(
        () => finish(new ProxySwitcherError("timeout")),
        timeoutMs
      );
      token.cancelHook = () => finish(new ProxySwitcherError("canceled"));

      const pump = () => {
        if (settled) {
          return;
        }
        if (token.canceled) {
          finish(new ProxySwitcherError("canceled"));
          return;
        }
        try {
          const available = connection.input.available();
          if (available > 0) {
            const chunk = binary.readByteArray(available);
            for (const byte of chunk) {
              bytes.push(byte);
            }
            if (bytes.length > maxBytes) {
              finish(new ProxySwitcherError("too-large"));
              return;
            }
            if (complete(bytes)) {
              finish(null, bytes);
              return;
            }
          }
          connection.input.asyncWait(pump, 0, 0, Services.tm.mainThread);
        } catch (ex) {
          finish(this._mapProbeError(ex));
        }
      };

      try {
        connection.input.asyncWait(pump, 0, 0, Services.tm.mainThread);
      } catch (ex) {
        finish(this._mapProbeError(ex));
      }
    });
  },

  async _probeSocks5(host, port, token) {
    const connection = this._openConnection(host, port, token);
    try {
      this._writeBytes(connection.output, [0x05, 0x01, 0x00]);
      const bytes = await this._readBytes(connection, token, {
        maxBytes: 2,
        complete: data => data.length >= 2,
        timeoutMs: PROBE_READ_TIMEOUT_MS,
      });
      if (bytes[0] !== 0x05) {
        throw new ProxySwitcherError("socks5-unrecognized");
      }
      if (bytes[1] === 0x00) {
        return true;
      }
      if (bytes[1] === 0xff) {
        throw new ProxySwitcherError("socks5-auth-required");
      }
      throw new ProxySwitcherError("socks5-rejected");
    } catch (ex) {
      this._closeConnection(connection);
      throw ex instanceof ProxySwitcherError ? ex : this._mapProbeError(ex);
    }
  },

  async _probeHttp(host, port, token) {
    const connection = this._openConnection(host, port, token);
    try {
      const request = `CONNECT ${PROBE_HOST}:${PROBE_PORT} HTTP/1.1\r\nHost: ${PROBE_HOST}:${PROBE_PORT}\r\n\r\n`;
      this._writeBytes(
        connection.output,
        Array.from(request, character => character.charCodeAt(0))
      );

      const bytes = await this._readBytes(connection, token, {
        maxBytes: PROBE_MAX_HTTP_BYTES,
        complete: hasHttpHeaderEnd,
        timeoutMs: PROBE_READ_TIMEOUT_MS,
      });
      const response = byteArrayToAscii(bytes);
      const status = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(response);
      if (!status) {
        throw new ProxySwitcherError("http-unrecognized");
      }

      const code = Number(status[1]);
      if (code === 200) {
        return true;
      }
      if (code === 407 && /proxy-authenticate:/i.test(response)) {
        return true;
      }
      throw new ProxySwitcherError(`http-status-${code}`);
    } catch (ex) {
      this._closeConnection(connection);
      throw ex instanceof ProxySwitcherError ? ex : this._mapProbeError(ex);
    }
  },

  _mapProbeError(error) {
    if (error instanceof ProxySwitcherError) {
      return error;
    }
    switch (error?.result) {
      case Cr.NS_ERROR_CONNECTION_REFUSED:
        return new ProxySwitcherError("refused");
      case Cr.NS_ERROR_NET_TIMEOUT:
      case Cr.NS_ERROR_NET_RESET:
        return new ProxySwitcherError("timeout");
      case Cr.NS_BASE_STREAM_CLOSED:
        return new ProxySwitcherError("closed");
      default:
        return new ProxySwitcherError("unrecognized", {
          cause: error?.message,
        });
    }
  },

  _applyPreset(preset, protocol, settings) {
    const locked = MANUAL_PREFS.find(pref => Services.prefs.prefIsLocked(pref));
    if (locked) {
      throw new ProxySwitcherError("locked", { pref: locked });
    }

    const bypass = this._bypassString(settings);
    const values =
      protocol === "socks5"
        ? {
            strings: {
              "network.proxy.socks": preset.host,
              "network.proxy.http": "",
              "network.proxy.ssl": "",
              "network.proxy.no_proxies_on": bypass,
            },
            ints: {
              "network.proxy.socks_port": preset.port,
              "network.proxy.http_port": 0,
              "network.proxy.ssl_port": 0,
              "network.proxy.socks_version": 5,
            },
            bools: {
              "network.proxy.share_proxy_settings": false,
              "network.proxy.socks_remote_dns": true,
              "network.proxy.socks5_remote_dns": true,
            },
          }
        : {
            strings: {
              "network.proxy.http": preset.host,
              "network.proxy.ssl": preset.host,
              "network.proxy.socks": "",
              "network.proxy.no_proxies_on": bypass,
            },
            ints: {
              "network.proxy.http_port": preset.port,
              "network.proxy.ssl_port": preset.port,
              "network.proxy.socks_port": 0,
            },
            bools: {
              "network.proxy.share_proxy_settings": false,
            },
          };

    for (const [name, value] of Object.entries(values.strings)) {
      Services.prefs.setStringPref(name, value);
    }
    for (const [name, value] of Object.entries(values.ints)) {
      Services.prefs.setIntPref(name, value);
    }
    for (const [name, value] of Object.entries(values.bools)) {
      Services.prefs.setBoolPref(name, value);
    }
    // Set the mode last so that the proxy service observes a complete manual
    // configuration when it reacts to network.proxy.type.
    Services.prefs.setIntPref("network.proxy.type", PROXY_TYPE_MANUAL);
  },

  _getEffectiveSelection(settings) {
    const type = Services.prefs.getIntPref(
      "network.proxy.type",
      PROXY_TYPE_DIRECT
    );
    if (type === PROXY_TYPE_DIRECT) {
      return { mode: "direct" };
    }
    if (type === PROXY_TYPE_SYSTEM) {
      return { mode: "system" };
    }
    if (type !== PROXY_TYPE_MANUAL) {
      return { mode: "custom", type };
    }

    const http = this._hostKey(
      Services.prefs.getStringPref("network.proxy.http", "")
    );
    const ssl = this._hostKey(
      Services.prefs.getStringPref("network.proxy.ssl", "")
    );
    const socks = this._hostKey(
      Services.prefs.getStringPref("network.proxy.socks", "")
    );
    const httpPort = Services.prefs.getIntPref("network.proxy.http_port", 0);
    const sslPort = Services.prefs.getIntPref("network.proxy.ssl_port", 0);
    const socksPort = Services.prefs.getIntPref("network.proxy.socks_port", 0);
    const socksVersion = Services.prefs.getIntPref(
      "network.proxy.socks_version",
      5
    );
    const share = Services.prefs.getBoolPref(
      "network.proxy.share_proxy_settings",
      false
    );
    const actualBypass = bypassRuleSet(
      Services.prefs.getStringPref("network.proxy.no_proxies_on", "").split(",")
    );
    const expectedBypass = bypassRuleSet(
      settings.bypassRules.concat(settings.bypassLocalNames ? ["<local>"] : [])
    );

    const bypassMatches =
      actualBypass.size === expectedBypass.size &&
      [...actualBypass].every(rule => expectedBypass.has(rule));

    for (const preset of settings.presets) {
      if (share) {
        continue;
      }
      const host = normalizeHostKey(preset.host);
      const httpMatch =
        http === host &&
        ssl === host &&
        httpPort === preset.port &&
        sslPort === preset.port &&
        !socks &&
        socksPort === 0;
      const socksMatch =
        socks === host &&
        socksPort === preset.port &&
        socksVersion === 5 &&
        !http &&
        !ssl &&
        httpPort === 0 &&
        sslPort === 0;

      let protocol = null;
      if (preset.protocol === "http" && httpMatch) {
        protocol = "http";
      } else if (preset.protocol === "socks5" && socksMatch) {
        protocol = "socks5";
      } else if (preset.protocol === "auto") {
        if (httpMatch) {
          protocol = "http";
        } else if (socksMatch) {
          protocol = "socks5";
        }
      }

      if (protocol && bypassMatches) {
        return {
          mode: "preset",
          presetId: preset.id,
          name: preset.name,
          host: preset.host,
          port: preset.port,
          protocol,
        };
      }
    }

    return { mode: "custom" };
  },

  _hostKey(value) {
    return normalizeHostKey(value);
  },

  _bypassString(settings) {
    const rules = settings.bypassRules.map(normalizeBypassRule).filter(Boolean);
    if (
      settings.bypassLocalNames &&
      !rules.some(rule => rule.toLowerCase() === "<local>")
    ) {
      rules.push("<local>");
    }
    return rules.join(",");
  },

  _coerceSettings(input, strict) {
    const settings = cloneDefaults();
    if (!input || typeof input !== "object") {
      if (strict) {
        throw new ProxySwitcherError("invalid-settings");
      }
      return settings;
    }

    const seenAddresses = new Set();
    const seenIds = new Set();
    const presets = Array.isArray(input.presets) ? input.presets : [];
    for (const rawPreset of presets) {
      try {
        const preset = this._coercePreset(rawPreset, seenAddresses, seenIds);
        settings.presets.push(preset);
      } catch (ex) {
        if (strict) {
          throw ex;
        }
      }
    }

    let rules = input.bypassRules;
    if (typeof rules === "string") {
      rules = rules.split(",");
    }
    if (Array.isArray(rules)) {
      settings.bypassRules = [
        ...new Set(rules.map(normalizeBypassRule).filter(Boolean)),
      ];
    }

    if (typeof input.bypassLocalNames === "boolean") {
      settings.bypassLocalNames = input.bypassLocalNames;
    }

    return settings;
  },

  _coercePreset(raw, seenAddresses, seenIds) {
    if (!raw || typeof raw !== "object") {
      throw new ProxySwitcherError("invalid-preset");
    }

    let host;
    let port;
    if (raw.address) {
      const parsed = this.parseAddress(raw.address);
      host = parsed.host;
      port = parsed.port;
    } else {
      host = normalizeHostKey(raw.host);
      port = Number(raw.port);
      if (
        !host ||
        host.length > 253 ||
        /[\s/?#]/.test(host) ||
        !/^[a-zA-Z0-9._:[\]-]+$/.test(host)
      ) {
        throw new ProxySwitcherError("invalid-address");
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ProxySwitcherError("invalid-address");
      }
    }

    const addressKey = `${host}:${port}`;
    if (seenAddresses.has(addressKey)) {
      throw new ProxySwitcherError("duplicate", {
        address: this.formatAddress(host, port),
      });
    }
    seenAddresses.add(addressKey);

    let id = String(raw.id || "").trim();
    if (!id || seenIds.has(id)) {
      id = Services.uuid.generateUUID().toString().replace(/[{}]/g, "");
    }
    seenIds.add(id);

    const protocol = ["auto", "http", "socks5"].includes(raw.protocol)
      ? raw.protocol
      : "auto";

    return {
      id,
      name: String(raw.name || "")
        .trim()
        .slice(0, 100),
      host,
      port,
      protocol,
    };
  },
};
