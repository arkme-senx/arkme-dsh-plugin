# 即我云端网页版（Web BFF）部署指南 v4

> 最新编辑时间：2026-11-25 11:58 (UTC-08:00)

本文档说明如何将同源单代码库的即我网页版部署为独立云端服务（生产域名 `https://web.jiwo.cc`，测试服 `https://jotmo-web.senguo.me`），让未安装桌面端的用户从 `https://jiwo.cc` 点击「网页版登录」后直接在浏览器完成登录与云端访问。

---

## 1. 架构说明

```text
用户浏览器（零安装、零本地状态）
  ├─ 访问 https://jiwo.cc（官网 Pod：apps/jotmo-official-website）
  │    点击「网页版登录」/「网页版直接使用」
  └─ 跳转 https://web.jiwo.cc（云端 Web BFF Pod：node lib/standalone-core.js --web）
       ├─ 下发 ESM 拆分后的轻量登录入口 /arkme-standalone/shell.js（首屏 JS 约 794 KB Brotli，较整包 2.86 MB 下降 72.2%）
       ├─ 内容哈希分包 /arkme-standalone/standalone-chunks/* 启用 public, max-age=31536000, immutable + 懒缓存 Brotli/Gzip + ETag/304
       ├─ 注入 window.__ARKME_WEB_MODE__=true，未登录自动弹出全屏即我登录页且不挂载重型工作台（零 401/503 后台轮询）
       ├─ 为每个浏览器签发 HMAC-SHA256 HttpOnly Cookie (arkme_web_sid_<env>)
       ├─ 按 SID 隔离 ArkmeService / SQLite / 实时 WS / 远程电脑控制会话
       └─ 上游直连即我云端微服务（api/chat/im/intelligent/world/realtime.jotmo.cc）
```

---

## 2. 必填与推荐环境变量

| 变量名 | 生产环境推荐值 | 测试环境推荐值 | 说明 |
|---|---|---|---|
| `PORT` | `3000` | `3000` | 标准 Pod 监听端口（与 `ARKME_CORE_PORT` 等价） |
| `ARKME_CORE_HOST` | `0.0.0.0` | `0.0.0.0` | 监听地址 |
| `ARKME_CORE_ENV` | `prod` | `test` | 决定上游云端微服务域名与 Cookie 名称后缀 |
| `ARKME_WEB_MODE` | `1` | `1` | 启用云端 Web BFF 模式 |
| `ARKME_WEB_SECURE_COOKIES` | `1` | `1` | 强制 `HttpOnly; Secure; SameSite=Lax` |
| `ARKME_WEB_ALLOWED_ORIGINS` | `https://web.jiwo.cc` | `https://jotmo-web.senguo.me` | 严格来源白名单（多域名用逗号分隔） |
| `ARKME_WEB_COOKIE_SECRET` | **K8s Secret（≥ 32 字节随机串）** | **K8s Secret（≥ 32 字节随机串）** | 用于加密会话 Cookie 与签名 SID；未设置将使用临时随机密钥，重启后用户需重新登录 |
| `ARKME_STATE_DIR` | `/var/lib/arkme-web` | `/var/lib/arkme-web` | Per-SID 隔离工作目录（可挂载 `emptyDir` 或临时卷，淘汰时自动回收） |

---

## 3. 容器构建与本地验证

```bash
# 构建镜像（基于 .nvmrc 对齐 Node 24，内置 node:sqlite；已配备 .dockerignore 排除 tests/docs/node_modules 等非构建文件）
docker build -f Dockerfile.web -t arkme-web-bff:latest .

# 本地模拟云端 HTTPS 反代运行
docker run --rm -p 4173:3000 \
  -e ARKME_CORE_ENV=prod \
  -e ARKME_WEB_COOKIE_SECRET="$(openssl rand -hex 32)" \
  -e ARKME_WEB_ALLOWED_ORIGINS="http://127.0.0.1:4173,https://web.jiwo.cc" \
  -e ARKME_WEB_SECURE_COOKIES=0 \
  arkme-web-bff:latest
```

---

## 4. Kubernetes Deployment + Service + Nginx Ingress 参考清单

