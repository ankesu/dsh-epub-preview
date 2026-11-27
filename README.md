# dsh-epub-preview

在 DeepSeek Harness（DSH）右侧文档预览里直接读 `.epub`：不转 PDF、不依赖外部阅读器，自带解压与解析，章节、目录、图片、内嵌音频都能看能听。

## 特性

- **纯前端解析**：自包含的 ZIP / OPF / NAV 解析器，用浏览器原生 `DecompressionStream` 解压，不依赖 `epub.js` 或任何 CDN。
- **章节与目录**：读取 NAV 或 NCX，自动生成章节目录，支持上一章 / 下一章。
- **图片**：章节内图片自动内联为 data URL，沙箱 iframe 里也能显示。
- **内嵌音频**：`<audio>` 转成 Blob URL 播放，支持 EPUB3 里嵌的歌曲、朗读。
- **阅读设置**：字号调节。
- **离线性**：打开书之后不联网也能翻。

## 安装

```bash
pnpm config set registry https://registry.npmmirror.com/
dsh plugin --profile web add dsh-epub-preview
```

或在 DSH 的插件市场里搜索 `dsh-epub-preview` 安装。

安装后刷新页面，在文件树或聊天附件里点开 `.epub` 即可。

## 使用

- 右侧预览面板会接管 `.epub`，显示目录下拉、章节正文、上一章 / 下一章、字号按钮。
- 内嵌音频会显示播放器，点播放即可（Blob URL，同源）。
- 目录优先读 EPUB3 的 `nav.xhtml`，回退到 EPUB2 的 `toc.ncx`。

## 限制

- 不支持 DRM 加密的 EPUB。
- 不执行书内 JavaScript（安全考虑）。
- 极老的 EPUB2 且无 NCX 的书只能顺序翻章。

## 实现说明

`lib/client.js` 是一个自包含的客户端模块：

1. 读取 `META-INF/container.xml` 找到 OPF；
2. 解析 manifest / spine / nav / ncx；
3. 用 `DecompressionStream('deflate-raw')` 逐项解压；
4. 按 spine 渲染章节，图片转 data URL、音频转 Blob URL；
5. 通过 `documentPreviews.register` 注册 `epub` 实现。

宿主侧 `lib/index.js` 为空实现，仅用于 bundle 入口。

## 许可

MIT。
