# 桌面端多格式文件内嵌预览契约与避坑清单 v1

> 最新编辑时间：2026-12-08 10:08 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）在电子表格内嵌预览之外，扩展支持 **PDF / 文本与代码 / Word (`.docx`) / PPT (`.pptx` 轻量浏览) / ZIP 压缩包 / SVG / 补齐音频** 的产品拍板口径、负向红线与实测踩坑经验，供 Android / HarmonyOS / iOS / Web 对齐参考。

## 1. 产品拍板与负向红线（DO NOTs）

1. **零重型第三方依赖 + 按需懒加载分包**：
   - 不引入 `pdf.js`、`mammoth`、`jszip`、`highlight.js` 等重型包；4 个新增预览组件（`ArkmePdfViewer`、`ArkmeCodeTextViewer`、`ArkmeDocxPptxViewer`、`ArkmeZipViewer`）均通过 `React.lazy(() => import(...))` 独立分包输出到 `lib/standalone-chunks/`（单块仅 1.5–9.6 KB），零启动包体负担。
2. **禁止原始 `files/local` 直连 PDF `<iframe>`**：
   - `/files/local` 响应头携带 `Content-Security-Policy: sandbox; default-src 'none'` 与 `Content-Disposition: attachment`，直连 `<iframe>` 必白屏；必须先 `fetch` 校验 `%PDF-` 魔数后构造 `Blob` URL 挂载并卸载时 `URL.revokeObjectURL`。
3. **禁止直接注入 SVG 源码或 OOXML 嵌入 SVG**：
   - `.svg` 文件必须经魔数/结构校验后转为 `Blob` URL 仅用 `<img src={blobUrl}>` 渲染（天然阻断内联 `<script>` 与外部资源）；DOCX/PPTX 内嵌图片只允许按魔数校验过的安全位图（`png/jpeg/gif/webp/bmp`），拒绝内嵌 SVG 与外链 URL。
4. **禁止保留 Markdown / 电子表格被新引擎劫持**：
   - `.md`/`.markdown` 继续走既有 `MarkdownText` 引擎（上限 2 MB）；`.xlsx`/`.xlsm`/`.csv`/`.tsv`/`.xls` 继续走既有电子表格引擎。
5. **ZIP 严格限制单层展开（禁止递归嵌套）**：
   - 仅解析 Central Directory（上限 2,000 条），隐藏 `__MACOSX/` 与 `._*` 噪声、拦截 `../` 路径穿越、对加密条目显示 `🔒 已加密` 并拒绝内嵌解压；点击条目仅允许单文件有界解压（≤ 25 MB），**严禁展开压缩包内的 `.zip`/`.rar`/`.7z`**。
6. **体积与旧格式门禁**：
   - `≤ 20 MB`（文本/代码/SVG `≤ 5 MB`）自动下载并秒开；`20–30 MB` 必须先展示确认卡，用户点「打开」后再下载（即使存在上下文 `mediaUrl` 与 `openLocalFile=true`）；`> 30 MB`、加密文档及旧版二进制（`.doc`/`.ppt`/`.xls`/`.rar`/`.7z`/`.tar`/`.gz`）给出明确中文指引并走本机打开/另存为。

## 2. 关键交互与视觉口径

