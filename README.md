# GitHub 下载加速（Firefox 插件）

点击网页上的 GitHub 下载链接时，自动换成加速链接交给 Firefox 下载，或复制给第三方下载器。

## 功能

- **三种点击方式**（默认「加速下载 + 复制链接」）：加速下载 + 复制链接／仅加速下载／仅复制链接。按住 Ctrl / Shift / Alt 点击保持原始直链。
- **加速源单选**：内置 `hk` / `cdn` / `edgeone` / `v4` / `gh-proxy.org` 五个官方节点，链接格式为 `https://<源域名>/<完整 GitHub 原始链接>`。可添加自定义 `https://` 前缀代理、删除任意源（含内置）、一键「恢复内置」。
- **两种排序**：拖动 ⋮⋮ 手动排序，或切「测速排序」按最新测速查看排名。
- **两档手动测速**：
  - **轻量测速**（默认）：每源只请求约 1 KB，合计约 5 KB，按延迟（响应速度）自动优选，几乎不耗流量。
  - **吞吐测速**：每源串行取 2 × 1 MB 随机片段，合计约 10 MB，按实际下载速度自动优选；串行避免多个源互相抢带宽。
- **右键菜单**：右键 GitHub 链接选「复制 GitHub 加速链接」。

识别范围：Release 附件、源码 ZIP / TAR.GZ、`codeload.github.com`、Release 资源直链（`objects.githubusercontent.com`）、带下载属性的 raw 文件与 Gist 下载。普通网页浏览、`git clone` / `git push` 不受影响。

## 安装

从 Release 下载 `gh-download-accelerator-2.1.0-beta1.xpi`：

1. Firefox 地址栏输入 `about:addons` → 右上角齿轮 →「从文件安装附加组件」，选择 `.xpi`。
2. 若正式版提示未签名，可在 `about:config` 将 `xpinstall.signatures.required` 设为 `false`，或使用 Firefox Developer Edition / Nightly；也可在 `about:debugging#/runtime/this-firefox` 临时载入 `manifest.json`（重启后需重新载入）。

## 代理与流量

是否消耗 Clash 订阅流量，取决于 Clash 如何路由这些加速源域名：走代理节点就计入订阅流量，走直连则不计。若订阅流量有限，建议在 Clash 规则中为内置源（`*.gh-proxy.org`）及你自定义的加速源加上 `DIRECT`，让加速下载走国内直连。测速与下载遵循同一规则。

## 隐私

不收集或上传浏览记录；测速仅请求公开基准文件，最近 8 条转换记录只保存在本机浏览器存储中，可随时清空。
