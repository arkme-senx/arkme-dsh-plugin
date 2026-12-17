# `@senguoyun/jotmo-miniapp`

在任意外部高能力 AI 编程工具（**Claude Code、Cursor、Codex、Antigravity、Windsurf、OpenClaw** 等）中，**无需即我内部代码库**，即可开发、静态体检、打包并私有/草稿发布「即我小程序（`arkme-miniapp`）」。

## 快速上手

### 1. 安装标准 Agent Skill（让任意外部 Agent 自动掌握 `window.mp` 与零外网红线）

```bash
npx @senguoyun/jotmo-miniapp skill install
```

### 2. 登录授权（最小权限 `miniapps:author`）

```bash
npx @senguoyun/jotmo-miniapp login
```

浏览器弹出即我授权页（支持即我 App 扫码或邮箱验证码登录），仅授予 **`miniapps:author`** 权限——**不会访问你的聊天、录音、通话、快记、安排或个人记忆**，也无法直接公开上架到市集。

> 若已在 Claude Code / Cursor / Codex / Antigravity 中连接即我远程 MCP（`https://openapi.jotmo.cc/mcp`），也可以免运行 `login`，直接让 Agent 调 MCP 工具完成上传。

### 3. 开发、体检并发布私有版

```bash
# 初始化工程（支持 zero-build 或 react-vite）
npx @senguoyun/jotmo-miniapp init ./my-miniapp --template zero-build --name "咖啡因记录" --desc "离线记录每日咖啡因摄入"

# 本地静态体检与自动修复 manifest（4 MiB / 12 MiB / 零外网 / 22 项权限对齐）
npx @senguoyun/jotmo-miniapp verify ./my-miniapp --fix

# 打包为 Contract v4 离线 ZIP 或一键私有/团队草稿发布
npx @senguoyun/jotmo-miniapp publish ./my-miniapp --fix
# 更新已有团队内部小程序（visibility=team）的预览草稿：
npx @senguoyun/jotmo-miniapp publish ./my-miniapp --id mp-<32hex> --visibility team --channel draft --fix
```

### 团队共享存储与按团队授权（`storage:team` & `selected_teams`）

- 团队协作类小程序可在 `manifest.json#permissions` 中声明 `storage:team`、`team_agent:{read,write,manage}` 与 `team_intake:{read,write,manage}`，使用 `default_range: "selected_teams"`（按团队勾选最小授权）或 `"all"`（`team_intake:write` / `manage` 须同时声明 `team_intake:read`）；
- 可选配置 `manifest.json#team_storage.collections`（最多 16 个集合，支持 `write_policy: "admin_only" | "creator_or_admin" | "any_member"` 与 `delete_policy: "admin_only" | "creator_only" | "creator_or_admin" | "any_member"`），并通过 `window.mp.teamCollection.{upsert,delete,query,sync,resync}` 按 `team_id` 读写团队共享集合（`storage:team` 与 `room:*` / `conversation:state` 严格互斥）。

### 4. 在即我真机体验并自主决定公开上架

发布成功后，立即打开手机 **即我 App「探索 → 小程序 → 我的」**（或桌面端 **「市集 → 我的」**），绑定你自己的真实个人数据体验；确认满意后在小程序信息页点击 **「公开上架」** 即可提交审核发布到市集。
