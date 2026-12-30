<div align="center">

# GGKD · GitHub 下载加速

**点一下 GitHub 下载链接，自动换用更快的线路；不用改链接，也不用开代理。**

[![版本](https://img.shields.io/github/v/release/luxxcas/gh-gkd?style=flat-square&label=版本)](https://github.com/luxxcas/gh-gkd/releases/latest)
[![Firefox](https://img.shields.io/badge/Firefox-142%2B-ff7139?style=flat-square)](https://github.com/luxxcas/gh-gkd/releases/latest)
[![Chrome / Edge](https://img.shields.io/badge/Chrome%20%2F%20Edge-支持-4285f4?style=flat-square)](https://github.com/luxxcas/gh-gkd/releases/latest)
[![协议](https://img.shields.io/badge/协议-GPL--3.0-2da44e?style=flat-square)](LICENSE)

</div>

<table>
<tr>
<td width="76%" valign="top">

> 下载 GitHub 上的安装包、源码包总是转圈，或者只有几十 KB/s？装好 GGKD 后，照常点下载就行，剩下的交给它。

### 它能帮你做什么

- **一键加速**：在 GitHub 页面点击 Release 附件、源码 ZIP / TAR.GZ 等下载链接，自动换成加速地址交给浏览器下载，并顺手复制加速链接，方便粘贴到下载工具里。
- **自动挑最快的线路**：点一下「测速并优选」，它会实测每条线路当前的速度并自动选中最快的一条；也可以只测某一条、拖动排序，或添加自己的线路。
- **按习惯来点**：默认「加速下载 + 复制链接」，也能改成「仅加速下载」或「仅复制链接」；按住 `Ctrl` / `Shift` / `Alt`（Mac 为 `⌘` / `⇧` / `⌥`）再点，临时走原始直链。
- **用着省心**：亮色 / 暗色主题、最近加速记录、配置导出与导入；只提醒**正式版**更新，不会被内部测试版打扰。

</td>
<td width="24%" valign="top" align="center">

<img src="docs/preview.png" width="220" style="max-width:100%;height:auto;" alt="GGKD 插件界面">

</td>
</tr>
</table>

## 怎么装

下载请认准 [最新版本](https://github.com/luxxcas/gh-gkd/releases/latest) 页面里的文件。

### Firefox

1. 在[最新版本页面](https://github.com/luxxcas/gh-gkd/releases/latest)下载文件名以 `-firefox-sideload-signed.xpi` 结尾的安装包（**Mozilla 签名 · 自分发版，非商店上架**；重启后保留，有新版本会自动更新）。
2. 地址栏输入 `about:addons` → 右上角齿轮 →「从文件安装附加组件」，选中刚下载的文件即可；也可以直接把文件拖进 Firefox 窗口。
3. 也可用 Firefox 附加组件商店版，二选一安装即可，不要同时装两份。

### Chrome / Edge / Brave

1. 在[最新版本页面](https://github.com/luxxcas/gh-gkd/releases/latest)下载文件名以 `-chromium.zip` 结尾的侧载包并解压。
2. 地址栏输入 `chrome://extensions`（Edge 为 `edge://extensions`）。
3. 打开右上角「开发者模式」→「加载已解压的扩展程序」→ 选择解压出来的文件夹。

> 新版 Chrome 也支持在开启「开发者模式」后，直接把 `.zip` 拖到扩展程序页面安装，无需手动解压；请保持开发者模式开启，关掉后插件会被停用，重新打开即可恢复。
> 侧载版不会自动更新，请留意插件内的新版本提醒并手动重装。从旧测试版升级时，沿用同一个解压文件夹即可自动覆盖，不会产生两份插件；设置也可以先在设置页「导出配置」，装好后再导入。

## 常见问题

**一定要开 Clash 或代理软件吗？** 不需要。内置线路多数在国内可直连使用。通常分流规则不会把加速源计入订阅流量，如果担心流量消耗可以在代理规则中把加速源（例如 `*.gh-proxy.org`）设为直连（`DIRECT`）。

**测速会耗很多流量吗？** 一次全测约 40～90 MB，只在手动点「测速并优选」或单条「测速」时进行，平时不会自动跑。按流量计费的话，少测几次或设为直连即可。

**测出来的速度和实际下载差很多？** 免费线路本身会波动，测速只能代表当时那一刻；用下载工具多路并发时通常会更快。把鼠标停在速度上可以看到波动范围，测速结果仅供参考。

**会不会记录我访问了哪些网页？** 不会。不收集、不上传任何浏览记录；最近 8 条转换记录只保存在你本机浏览器里，可随时清空。请勿用它下载私有仓库或携带账号凭据的文件。

**为什么有时候某条线路会失败？** 公开免费线路随时可能临时维护或拥塞，点「测速并优选」重新选一条即可；也可以「恢复内置源」补回被删掉的线路。

## 给作者打Call

[给作者打Call](src/icons/author-reward-code.png)  
Buy Me a ~~Coffee~~ Mixue

<img src="src/icons/author-reward-code.png" width="220" alt="作者赞赏码">

## 开源协议

本项目以 [GNU GPL v3.0](LICENSE) 协议开源，欢迎自由使用、修改与分发。
