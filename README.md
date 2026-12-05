# tv-sources · 中日韩港澳电视直播源

一个仓库管理所有直播源，Cloudflare Pages 负责发布。电视 App 和网页版读同一份列表，在这里改了源，两边都会同步更新。

```
你在 GitHub 改 sources/ ──┐
每天 03:17 自动拉取+测源 ──┼──► GitHub 仓库 ──► Cloudflare Pages（tv.991828.xyz）
                          │                     ├─ /            网页版播放器
                          │                     ├─ /live.m3u    通用订阅
                          │                     ├─ /live.json   影视(fongmi/TV) 直播配置
                          │                     ├─ /live.txt    TXT 订阅
                          │                     └─ /config.json 版本号、公告、App 更新
                          └──► mirror/（备用订阅，经 jsDelivr 访问）
```

## 一、第一次部署（大约 10 分钟）

### 1. 建 GitHub 仓库
1. 在 GitHub 新建仓库 `tv-sources`（公开或私有都可以；用 jsDelivr 备用线路需要**公开**）。
2. 把本文件夹里的所有文件上传进去（包括 `.github` 文件夹）。
3. 打开 `site.config.json`，确认 `siteUrl`（你的域名）和 `githubRepo`（`你的用户名/tv-sources`）正确。

### 2. 让 Actions 能写回仓库
仓库 → **Settings → Actions → General → Workflow permissions**，选 **Read and write permissions**，保存。

然后到 **Actions** 页，点左边「更新频道源」→ **Run workflow**，先手动跑一次（大约 3～8 分钟）。跑完后 `data/` 和 `mirror/` 会自动更新。

### 3. 接 Cloudflare Pages
1. Cloudflare 控制台 → **Workers 和 Pages → 创建 → Pages → 连接到 Git**，选 `tv-sources` 仓库。
2. 构建设置：
   - 框架预设：**无**
   - 构建命令：`node scripts/build.mjs`
   - 构建输出目录：`dist`
3. 部署完成后，在 **自定义域** 里绑定 `tv.991828.xyz`（域名已经在 Cloudflare，会自动加 DNS 记录）。

部署好以后打开 `https://tv.991828.xyz` 就是网页版。

## 二、日常管理源

全部可以在 GitHub 网页上直接编辑，点「Commit」后 1～2 分钟生效。

| 想做的事 | 改哪个文件 |
|---|---|
| 加自己找到的频道 / 线路 | `sources/manual.m3u` |
| 删掉不想要的频道或某条线路 | `sources/exclude.txt` |
| 把英文台名改成中文 | `sources/rename.json` |
| 开关某个地区、调整分组顺序 | `site.config.json` 的 `upstream.files`、`groupOrder` |
| 首页公告 | `site.config.json` 的 `announcement` |
| 加节目单（EPG） | `site.config.json` 的 `epg`，填 XMLTV 地址 |
| 发布新版 App 提示升级 | `site.config.json` 的 `app` |

**不要手改** `data/`、`mirror/`：它们由 Actions 自动生成。

### 自动测源规则
- 每天由 GitHub Actions 检测一遍所有线路。
- 只有**确定失效**（域名不存在、拒绝连接、404/410）**连续 3 天**才会下架。
- 403、超时这类情况，很可能是源只允许大陆或本地 IP 访问（Actions 的机器在美国），**不会下架**，网页版里显示为黄点。
- 你在 `manual.m3u` 里自己加的源默认不会被自动下架。

## 三、电视 / 手机 App 怎么用

- **影视（fongmi/TV）**：设置 → 直播 → 填 `https://tv.991828.xyz/live.json`
- **APTV / TiviMate / 其他播放器**：添加 M3U 订阅 `https://tv.991828.xyz/live.m3u`
- 主站打不开时，用备用地址：`https://gcore.jsdelivr.net/gh/i711net/tv-sources@main/mirror/live.m3u`

同名频道的多个地址在 App 里会合并成「多线路」，可以切换。

## 四、为什么网页版能播的频道比 App 少

浏览器有安全限制：
1. 网页是 https，**http 地址的源会被浏览器拦截**；
2. 很多源服务器**不允许跨域**，或者**需要特定 Referer / UA**，浏览器没法设置。

这些频道在电视 App 里可以正常播放。网页版默认只显示网页能播的频道，取消左边的勾选就能看到全部。

## 五、本地调试

需要 Node.js 20 以上：

```bash
node scripts/update.mjs --no-check   # 只拉取不测源（快）
node scripts/build.mjs               # 生成 dist/
npx serve dist                       # 本地预览网页版
```

## 版权说明

本项目只整理互联网上公开可访问的直播地址（主要来自 [iptv-org/iptv](https://github.com/iptv-org/iptv)），不托管任何音视频内容，并会自动剔除 iptv-org 版权下架名单里的频道。“公开可访问”不代表获得了转播授权，请仅供个人使用；如果你是权利人并认为某条目侵权，请提交 Issue，会尽快删除。
