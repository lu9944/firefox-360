# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

proxy-switcher-dialog-title =
    .title = 代理服务器
    .style = min-width: 44em

proxy-switcher-dialog-description =
    在这里保存代理服务器，并从工具栏快速切换。

proxy-switcher-add =
    .label = 添加
    .accesskey = A

proxy-switcher-remove =
    .label = 删除
    .accesskey = R

proxy-switcher-editor-title = 代理服务器

proxy-switcher-name = 名称

proxy-switcher-name-placeholder =
    .placeholder = 可选

proxy-switcher-address = 地址

proxy-switcher-address-placeholder =
    .placeholder = 127.0.0.1:10808

proxy-switcher-protocol = 协议

proxy-switcher-protocol-auto = 自动识别

proxy-switcher-protocol-http = HTTP

proxy-switcher-protocol-socks5 = SOCKS5

proxy-switcher-save-preset =
    .label = 保存服务器
    .accesskey = S

proxy-switcher-bypass-title = 绕过规则

proxy-switcher-bypass-description =
    用逗号分隔需要直连的主机或网段。

proxy-switcher-bypass = 规则

proxy-switcher-bypass-placeholder =
    .placeholder = .example.org, 192.168.0.0/16

proxy-switcher-bypass-local =
    .label = 本地主机名不使用代理
    .accesskey = l

# Variables:
#   $address (String): The proxy address that is already saved.
proxy-switcher-error-duplicate =
    { $address } 已在列表中。

proxy-switcher-error-address-required =
    请先输入地址。

proxy-switcher-error-invalid-address =
    请输入有效地址，格式为 host:port 或 [IPv6]:port。

proxy-switcher-error-locked =
    代理设置由你的组织管理。

proxy-switcher-error-invalid-settings =
    已保存的代理列表无效，无法保存。

proxy-switcher-error-generic =
    无法保存代理列表。

proxy-switcher-warning-reset =
    无法读取已保存的代理列表，保存后将替换它。