- **PDF**：独立 `Blob` URL `<iframe>` 内嵌查看，顶部复用统一工具栏（文件名/大小/本机打开/另存为/打开文件夹/关闭）。
- **文本与代码**（`.txt/.log/.json/.yaml/.xml/.toml/.ini/.sql/.py/.ts/.js/.go/.rs/.swift/.java/.sh/.diff/Dockerfile/Makefile` 等）：UTF-8 BOM / UTF-16 / UTF-8 / GB18030 防乱码解码、二进制 NUL 拦截、行号、纯 React 轻量语法着色（零 `dangerouslySetInnerHTML`）、文内搜索与上下跳转、JSON 格式化切换、自动换行切换、一键复制全文。
- **Word (`.docx`)**：标题、加粗/斜体/下划线/删除线/等宽/安全色值、安全外链（仅 `http/https/mailto`）、有序/无序列表、合并单元格表格（`gridSpan` + `vMerge`）、安全位图、文内搜索与复制全文。
- **PPT (`.pptx`)**：顶部温和提示条「轻量浏览模式」、按 `presentation.xml` 真实页序卡片流展示每页标题/要点/表格/安全位图、演讲者备注显示/隐藏切换（展开时按钮为「隐藏备注」，收起时为「显示备注」）。
- **ZIP**：顶部筛选框、目录与文件图标/体积/加密徽标，点击可预览条目（表格/PDF/DOCX/PPTX/Markdown(≤2MB)/代码/图片/SVG/音频）内嵌查看，顶部 `← 返回压缩包` 返回目录；切换不同 ZIP 文件时自动重置筛选与内嵌选中态。
- **音频补齐**：`arkmeCanInlineLocalFile` 补齐 `flac`、`aac`、`opus` 及常见 `audio/x-m4a`/`x-wav`/`x-flac` MIME。

## 3. 核心源码锚点（零后端改动）

- `src/file-transfer-contract.ts`（音频内联白名单补齐）
- `src/client/ooxml-zip.ts`（共享 ZIP/ZIP64、GB18030 文件名、防死锁取消有界解压、防 XXE XML 解析与安全链接/位图魔数校验）
- `src/client/rich-file-preview.ts`（统一分类/门禁、保字面量 JSON 格式化、DOCX/PPTX/ZIP 解析器）
- `src/client/rich-viewer-chrome.tsx`（统一工具栏与状态条）
- `src/client/ArkmePdfViewer.tsx` / `ArkmeCodeTextViewer.tsx` / `ArkmeDocxPptxViewer.tsx` / `ArkmeZipViewer.tsx` / `ArkmeFileViewer.tsx`

## 4. 实测与交叉评审踩坑清单（Gotchas）

1. **JSON 大整数精度丢失与行数膨胀**：严禁直接用 `JSON.parse` + `JSON.stringify` 生成展示/复制文本（`9223372036854775807` 会被静默改为 `9223372036854776000`，且单行 10 万元素数组会绕过 20,000 行上限撑爆 DOM）；必须校验语法后用词法保字面量格式化器，并同时校验字符数与行数上限。
2. **PPTX `sldId` 属性名冲突**：`<p:sldId id="256" r:id="rId2"/>` 同时有数值 `id` 与关系 `r:id`，必须优先读取全限定名 `attrs['r:id']`（同理 `r:embed`），否则回退文件名排序会打乱调整过页序的幻灯片。
3. **`DecompressionStream` 取消死锁**：中断 `inflateRawBounded` 时必须先 `reader.cancel()` + `writer.abort()`（并绑定 `AbortSignal`）再等待 `writePromise`，否则背压下写入端永久挂起。
4. **DOCX 多部件累计解压预算竞态**：`word/document.xml`、`rels`、`styles`、`numbering` 不可用 `Promise.all` 并发共享 `remainingBudget`，必须串行扣减严守 64 MB 累计上限。
5. **React 样式告警**：工具栏高亮态禁止混合 `border` 简写与 `borderColor` 非简写，避免切换态触发 React `Removing borderColor border` 警告。

## 5. 跨端验收检查项

- [ ] PDF / DOCX / PPTX / ZIP / JSON / GB18030 TXT / SVG / FLAC 均在客户端内直接打开，浅/深色模式可读且无控制台报错。
- [ ] 大整数 JSON 格式化与复制保持字面值精确一致；超大单行数组不卡死页面。
- [ ] PPTX 倒序 `sldId` 按演示真实顺序渲染；ZIP 展开内嵌 `.csv`/`.json` 并可通过 `← 返回压缩包` 返回；嵌套 `.zip` 与加密条目安全拦截。
- [ ] `20–30 MB` 弹出确认不自动下载；`> 30 MB` / 加密文档 / `.doc` / `.ppt` / `.rar` / `.7z` 展示明确指引并走本机打开。
