# NetEase Authorized Audio Downloader

一个 Tampermonkey 用户脚本：在歌单中勾选歌曲，逐首短暂播放，并下载经确定性验证的音频资源。

> 仅用于你拥有或已获得明确下载授权的音频。脚本不会解密 DRM、合并加密分片或绕过付费限制。

## 特点

- 在歌单行中添加复选框，支持多选和全选当前可见歌曲。
- 使用源码中的 `data-res-id` 精确识别歌曲。
- 必须确认 `#g_player` 中的当前歌曲 ID 与所选 ID 完全一致。
- 每首歌预播放约 1.5 秒，只检查本次播放产生的新请求。
- 捕获 media、fetch、XHR 和 Performance 资源。
- 只接受 `Content-Type: audio/*`，或文件头可证明为 MP3、FLAC、M4A、AAC、Ogg、WAV 的资源。
- 不根据 CDN 域名、URL 路径或文件扩展名猜测资源类型。
- `GM_download` 被扩展名白名单或权限拒绝时，自动回退到 Blob 下载。

## 安装

1. 在 Chrome 中安装并启用 Tampermonkey。
2. 打开 [netease-authorized-audio-downloader.user.js](./netease-authorized-audio-downloader.user.js)。
3. 将文件完整内容粘贴到 Tampermonkey 新脚本中并保存。
4. 刷新歌单页面。

## 使用

1. 等待歌单加载完成。
2. 勾选需要下载的歌曲。
3. 点击右上角面板中的“下载所选”。
4. 浏览器首次批量保存时，如出现多个文件下载权限提示，请选择允许。

更详细的说明参见[中文使用说明](./网易云已授权音频下载器-使用说明.md)。

## 精确模式

脚本不会把“看起来像音频”的 URL 当作下载依据。候选资源必须同时满足：

1. 播放器已明确切换到所选歌曲 ID；
2. 资源出现在该次切换之后；
3. 响应 MIME 为 `audio/*`，或文件签名能证明其音频格式。

无法证明时，脚本会报告错误并跳过，不会生成伪音频文件。

## 验证

```bash
node --check netease-authorized-audio-downloader.user.js
```

当前版本：`2.0.0`
