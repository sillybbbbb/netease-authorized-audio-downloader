# NetEase Authorized Audio Downloader

一个 Tampermonkey 用户脚本：在歌单、专辑或歌手页面勾选歌曲，逐首短暂播放，并下载经确定性验证的音频资源。

> 仅用于你拥有或已获得明确下载授权的音频。脚本不会解密 DRM、合并加密分片或绕过付费限制。

## 特点

- 在歌单、专辑与歌手页面歌曲行中添加复选框，支持多选、全选当前可见歌曲及半选状态同步。
- 使用源码中的 `data-res-id` 精确识别歌曲，歌手优先从 `a[href*="/artist?id="]` 与歌手页标题提取，避免在专辑页将时长误判为歌手。
- 必须确认 `#g_player` 中的当前歌曲 ID 与所选 ID 完全一致。
- 在 `@run-at document-start` 提前注入 Hook（支持 CSP 回退），捕获 DOM 与离屏 `new Audio()` 元素、`fetch`、`XHR` 和媒体相关 Performance 资源，并忽略非媒体资源与非 2xx 响应。
- 每首歌预播放约 1.5 秒，仅接受 2xx 响应的 `Content-Type: audio/*`，或文件头可证明为 MP3、FLAC、M4A/MP4、AAC（ADTS）、Ogg、Opus、WAV、WebM 的资源。
- 探测阶段默认携带 `Referer` 且限制 `Range GET` 读取体积，避免大文件重复下载；不根据 CDN 域名、URL 路径或文件扩展名猜测资源类型。
- 提供可折叠/隐藏悬浮面板，支持「捕获后暂停播放」与「批量下载时静音」开关。
- `GM_download` 被扩展名白名单或权限拒绝时，自动回退到 Blob 下载。

## 安装与自动更新

1. 在 Chrome 中安装并启用 Chrome 应用商店正式版 **Tampermonkey**。
2. 打开 `chrome://extensions/` → 进入 Tampermonkey 的「详情」→ 开启 **允许用户脚本（Allow User Scripts）**（旧版 Chrome 中开启右上角「开发者模式」）。
3. 在 Chrome 中直接打开以下 Raw 链接即可触发油猴一键安装：
   `https://raw.githubusercontent.com/sillybbbbb/netease-authorized-audio-downloader/main/netease-authorized-audio-downloader.user.js`
   （也可打开 Tampermonkey 管理面板 →「实用工具」→「从 URL 安装」粘贴上述链接，或粘贴 [netease-authorized-audio-downloader.user.js](./netease-authorized-audio-downloader.user.js) 完整内容保存。）
4. 脚本头部已配置 `@updateURL` 与 `@downloadURL`，后续在油猴管理面板点击「检查用户脚本更新」或等待自动检查即可一键更新。
5. 刷新网易云页面即可使用。

## 使用

1. 等待歌单、专辑或歌手页加载完成。
2. 勾选需要下载的歌曲（切换歌单会自动清理失效勾选项）。
3. 可按需勾选「捕获后暂停播放」与「批量下载时静音」。
4. 点击右上角面板中的「下载所选」。
5. 浏览器首次批量保存时，如出现多个文件下载权限提示，请选择允许。

更详细的说明参见[中文使用说明](./网易云已授权音频下载器-使用说明.md)。

## 精确模式

脚本不会把“看起来像音频”的 URL 当作下载依据。候选资源必须同时满足：

1. 播放器已明确切换到所选歌曲 ID；
2. 资源出现在该次切换之后（且 HTTP 状态为 2xx）；
3. 响应 MIME 为 `audio/*`，或文件签名能严格证明其音频格式。

无法证明时，脚本会报告错误并跳过，不会生成伪音频文件。

## 验证

```bash
node --check netease-authorized-audio-downloader.user.js
node --test tests/unit.test.mjs
```

当前版本：`2.1.0`
