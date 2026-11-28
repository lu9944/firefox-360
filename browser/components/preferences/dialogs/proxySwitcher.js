/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { ProxySwitcher, ProxySwitcherError } = ChromeUtils.importESModule(
  "moz-src:///browser/modules/ProxySwitcher.sys.mjs"
);

var gProxySwitcherDialog = {
  presets: [],
  editingId: null,
  lockedPref: null,

  init() {
    const settings = ProxySwitcher.getSettings();
    this.presets = settings.presets.map(preset => ({ ...preset }));
    this.lockedPref = ProxySwitcher.getLockedPref();

    this.list = document.getElementById("proxyPresets");
    this.nameInput = document.getElementById("presetName");
    this.addressInput = document.getElementById("presetAddress");
    this.protocolInput = document.getElementById("presetProtocol");
    this.bypassInput = document.getElementById("bypassRules");
    this.bypassLocalInput = document.getElementById("bypassLocalNames");
    this.errorNode = document.getElementById("proxySwitcherError");

    this.bypassInput.value = settings.bypassRules.join(", ");
    this.bypassLocalInput.checked = settings.bypassLocalNames;

    this.list.addEventListener("select", () => this.onListSelect());
    document
      .getElementById("addPreset")
      .addEventListener("command", () => this.startNew());
    document
      .getElementById("removePreset")
      .addEventListener("command", () => this.removeSelected());
    document
      .getElementById("savePreset")
      .addEventListener("command", () => this.savePreset());
    this.addressInput.addEventListener("input", () => this.clearError());

    document
      .getElementById("ProxySwitcherDialog")
      .addEventListener("beforeaccept", event => {
        if (!this.onAccept()) {
          event.preventDefault();
        }
      });

    if (this.lockedPref) {
      this.setLocked();
    }

    if (settings.parseError) {
      this.showError("proxy-switcher-warning-reset");
    }

    this.render().then(() => {
      if (this.presets.length) {
        this.list.selectedIndex = 0;
        this.loadPreset(this.presets[0].id);
      } else {
        this.startNew();
      }
    });
  },

  setLocked() {
    for (const id of [
      "addPreset",
      "removePreset",
      "savePreset",
      "presetName",
      "presetAddress",
      "presetProtocol",
      "bypassRules",
      "bypassLocalNames",
    ]) {
      document.getElementById(id).disabled = true;
    }
    document
      .getElementById("ProxySwitcherDialog")
      .getButton("accept").disabled = true;
    this.showError("proxy-switcher-error-locked");
  },

  async render() {
    this.list.textContent = "";

    for (const preset of this.presets) {
      const item = document.createXULElement("richlistitem");
      item.className = "proxy-preset-item";
      item.setAttribute("value", preset.id);

      const box = document.createXULElement("vbox");
      const name = document.createXULElement("label");
      name.className = "proxy-preset-name";
      name.textContent =
        preset.name || ProxySwitcher.formatAddress(preset.host, preset.port);

      const details = document.createXULElement("label");
      details.className = "proxy-preset-address";
      const protocol = await this.formatLabel(
        `proxy-switcher-protocol-${preset.protocol}`
      );
      details.textContent = `${ProxySwitcher.formatAddress(
        preset.host,
        preset.port
      )} · ${protocol}`;

      box.append(name, details);
      item.append(box);
      this.list.append(item);
    }

    this.updateButtons();
  },

  async formatLabel(id) {
    const [message] = await document.l10n.formatMessages([{ id }]);
    return (
      message.attributes?.find(attribute => attribute.name === "label")
        ?.value ||
      message.value ||
      ""
    );
  },

  updateButtons() {
    document.getElementById("removePreset").disabled =
      !!this.lockedPref || !this.list.selectedItem;
  },

  onListSelect() {
    const item = this.list.selectedItem;
    this.updateButtons();
    if (item) {
      this.loadPreset(item.getAttribute("value"));
    }
  },

  loadPreset(id) {
    const preset = this.presets.find(candidate => candidate.id === id);
    if (!preset) {
      return;
    }
    this.editingId = preset.id;
    this.nameInput.value = preset.name;
    this.addressInput.value = ProxySwitcher.formatAddress(
      preset.host,
      preset.port
    );
    this.protocolInput.value = preset.protocol;
    this.clearError();
  },

  startNew() {
    this.editingId = null;
    this.list.clearSelection();
    this.nameInput.value = "";
    this.addressInput.value = "";
    this.protocolInput.value = "auto";
    this.updateButtons();
    this.clearError();
    this.addressInput.focus();
  },

  savePreset() {
    this.clearError();

    const address = this.addressInput.value.trim();
    if (!address) {
      this.showError("proxy-switcher-error-address-required");
      this.addressInput.focus();
      return false;
    }

    let parsed;
    try {
      parsed = ProxySwitcher.parseAddress(address);
    } catch (ex) {
      this.showError("proxy-switcher-error-invalid-address");
      this.addressInput.focus();
      return false;
    }

    const duplicate = this.presets.find(
      preset =>
        preset.id !== this.editingId &&
        preset.host === parsed.host &&
        preset.port === parsed.port
    );
    if (duplicate) {
      this.showError("proxy-switcher-error-duplicate", {
        address: parsed.address,
      });
      this.addressInput.focus();
      return false;
    }

    const name = this.nameInput.value.trim();
    const protocol = this.protocolInput.value;
    if (this.editingId) {
      const preset = this.presets.find(
        candidate => candidate.id === this.editingId
      );
      if (preset) {
        Object.assign(preset, {
          name,
          host: parsed.host,
          port: parsed.port,
          protocol,
        });
      }
    } else {
      this.editingId = Services.uuid
        .generateUUID()
        .toString()
        .replace(/[{}]/g, "");
      this.presets.push({
        id: this.editingId,
        name,
        host: parsed.host,
        port: parsed.port,
        protocol,
      });
    }

    if (!this.persistDraft()) {
      return false;
    }

    this.render().then(() => {
      const item = [...this.list.children].find(
        child => child.getAttribute("value") === this.editingId
      );
      if (item) {
        this.list.selectedItem = item;
      }
    });
    return true;
  },

  persistDraft() {
    const bypassRules = this.bypassInput.value
      .split(",")
      .map(rule => rule.trim())
      .filter(Boolean);

    try {
      ProxySwitcher.saveSettings({
        schemaVersion: 1,
        presets: this.presets,
        bypassRules,
        bypassLocalNames: this.bypassLocalInput.checked,
      });
      return true;
    } catch (ex) {
      this.showErrorFor(ex);
      return false;
    }
  },

  removeSelected() {
    const item = this.list.selectedItem;
    if (!item) {
      return;
    }
    const id = item.getAttribute("value");
    this.presets = this.presets.filter(preset => preset.id !== id);
    if (this.editingId === id) {
      this.editingId = null;
    }
    this.render().then(() => {
      if (this.presets.length) {
        this.list.selectedIndex = 0;
        this.loadPreset(this.presets[0].id);
      } else {
        this.startNew();
      }
    });
  },

  onAccept() {
    if (this.lockedPref) {
      return false;
    }

    if (this.addressInput.value.trim() && !this.savePreset()) {
      return false;
    }

    return this.persistDraft();
  },

  showErrorFor(error) {
    if (!(error instanceof ProxySwitcherError)) {
      this.showError("proxy-switcher-error-generic");
      return;
    }
    const ids = {
      "invalid-address": "proxy-switcher-error-invalid-address",
      "invalid-preset": "proxy-switcher-error-invalid-address",
      duplicate: "proxy-switcher-error-duplicate",
      locked: "proxy-switcher-error-locked",
      "invalid-settings": "proxy-switcher-error-invalid-settings",
    };
    this.showError(ids[error.code] || "proxy-switcher-error-generic", {
      address: error.address || "",
    });
  },

  showError(id, args = {}) {
    document.l10n.setAttributes(this.errorNode, id, args);
    this.errorNode.hidden = false;
  },

  clearError() {
    this.errorNode.hidden = true;
  },
};

document.addEventListener("DOMContentLoaded", () => {
  gProxySwitcherDialog.init();
});