> [!IMPORTANT]
> 多副本部署时**必须开启基于 `arkme_web_sid_prod`（测试服 `arkme_web_sid_test`）的 Cookie 粘性会话（Sticky Session）**，确保同一浏览器的 HTTP 请求与 `/arkme-self/api/events` WebSocket 连接始终命中同一个 Pod。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: arkme-web-bff
spec:
  replicas: 2
  selector:
    matchLabels:
      app: arkme-web-bff
  template:
    metadata:
      labels:
        app: arkme-web-bff
    spec:
      containers:
        - name: web-bff
          image: registry.internal/arkme/arkme-web-bff:latest
          ports:
            - containerPort: 3000
          env:
            - name: PORT
              value: "3000"
            - name: ARKME_CORE_HOST
              value: "0.0.0.0"
            - name: ARKME_CORE_ENV
              value: "prod"
            - name: ARKME_WEB_MODE
              value: "1"
            - name: ARKME_WEB_SECURE_COOKIES
              value: "1"
            - name: ARKME_WEB_ALLOWED_ORIGINS
              value: "https://web.jiwo.cc"
            - name: ARKME_WEB_COOKIE_SECRET
              valueFrom:
                secretKeyRef:
                  name: arkme-web-bff-secret
                  key: cookie-secret
          volumeMounts:
            - name: session-scratch
              mountPath: /var/lib/arkme-web
          readinessProbe:
            httpGet:
              path: /arkme-standalone/health
              port: 3000
            initialDelaySeconds: 3
            periodSeconds: 10
          livenessProbe:
            httpGet:
              path: /arkme-standalone/health
              port: 3000
            initialDelaySeconds: 10
            periodSeconds: 20
      volumes:
        - name: session-scratch
          emptyDir:
            sizeLimit: 2Gi
---
apiVersion: v1
kind: Service
metadata:
  name: arkme-web-bff
spec:
  selector:
    app: arkme-web-bff
  ports:
    - port: 3000
      targetPort: 3000
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: arkme-web-bff
  annotations:
    nginx.ingress.kubernetes.io/affinity: "cookie"
    nginx.ingress.kubernetes.io/affinity-mode: "persistent"
    nginx.ingress.kubernetes.io/session-cookie-name: "arkme_web_ingress_route"
    nginx.ingress.kubernetes.io/session-cookie-samesite: "Lax"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "3600"
    nginx.ingress.kubernetes.io/proxy-body-size: "100m"
spec:
  ingressClassName: nginx
  tls:
    - hosts:
        - web.jiwo.cc
      secretName: web-jiwo-cc-tls
  rules:
    - host: web.jiwo.cc
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: arkme-web-bff
                port:
                  number: 3000
```

---

## 5. 官网联动配置（`jotmo-official-website`）

官网 `apps/jotmo-official-website` 通过 `NEXT_PUBLIC_WEB_APP_URL` 配置网页版跳转地址：
* 生产环境（`.env.production`）：`NEXT_PUBLIC_WEB_APP_URL=https://web.jiwo.cc`
* 测试环境（`.env.test`）：`NEXT_PUBLIC_WEB_APP_URL=https://jotmo-web.senguo.me`
* 本地联调（`.env.development`）：`NEXT_PUBLIC_WEB_APP_URL=http://127.0.0.1:4173`

---

## 6. CI 自动构建与容器冒烟（GitHub Actions）

仓库已内置 `.github/workflows/build-web-image.yml`：
* **触发条件**：
  * `master` 分支涉及 `Dockerfile.web`、`src/**`、`assets/**`、`native/**`、`scripts/**` 或依赖/构建配置变更时自动运行；
  * 支持在 GitHub Actions 页面手动触发 `workflow_dispatch`（可勾选 `push_image` 并填写自定义 `image_tag`）。
* **自动化校验项**：
  1. 使用 `Dockerfile.web` 构建生产镜像（内置静态导入 `standalone-core.js` 快速失败自检）；
  2. 启动实时容器并依次校验：
     * `GET /arkme-standalone/health` 返回 `ok: true`、`webMode: true` 且 `shellChunkCount > 0`；
     * `GET /` 注入 `window.__ARKME_WEB_MODE__` 与 `/arkme-standalone/shell.js`；
     * `GET /arkme-standalone/shell.js` 支持 Brotli 并返回 `200`；
     * `POST /arkme-self/api`（`auth.status`）返回 `200`、合法登录态 JSON 并签发 `HttpOnly` `arkme_web_sid_prod` Cookie。
  3. 冒烟全部通过后自动推送镜像（默认推送至 `ghcr.io/<owner>/arkme-web-bff`；如需推送至私有容器仓库，只需配置仓库变量 `ARKME_WEB_IMAGE_REPO`、`ARKME_WEB_IMAGE_USERNAME` 及密钥 `ARKME_WEB_IMAGE_PASSWORD`）。
