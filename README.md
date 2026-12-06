# dsh-epub-preview

> EPUB reading workbench for the DeepSeek Harness document preview.
>
> DSH 文档预览里的 EPUB 阅读工作台：多栏排版、整页翻页、目录、划词高亮/笔记、书签、书架。

## 功能

- **多栏阅读**：单栏 / 双栏 / 三栏可切（工具栏循环，或设置抽屉选择），栏宽随侧栏宽度实时重排
- **整页翻页**：鼠标滚轮、← →、工具栏 ◀ ▶，一次翻一整屏
- **排版**：字号、行距、字体（宋体/黑体/楷体）、栏间距、主题（白底/牛皮纸/护眼绿），改了就地重排
- **目录抽屉**：章节目录随手开合
- **划词**：问一问 / 黄色高亮 / 绿 / 蓝 / 写笔记 / 复制
- **问一问**：把选中文字（可选附带前后各 180 字上下文）打包成书摘，插入当前会话的输入框（不自动发送）；默认只问「这个词/这句在原文里啥意思」
- **笔记**：高亮可写批注，鼠标悬浮直接看笔记，笔记抽屉可跳回原文
- **书签**：收藏当前页、跳回、删除
- **图片灯箱**：点图放大
- **书架**：读取 Calibre `metadata.db`，封面墙 + 书名/作者搜索 + 分类筛选 + 最近打开 + 按入库时间排序
- **数据落在 NAS**：每本书目录的 `epub-workbench.json`，外加 `DSH_HOME/epub-workbench/kv/` 的跨书状态

## 安装

```bash
# 从 GitHub 装
dsh plugin --profile web add github:ankesu/dsh-epub-preview

# 或在本地目录
dsh plugin --profile web add file:/path/to/dsh-epub-preview
```

装完刷新页面：打开任意 EPUB，右侧文档预览就是阅读工作台；「开始」页会多一个「书架」入口。

## 配置

```yaml
- insert:
    - id: epub-preview
      name: dsh-epub-preview
```

插件本身无必填配置。书架读取的 Calibre 库路径既可直接用默认值，也可由同作者的另一插件 `dsh-epub-workbench` 的宿主接口提供（见该插件 README）。

## 说明

- 客户端插件，纯浏览器运行；不注册 Tool、不碰模型。
- 阅读偏好（字号/行距/字体/栏数等）存在浏览器 localStorage；高亮、笔记、书签同时写 NAS。
- 依赖 DSH 的客户端槽位：`sidebar.right.tab.document`（文档正文）、`sidebar.right.pane.tab`（书架标签）、`sidebar.right.tab.guide.entry`（开始页入口）。

## 许可

MIT。EPUB 版权归原书作者与出版方；本插件只负责解析与排版。
