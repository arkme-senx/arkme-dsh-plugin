# 跨端功能契约：电子表格（`.xlsx` / `.csv`）客户端内直接预览与本机打开 v2

> 最新编辑时间：2026-12-07 22:16 (UTC+08:00)
> 状态：`🟢 验证通过待合入` ｜ 桌面端分支：`codex/c20261207-spreadsheet-inline-preview` ｜ 配套端：`jotmo-frontend-ios`（零后端改动）

## 1. 核心产品拍板 & 明确禁止/已下线项（DO NOTs）
- **[MUST]** `.xlsx` / `.xlsm` 与 `.csv` / `.tsv` 附件在客户端内点击直达可交互电子表格视图（多 Sheet 标签、行列标、冻结首行、合并单元格、公式缓存值/日期/货币/百分比/科学计数/累计时长格式、表内搜索跳转、公式栏查看全文并复制、日夜模式适配），不依赖外部软件或系统 QuickLook。
- **[MUST]** 大小与下载门控：`≤ 20 MB` 点击未下载卡片自动下载并直接打开表格预览；`20 MB < size ≤ 30 MB` 必须显式人工点击确认后再下载/拉取（禁止被 `openLocalFile` 或直链 `mediaUrl` 绕过）；`> 30 MB` 提示超出安全预览上限并提供「本机打开 / 另存为」。
- **[MUST]** 桌面端 `standalone-core`（仅 `!webMode`）必须挂载跨平台本机打开器（`darwin` `/usr/bin/open`、`win32` `rundll32.exe url.dll,FileProtocolHandler`、`linux` `xdg-open`，严格 `execFile` + `shell: false`），校验绝对路径、禁止 NUL 且文件存在，使「本机打开 / 打开文件夹」与非内置文件打开均生效。
- **[DO NOT]** 严禁将 `.xlsx` 上传到阿里云 IMM 或任何第三方在线文档转码服务（财务/工资等敏感表格 100% 留在端侧内存解析）。
- **[DO NOT]** 严禁将 `.xlsx` / `.csv` 退回纯文本 `<pre>` 或系统空白预览；旧二进制 `.xls`（BIFF8）与加密 `.xlsx`（OLE2 魔数 / ZIP 加密标志）必须展示明确中文原因与一键「本机打开 / 另存为」。
- **[DO NOT]** 严禁在 `webMode` 下挂载服务端本机文件打开器。

## 2. 关键交互口径与边界条件
- **点击直达与上下文直链**：聊天/详情/搜索卡片点击 `.xlsx` / `.csv` 统一进内置表格预览；即使仅持有上下文 `mediaUrl`（无 `originalRef`）也可在通过大小确认后直接 `fetch` 解析预览。
- **安全与性能护栏（纯 TS 零第三方依赖）**：输入上限 `30 MB`、ZIP 条目 `512`、单条目解压 `25 MB`、累计解压 `64 MB`（流式限额 `DecompressionStream('deflate-raw')` 防 Zip Bomb）、网格预览 `5,000 行 × 200 列`、展示字符预算 `2,000,000`、合并单元格上限 `10,000` 且展开预算 `150,000` 格；超限时顶栏提示截断。
- **大表二维虚拟滚动**：超过 `200` 行或 `60` 列自动启用二维窗口虚拟滚动（固定 `32px` 行高 + 单行省略、保持 DOM `<td>` `< 6,000`），通过 `buildWindowMergeMap` 对跨窗口合并单元格做精确窗口裁剪并保留原格点击/搜索高亮语义，`scrollToCell` 支持单轴与双轴跳转。
- **格式与编码兼容**：剥离 `<rPh>` 拼音注音、解码 `_xHHHH_`、兼容 WPS/openpyxl `xl/worksheets/...` 路径、支持 1900（Lotus 闰年）/1904 日期、保留 13–15 位整数精度、区分时刻与 `[h]`/`[m]`/`[s]` 累计时长、支持 `0.00E+00` 科学计数；CSV 支持 UTF-8 BOM + GB18030 中文回退与 RFC 4180 多行引号。

## 3. 后端接口契约与桌面端锚点文件
- **后端接口**：零新增后端接口；复用 `/arkme-self/api/files/local`、`/arkme-self/api/media` 与既有 `files.local.open` / `files.local.open-folder`。
- **桌面端锚点（均含 `PARITY_SPEC` 首行注释）**：
  - `src/client/spreadsheet-parser.ts`（纯 TS OOXML + CSV 解析器与安全护栏）
  - `src/client/ArkmeSpreadsheetViewer.tsx`（二维虚拟滚动电子表格视图、合并裁剪、搜索跳转与公式栏）
  - `src/client/ArkmeFileViewer.tsx`（内置预览路由、`largeSpreadsheetConfirmed` 确认门控与降级提示）
  - `src/standalone-local-file-opener.ts` & `src/standalone-core.ts`（独立模式跨平台本机打开器）
  - `tests/spreadsheet-preview.test.tsx` & `tests/upright-standalone-core.test.ts`

## 4. 实测与三轮交叉评审已踩坑清单（Gotchas）
- **`20–30 MB` 直链绕过确认**：早期若复用 `openLocalFile` 状态，带上下文 `mediaUrl` 的 `20–30 MB` 表格会自动触发 `fetch`；拆出独立 `largeSpreadsheetConfirmed` 状态彻底阻断绕过。
- **重叠 `<mergeCell>` DoS 与虚拟窗口截断**：恶意重叠合并区间可能放大到百万格遍历，`buildMergeLookup` 强制 `150,000` 格预算；大表虚拟滚动下必须固定行高并用 `buildWindowMergeMap` 裁剪跨越窗口边界的合并单元格，否则列宽错位或合并格消失。
- **越界行号与 CSV 总列数统计**：`<row r="2147483647">` 不可把 `currentRowIndex` 置 `-1`（否则后续未标 `r` 的行会回写第 0 行），必须用 `rowOutOfBounds` 跳过；CSV `totalCols` 须用独立 `currentInputCol` 计数，不可被 `200` 列预览上限截断。
- **精度、时长与科学计数**：`13–15` 位订单号/身份证号不可被 `toFixed` 四舍五入；`[h]`/`[m]`/`[s]` 累计时长与 `hh:mm:ss` 时刻必须分开处理；`0.00E+00` / `numFmtId 11/48` 按科学计数渲染。
- **DSH 深色主题 Token**：`arkmeTheme.menu` 对应 `--dsw-alias-bg-layer-3`（而非 `--dsw-alias-bg-menu`），实测验深色对比度须注入真实 DSH token。

## 5. 跨端最小验收清单
- [x] 点击多 Sheet `.xlsx`（含合并单元格、中文、公式、货币/日期/百分比/累计时长/科学计数/15 位高精度）自动下载并直接渲染，支持切表、搜索、冻结首行、点选复制。
- [x] `5,000 × 200` 大表虚拟滚动 DOM `<td>` `< 6,000`、合并单元格与双轴搜索跳转正常；真实 `user_id=11` PROD 多 Sheet `.xlsx` 解析零报错。
- [x] 浅/深色模式对比度与 0 控制台报错浏览器实测通过；`.csv`（UTF-8 BOM / GB18030 / 引号）表格化渲染。
- [x] 加密 `.xlsx`、旧版 `.xls` 与 `> 30 MB` 显示明确中文提示并可一键「本机打开 / 另存为」；`20–30 MB` 强制确认后才拉取。
- [x] 桌面独立模式 `files.local.open` / `files.local.open-folder` 正常放行，`webMode` 明确拒绝。
