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

# 打包为 Contract v4 离线 ZIP 或一键私有发布
npx @senguoyun/jotmo-miniapp publish ./my-miniapp --fix
```

### 4. 在即我真机体验并自主决定公开上架

发布成功后，立即打开手机 **即我 App「探索 → 小程序 → 我的」**（或桌面端 **「市集 → 我的」**），绑定你自己的真实个人数据体验；确认满意后在小程序信息页点击 **「公开上架」** 即可提交审核发布到市集。
