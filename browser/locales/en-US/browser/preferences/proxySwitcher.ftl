# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

proxy-switcher-dialog-title =
    .title = Proxy Servers
    .style = min-width: 44em

proxy-switcher-dialog-description =
    Save proxy servers here and switch between them from the toolbar.

proxy-switcher-add =
    .label = Add
    .accesskey = A

proxy-switcher-remove =
    .label = Remove
    .accesskey = R

proxy-switcher-editor-title = Proxy server

proxy-switcher-name = Name

proxy-switcher-name-placeholder =
    .placeholder = Optional

proxy-switcher-address = Address

proxy-switcher-address-placeholder =
    .placeholder = 127.0.0.1:10808

proxy-switcher-protocol = Protocol

proxy-switcher-protocol-auto = Auto-detect

proxy-switcher-protocol-http = HTTP

proxy-switcher-protocol-socks5 = SOCKS5

proxy-switcher-save-preset =
    .label = Save server
    .accesskey = S

proxy-switcher-bypass-title = Bypass rules

proxy-switcher-bypass-description =
    Comma-separated hosts or networks that should connect directly.

proxy-switcher-bypass = Rules

proxy-switcher-bypass-placeholder =
    .placeholder = .example.org, 192.168.0.0/16

proxy-switcher-bypass-local =
    .label = Do not proxy local hostnames
    .accesskey = l

proxy-switcher-error-address-required =
    Enter an address first.

proxy-switcher-error-invalid-address =
    Enter a valid address as host:port or [IPv6]:port.

# Variables:
#   $address (String): The proxy address that is already saved.
proxy-switcher-error-duplicate =
    { $address } is already in the list.

proxy-switcher-error-locked =
    Proxy settings are managed by your organization.

proxy-switcher-error-invalid-settings =
    The saved proxy list is invalid and could not be saved.

proxy-switcher-error-generic =
    The proxy list could not be saved.

proxy-switcher-warning-reset =
    The saved proxy list could not be read. Saving will replace it.
