# GGKD（GitHub 下载加速浏览器插件）

点击网页上的 GitHub 下载链接时，自动换成加速链接交给浏览器下载，或复制给第三方下载器。提供 Firefox 与 Chromium 两个版本，功能一致。

## 功能

- **三种点击方式**（默认「加速下载 + 复制链接」）：加速下载 + 复制链接／仅加速下载／仅复制链接。按住 Ctrl / Shift / Alt 点击保持原始直链。
- **加速源单选**：内置 9 条优质加速源（7 个 GH-Proxy 官方节点：`cdn` / `v4` / `hk` / `axisnow` / `edgeone` / 主站 / `v6`；2 个公开运营的核心社区代理：`proxy.gitwarp.com`、`api.gitproxy.dev`），链接格式 `https://<源域名>/<完整 GitHub 原始链接>`；另附第 10 条「GitHub 官方直链（不加速）」保留原链接参与对比。可添加自定义 `https://` 前缀代理、删除任意源（含内置）、一键「恢复内置」。
- **两种排序**：拖动 ⋮⋮（或聚焦后按上下方向键）手动排序，或切「测速排序」按最新测速查看排名。
- **测速样本**：公开的 64 MB GitHub 官方 Release 文件 `PortableGit-2.50.0-64-bit.7z.exe`（与工作区下载加速工具同一基准），每轮只取最多 1 MB 的稳态片段、禁用浏览器缓存，测完不留下临时缓存数据。
- **手动测速自动优选**：即使未勾选「启用加速下载」也可测速，点「测速优选」后按实际下载速度自动勾选最快源。采用「多轮短窗 + 收敛取中位数」——每源最多 3 轮独立测速，首轮从文件开头开始（与真实下载一致），后续轮换随机片段；每轮 1.2 秒稳态窗口（先丢 200 ms 建连预热），结果接近时提前结束，取中位数抵抗瞬时卡顿；单轮 4 秒、单源总预算 7 秒，每轮上限 1 MB。10 个源通常三十秒左右完成，并设有 35 秒总时间上限，坏网络也不会无限拖长。测速中途关闭再打开面板，已测结果会完整保留。仅一轮成功的数据会标 `≈` 提醒置信度较低。
- **右键菜单**：右键 GitHub 链接选「复制 GitHub 加速链接」。

识别范围：Release 附件、源码 ZIP / TAR.GZ、`codeload.github.com`、Release 资源直链（`objects.githubusercontent.com`）、带下载属性的 raw 文件与 Gist 下载。普通网页浏览、`git clone` / `git push` 不受影响。

## 安装

### Firefox
下载 `ggkd-2.1.0-beta9-firefox.xpi`：
1. 地址栏输入 `about:addons` → 右上角齿轮 →「从文件安装附加组件」，选择 `.xpi`。
2. 正式版若提示未签名，可在 `about:config` 将 `xpinstall.signatures.required` 设为 `false`，或用 Firefox 开发版；也可在 `about:debugging#/runtime/this-firefox` 临时载入 `manifest.json`（重启后需重新载入）。

### Chromium（Chrome / Edge / Brave 等）
推荐使用**解压目录** `chromium/`（包含 `manifest.json` 等文件）：
1. 地址栏输入 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 打开右上角「开发者模式」→「加载已解压的扩展程序」→ 选择 `chromium/` 目录。
3. 也可下载自签名 `ggkd-2.1.0-beta9-chromium.crx` 测试；Chrome 正式版对非商店签名的 `.crx` 有安装限制，若被拦截请用上一步的解压目录方式。

> 稳定版 Chrome 对商店外扩展有安装提示；个人测试用「加载已解压的扩展程序」最稳妥，长期分发需要上架 Chrome Web Store 或企业策略部署。

## 代理与流量

是否消耗 Clash 订阅流量，取决于 Clash 如何路由这些加速源域名：走代理节点就计入订阅流量，走直连则不计。若订阅流量有限，建议在 Clash 规则中为内置源（`*.gh-proxy.org`）及你自定义的加速源加上 `DIRECT`，让加速下载走国内直连。测速与下载遵循同一规则。

## 隐私

不收集或上传浏览记录；测速仅请求公开基准文件，最近 8 条转换记录只保存在本机浏览器存储中，可随时清空。
