# 西八兔子收集器

一个不需要自己买服务器、也不需要长期开自己电脑的 QQ 群表情包机器人：

- 自动收录群里出现的“西八兔子”图片：下载 → 文件头校验 → SHA-256 去重 → 视觉模型 OCR/识别 → 固定标签 → 存储；
- 自动打标签，固定追加 `西八`、`兔子`，再附上 2–4 个中文情绪/场景标签；
- `今日西八`：每天按北京时间固定一张；回复 `今日西八是：标签1、标签2、…` 并发送图片；
- `随机西八`：只发一张图；
- `查看西八`：只回复一个二维码和一行提示，不让群聊刷屏；扫码进入外部图库；
- 图库页与审核后台；待审核图片不会公开；
- 不保存发送者 QQ 号、昵称、群号和消息原文。

默认部署在 **Cloudflare Pages Functions**，使用 **官方 QQ 机器人 API** 的 Webhook 模式。它不需要本地进程常驻，也不需要自建公网 IP、域名或反向代理。当前扫码看图库使用的是 `*.pages.dev` 免费域名；社区有实测可用记录，但上线前仍必须用真实回调验证一次。

> 当前实现基于 2026-12-29 能查到的 QQ 开放平台文档与 Cloudflare 免费额度。平台政策和模型/额度可能变化，以你部署当天的控制台为准。

## 为什么不是 DSH 插件 / GitHub Actions / QFlareBot

这是结合本项目目标做过的取舍：

| 原建议 | 实际情况 | 本项目的选择 |
| --- | --- | --- |
| DSH 插件 + `dsh-onebot-genji` 表情包库 | DSH 本身不会替你长期托管实例；且 OneBot 路线通常依赖 NapCat/Lagrange 等非官方 QQ 协议，有风控和封号风险 | 用 QQ 官方机器人 API；识别只作为一层独立业务插件，不绑定 DSH 运行位置 |
| QFlareBot / Cloudflare Workers | 很多 Worker 项目要求自定义域名；`*.workers.dev` 在国内/Q Q 回调侧有可达性问题 | Pages Functions，直接使用 `*.pages.dev`；社区项目也验证过 `pages.dev` 回调可用 |
| GitHub Actions 接力保活 | 单次 5h45m 接力、状态易丢、对秒级回复不友好，属于保活技巧而不是无服务器架构 | 事件驱动 Webhook + 无状态函数；不需要常驻进程 |
| 本地 OCR + 视觉模型 | Workers 免费版每次仅 10ms CPU，跑不动本地 OCR/大模型；本地设备又无法长期在线 | Cloudflare Workers AI 的 Qwen 视觉模型；图库/后台在 Pages 上 |

如果你更想走 DSH/OneBot 生态，仍然可以参考本项目的领域规则、标签逻辑和命令协议，把 `functions/_lib/classify.js` 的判定逻辑迁到你自己的框架里。

## 架构

```text
QQ 群
  │  官方机器人事件（GROUP_MESSAGE_CREATE / GROUP_AT_MESSAGE_CREATE）
  ▼
QQ 开放平台 Webhook
  ▼
functions/qq/webhook.js（验签、回调验证、立即 ACK）
  │  waitUntil 异步处理
  ├─ 命令解析 → functions/_lib/commands.js → QQ 发消息/上传图片
  └─ 图片附件 → 下载/校验/去重 → Workers AI（Qwen 3.8 27B 视觉）
        → 领域规则 → D1（元数据）+ KV/R2（图片字节）

访客/群友 → /gallery/ → /api/gallery（只读已通过）→ /img/:id
管理员     → /admin/   → /api/admin/*（Bearer ADMIN_TOKEN）
```

主要目录：

```text
functions/
  qq/webhook.js             QQ Webhook 入口
  api/gallery.js            公开图库 API
  api/admin/[[path]].js     审核/投稿/图片预览 API
  img/[id].js               公开图片字节
  health.js                 配置健康检查
  _lib/                     签名、识别、存储、QQ API、命令、二维码
public/
  gallery/                  公开图库（静态页 + 原生 JS）
  admin/                    审核后台
migrations/0001_init.sql    D1 表结构
test/                       Node 内置测试 + node:sqlite 集成测试
```

## 免费额度与硬边界

以下数值是文档核对时的额度，超出后服务会报错或暂停，不会自动扣费（除非你主动升级）。

| 资源 | 免费额度 | 本项目中的用途 | 说明 |
| --- | --- | --- | --- |
| Cloudflare Pages Functions | 100,000 次请求/天；每次 10ms CPU | Webhook、API、图库、后台 | 超过会失败；图片处理必须在异步任务里 |
| Workers AI | 10,000 Neurons/天 | 默认视觉识别 | Qwen 3.8 27B 按输入/输出 token 计费；高活跃群可能不够 |
| D1 | 500 万行读取/天、10 万行写入/天、5GB 存储 | 表情元数据、每日记录、token 缓存、事件去重 | 行读按扫描行数计，不只是返回行数 |
| Workers KV | 1GB、1000 次写入/天、10 万次读取/天 | **默认图片存储**、二维码缓存 | 不需要开通 R2；大图库可能超过 1GB |
| R2（可选） | 10GB/月、100 万次 A 类、1000 万次 B 类 | 可选图片存储 | 开通 R2 需要完成 Cloudflare 的订阅流程；是否需要绑定支付方式以控制台为准 |
| QQ 开放平台 | 基础机器人 API 无额外费用（以当期政策为准） | 消息收发、上传图片 | 个人主体能力、进群数、消息频控都要遵守官方限制 |

文档参考：[Workers 价格](https://developers.cloudflare.com/workers/platform/pricing/)、[Workers AI 价格](https://developers.cloudflare.com/workers-ai/platform/pricing/)、[D1 价格](https://developers.cloudflare.com/d1/platform/pricing/)、[KV 价格](https://developers.cloudflare.com/kv/platform/pricing/)、[R2 价格](https://developers.cloudflare.com/r2/pricing/)、[R2 开通说明](https://developers.cloudflare.com/r2/get-started/)、[QQ 官方文档](https://bot.q.qq.com/wiki/)。

### 必须知道的 QQ 官方限制

1. **个人主体机器人不能公开上架**。官方说明：个人认证开发者最多创建 5 个机器人，机器人进群数量上限 2000，暂不支持公开使用；未认证时只能添加自己是群主/管理员的群。私有用途、自己管理的群没问题，想做“任意陌生人都能用的公开机器人”则个人主体不够。
2. **全量群消息要群主在手机 QQ 里授权**：群设置 → 机器人 → 开启“获取群内全部消息”（官方 FAQ 也只给手机端入口），且 QQ 开放平台事件订阅要勾选全量群消息事件。不开启时机器人只能收到 `@机器人` 的消息；要让普通图片被收录，需要 `@机器人` 发图。
3. **默认只发 `@机器人` 消息**。Webhook/WebSocket 都能收到 `GROUP_AT_MESSAGE_CREATE`；全量模式另发 `GROUP_MESSAGE_CREATE`。本项目两个事件都处理，命令无需必须是 @ 消息（但全量模式未开时，实际仍只能收到 @ 事件）。
4. **官方群消息不允许直接发 URL**。API 会返回 `40054010`（“不允许发送url”）。因此 `查看西八` 默认发送**二维码图片**，不是文字链接。要改用文字直链，必须先在 QQ 开放平台“消息 URL 配置”里报备已完成 ICP 备案的域名，然后设置 `GALLERY_LINK_MODE=text`；本项目在链接被拒时也会自动退回二维码。
5. **富媒体图片接口文档标注支持 PNG/JPG**（软限制 20MB、硬限制 200MB）。GIF/WebP 会被保存并在公开图库展示，但群聊发送接口可能拒绝；如果命令发图失败，优先收录 PNG/JPG，或后续自行接入转码服务。
6. **不要启用服务器 IP 白名单**。Cloudflare 的出口 IP 不固定；QQ 开放平台默认不限制来源 IP。若你自行开启了白名单，官方 API 会报 `40023002`。

参考：[QQ Bot 介绍与接入指南](https://bot.q.qq.com/wiki/)、[群消息全量模式](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html)、[群聊消息接口](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)、[富媒体消息](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/rich-media.html)、[回调验签](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/sign.html)、[Webhook 验证](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/event-emit/webhook.html)。

## 部署（Wrangler，推荐）

### 0. 本地准备

- Node.js 24+（测试使用内置 `node:sqlite` 和 `--test-isolation=none`）；QQ 开放平台账号；Cloudflare 账号。
- 把仓库克隆到本地，安装依赖并跑测试：

```bash
npm install
npm test
npm run check
```

### 1. 创建 D1、KV，并填入 `wrangler.toml`

```bash
npx wrangler login
npx wrangler d1 create xiba-rabbit-db
npx wrangler kv namespace create xiba-rabbit-images
```

把打印出来的 `database_id` 和 KV `id` 分别替换 `wrangler.toml` 里的两个 `REPLACE_WITH_...` 占位符。

```bash
npx wrangler d1 migrations apply xiba-rabbit-db --remote
```

可选：如果你更想用 R2（10GB/月），需要先在 Cloudflare 控制台的 R2 页面完成订阅/开通流程，然后把 `wrangler.toml` 中的 `[[kv_namespaces]]` 换成：

```toml
[[r2_buckets]]
binding = "IMAGES"
bucket_name = "xiba-rabbit-images"
```

再执行 `npx wrangler r2 bucket create xiba-rabbit-images`。代码检测到 `IMAGES` 时会优先用 R2，否则用 `IMAGE_KV`。

### 2. 创建 Pages 项目

```bash
npx wrangler pages project create xiba-rabbit-collector --production-branch main
```

项目的 `wrangler.toml` 已声明 D1、KV（或 R2）、Workers AI 绑定和 `public/` 静态输出目录，`functions/` 位于仓库根目录。**不要用 Cloudflare 控制台的拖拽上传**，拖拽上传不支持编译 Pages Functions；使用 Wrangler 或 Git 集成。

### 3. 配置变量和密钥

至少需要：

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| `QQ_APP_ID` | 变量/密钥 | QQ 机器人 AppID |
| `QQ_APP_SECRET` | 密钥 | QQ 机器人 AppSecret；同时用于 access_token 和 Webhook 验签 |
| `ADMIN_TOKEN` | 密钥 | 管理后台/管理 API 令牌，请使用足够长的随机字符串 |

```bash
npx wrangler pages secret put QQ_APP_ID --project-name xiba-rabbit-collector
npx wrangler pages secret put QQ_APP_SECRET --project-name xiba-rabbit-collector
npx wrangler pages secret put ADMIN_TOKEN --project-name xiba-rabbit-collector
```

`wrangler.toml` 的 `[vars]` 里已有默认值：`AUTO_COLLECT=true`、`AUTO_APPROVE=true`、`GALLERY_LINK_MODE=qr`、`VISION_PROVIDER=workers-ai`、`VISION_MODEL=@cf/qwen/qwen3.8-27b`。可选配置见下表。

其他可选配置：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PUBLIC_BASE_URL` | 请求的 origin | 生成图库二维码时使用的站点地址。第一次部署后建议设为 `https://<你的项目>.pages.dev` 或自定义域名 |
| `AUTO_COLLECT` | `true` | `false` 时仅处理命令，不收图 |
| `COLLECT_GROUP_ALLOWLIST` | 空（所有群） | 逗号/空白分隔的群 `group_openid` 白名单 |
| `AUTO_APPROVE` | `true` | `false` 时所有图进入待审核，必须人工通过 |
| `GALLERY_LINK_MODE` | `qr` | `text` 时发直链；被 QQ 拒绝会自动退回二维码 |
| `VISION_PROVIDER` | `workers-ai` | 可选 `openai`（任何 OpenAI 兼容的视觉 Chat Completions 接口） |
| `VISION_MODEL` | `@cf/qwen/qwen3.8-27b` | 模型 ID |
| `VISION_API_BASE` / `VISION_API_KEY` | 无 | `VISION_PROVIDER=openai` 时需要 |
| `OCR_SPACE_API_KEY` | 无 | 可选；额外做一次独立 OCR，并与模型 OCR 文本合并 |
| `OCR_LANGUAGE` / `OCR_ENGINE` | `chs` / `2` | OCR.space 语言/引擎 |
| `QR_SERVICE_URL` | `https://quickchart.io/qr` | 二维码图片服务；会按 QuickChart 的查询参数传 `text` |

不要配置 `QQ_APP_ID` 之外的 AppSecret 到公开前端或仓库；`ADMIN_TOKEN` 也不会出现在网页源码里。

### 4. 部署

```bash
npx wrangler pages deploy
```

首次部署后打开 `https://<项目>.pages.dev/health`，确认 `configured.qq`、`db`、`images`、`admin`、`workersAi` 均为 `true`。如果 `images` 为 `false`，检查 KV/R2 绑定名称是否正确（KV 使用 `IMAGE_KV`，R2 使用 `IMAGES`）。

如果更想用 GitHub 自动部署：先在 Cloudflare Pages 连接这个仓库，Build command 填 `npm install`，Node 版本按 `.nvmrc`（24）；`wrangler.toml` 里的 D1/KV id 必须是真实的，绑定/AI 配置才会跟着仓库走。之后每次推送 `main` 都会自动部署。

### 5. QQ 开放平台配置

1. 登录 [QQ 开放平台](https://q.qq.com/) 创建机器人，复制 AppID/AppSecret，填到上一步的 Cloudflare 密钥中。
2. 完成主体认证（至少个人认证），用最新版手机 QQ 把机器人拉进你是群主/管理员的群。
3. 打开机器人管理端 → 开发设置 → 事件订阅与回调地址 → 选 Webhook：
   - 回调地址：`https://<项目>.pages.dev/qq/webhook`
   - 端口：443
   - 保存时平台会发 `op=13` 验证；本项目会按 AppSecret 做 Ed25519 签名并返回 `plain_token` + `signature`。
4. 事件订阅里勾选群聊相关事件：`GROUP_AT_MESSAGE_CREATE` 和 `GROUP_MESSAGE_CREATE`。不勾全量事件就收不到非 @ 消息。
5. 回到目标 QQ 群，群主在手机 QQ 的群设置 → 机器人里：
   - 开启“获取群内全部消息”；
   - 建议同时开启“允许主动在群聊内发言”（本项目命令用被动回复，但全量模式/后续定时推送会用到）。

**如果保存回调地址失败**：先确认 `https://<项目>.pages.dev/health` 能访问；再确认 AppSecret 正确；如果日志里完全没有 QQ 的入站请求，通常是 `pages.dev` 在 QQ 侧不可达，需给 Pages 绑定一个自定义域名，并把回调地址换成新域名。不要在没验证的情况下直接套 `workers.dev`（社区已多次确认失效）。

### 6. 验收命令

在群里（全量模式未开时需要 @机器人）发送：

```text
今日西八
随机西八
查看西八
```

第一次 `查看西八` 时，如果二维码服务可用，会发送“查看西八图库（共 N 张），长按识别二维码：”和一张二维码图；也可以先在 `/admin/` 点“刷新图库二维码缓存”提前生成。

## 使用说明

### 采集与识别

- 只收 `content_type` 以 `image/` 开头的附件；递归扫描 `msg_elements`，不把手动分享卡片/群文件当表情。
- 下载后按文件头识别 PNG/JPG/GIF/WebP，并限制单张 ≤ 5MB；计算 SHA-256 作为唯一 ID，重复图片不会重复调用模型。
- 默认用 Workers AI 的 Qwen 3.8 27B 视觉模型，要求它输出：是否兔子、是否西八兔子、OCR 文本、描述、2–4 个中文标签、置信度、NSFW 标记。
- 领域规则：
  - 兔子主体 + OCR 命中 `西八 / 西巴 / 씨발 / 시발 / ㅅㅂ / 操`（会先排除“操作/体操/操场”等正常词）→ 通过；
  - 只有兔子、只有文字、模型认为是相关变体但文字/主体不完整 → 待审核；
  - 两者都没有或 NSFW → 拒绝；拒绝的图片不保存字节，也不保存 OCR/描述，只留下 hash 去重。
  - 置信度低于 0.6 时自动通过会降为待审核。
- 如果配置了 `OCR_SPACE_API_KEY`，会额外做一次 OCR 并合并文字，用来补齐视觉模型漏掉的文字。
- `AUTO_APPROVE=false` 时所有结果都必须人工通过。

### 标签

- 固定追加 `西八`、`兔子`，再接模型生成的至多 4 个中文标签；总数限制 3–6 个（正常情况下 4–6 个）。
- 标签会过滤英文字母较多的非中文标签、去重、截断到 12 字；如果模型没给出可用标签，会补 `表情包`。
- 后台“重新识别”会用当前模型重新跑一遍规则；适合模型升级或误判时使用。
- 管理端目前只支持通过/拒绝/重新识别/删除；如果经常需要手工改标签，可以在 `functions/_lib/store.js` 基础上加一个 `updateStickerTags` 接口。

### 今日西八

- 日期按 `Asia/Shanghai` 计算，不用 UTC；每天第一次触发时 `INSERT ... ON CONFLICT` 选定一张，之后全天返回同一张。
- 如果当天选中的图后来被删除/拒绝，下一次触发会自动重选。
- 回复格式固定为：`今日西八是：西八、兔子、标签3、标签4…`；文字和图片是两条消息（QQ 富媒体媒体消息本身不能带 caption）。

### 查看西八

- 不在群内逐张发图；默认只发一行提示 + 一张二维码图。
- 二维码指向 `PUBLIC_BASE_URL/gallery/`；公开图库只显示 `approved`，不会显示群号、发送者、OCR 或置信度。
- 若二维码首次生成失败，会回复“西八图库二维码暂时生成失败，请稍后再试。”，不会输出 URL。
- QQ 官方机器人禁止普通群消息发送 URL；`GALLERY_LINK_MODE=text` 只有在 QQ 管理端“消息 URL 配置”里报备过域名后才能成功。

### 管理后台

- 地址：`/admin/`
- 登录令牌：你在 Cloudflare 设置的 `ADMIN_TOKEN`；只保存在当前标签页的 sessionStorage。
- 默认打开“待审核”。卡片显示缩略图、标签、描述、OCR、置信度、来源、判断理由。
- 操作：通过、拒绝（删图）、重新识别、删除、查看大图。
- 网络投稿：填入公网图片 URL，经 SSRF 防护下载后进入同一识别管线。“网上出现的”目前是**管理员手动投稿/接口调用**，**没有自动爬站或爬搜索**，避免版权和滥用问题。
- 二维码工具：刷新缓存会强制重新请求二维码服务。

### 网络图片投稿 API

需要 `Authorization: Bearer <ADMIN_TOKEN>`：

```http
POST /api/admin/ingest
Content-Type: application/json

{"url":"https://example.com/xiba-rabbit.png"}
```

返回示例：

```json
{"ok":true,"status":"pending","duplicate":false,"id":"<sha256>","stickerStatus":"pending"}
```

## 隐私、安全与合规

- **不保存发送者身份**：D1 的 `stickers` 表没有 QQ 号、openid、昵称、群号或消息原文；只保存图片 SHA-256、文件元数据、模型 OCR/描述/标签、来源类型（`qq_group`/`web`）和时间。
- **拒绝的图片不保留字节和 OCR**；`AUTO_APPROVE=false` 可以强制所有图片先人工审核。
- **只收“兔子 + 粗口文字”相关图片**，但机器人确实会把群内所有图片发送给视觉模型判断。默认使用 Cloudflare Workers AI（Qwen 模型页标注 Zero data retention）；如果配置 `VISION_PROVIDER=openai` 或 `OCR_SPACE_API_KEY`，图片会发送给对应第三方，请先告知群成员。
- **群主授权是前提**：请只在知情同意的群里开启“获取群内全部消息”。命令只处理明确指令；自动收图只处理图片附件，不保存聊天文字。
- **公开图库**：`/gallery/` 是可共享的公开页面，但 `robots.txt` 禁止搜索引擎抓取；仍应避免把图库链接随意转给无关的人。图库链接本身不是访问口令；需要更强访问控制可以给 Pages 加 Cloudflare Access。
- **版权/肖像**：表情包可能涉及原作者版权；不要商用、不要用于骚扰或冒犯他人。被要求删除时用后台删除。群友发送的图片可能与具体人相关，公开前最好人工审核（`AUTO_APPROVE=false`）。
- **管理接口**：所有 `/api/admin/*` 都要求 Bearer token；令牌比较使用常量时间比较；管理图片不走公开 `/img`。没有 `ADMIN_TOKEN` 时管理接口直接关闭（503）。
- **Webhook**：所有普通事件必须通过 Ed25519 签名校验；回调地址验证按 QQ 文档计算签名；无效签名返回 401。没有配置 QQ secret 时返回 500。
- **SSRF**：管理端 URL 投稿只允许 http/https、阻止 localhost/内网 IPv4/IPv6/凭据和超长 URL；仍建议不要把管理员令牌交给不可信的人。
- **日志**：不打印附件 URL、群号、发送者或敏感 API 错误详情；只记录错误码或错误类型。

## 本地测试与开发

```bash
npm test              # 36 个测试：签名测试向量、领域规则、SQL、API、命令、Webhook、KV/R2 回退
npm run check         # 测试 + 所有 JS 文件语法检查
npm run db:migrate:local
npm run dev           # wrangler pages dev public（需要本机 Wrangler 可用）
```

测试里用 Node 24 内置的 `node:sqlite` 做最小 D1 适配器，用内存 KV/R2 和 mock fetch 验证了实际 SQL、命令行协议、被动回复 `msg_id/msg_seq`、URL 被拒后的二维码回退等。没有在真实 QQ/Cloudflare 环境里跑过完整端到端，上线后请按下面的检查清单验收。

**关于 Wrangler**：当前自动化工作区受进程/pipe 限制，无法在本机启动 Wrangler 的开发服务器；这不影响 Wrangler 在你自己电脑上运行。部署前请在你本机运行一次 `npm install`、`npm test` 和 `npm run dev`。

### 上线验收清单

- [ ] `/health` 显示 `configured.qq/admin/db/images/workersAi` 均为 `true`。
- [ ] QQ 管理端保存回调地址时验证通过；Cloudflare 日志能看到 `op=13` 请求。
- [ ] 群里发一张普通兔子图，应进入“待审核”（或拒绝），不能误公开。
- [ ] 发一张带“西八”文字的兔子图，应通过并出现在 `/gallery/`。
- [ ] `今日西八` 连续触发两次，图片和标签文字相同。
- [ ] `随机西八` 只发一张图，不刷屏。
- [ ] `查看西八` 在一个命令内只发一行提示 + 一张二维码；无 URL 文字。
- [ ] 打开 `/admin/`，用 `ADMIN_TOKEN` 登录，能通过/拒绝/重新识别/删除。
- [ ] 用管理后台投稿一张网络图，检查识别结果与去重。

## 已知限制

- 免费版 Workers 每次 10ms CPU；当前 Ed25519 验签在本地基准约 1ms，正常 webhook 没问题；大图片 base64、长文本或大模型调用链路如果超过限制，需要升级 Workers Paid 或降低图片大小/改用外部视觉接口。
- Workers AI 免费 10,000 Neurons/天；Qwen 视觉识别消耗与图片大小/输出长度有关。活跃群可能先用完额度，届时 `WORKERS_AI_FAILED`/配额错误会导致图片跳过收录；可在后台重试或切换 `VISION_PROVIDER=openai`。视觉模型可能会误识别或漏识别，`AUTO_APPROVE=false` 更安全。
- GIF/WebP 的群发送可能不被官方 upload 接口支持（文档只标 PNG/JPG）。入库和图库展示不受影响；命令发图失败时目前只会重试或回复失败提示。
- 二维码依赖外部 QuickChart 服务首次生成，生成后缓存到 KV/R2；如果服务不可达，可配置 `QR_SERVICE_URL` 或等网络恢复。图库本身不依赖该服务。
- 管理端不支持手工编辑标签（可重新识别）；不提供自动网页抓取/爬虫采集。
- `pages.dev` 的 QQ 回调可达性是社区经验，不是 QQ 官方保证；失败时使用自定义域名。`PUBLIC_BASE_URL` 建议在首次部署后固定，避免二维码指向预览域名。
- “今日西八”的随机是 SQLite `RANDOM()`；没有收藏、权重、黑名单等运营功能，需要时可以在 D1/命令层扩展。
- 个人主体机器人不能公开上架，进群数量/场景有限；本项目的“公开图库”是网页，不是“公开 QQ 机器人”。

## 常见问题

**为什么我发图后没有任何反应？**

先确认是 @机器人 发的，且机器人已加入群；再确认 QQ 开放平台已勾选对应事件、群主已允许接收全量消息；最后看 Cloudflare 日志是否出现 `group_image_skipped` 及其错误码。如果图片本身只有兔子没有文字，会进待审核而不是自动通过。

**为什么发送“查看西八”提示不允许发 URL？**

如果你把 `GALLERY_LINK_MODE` 改成了 `text`，QQ 需要你报备图库域名；未报备时接口返回 `40054010`。本项目会自动退回二维码模式；改回 `qr` 即可。

**为什么 `/admin/` 一直说令牌无效？**

确认 Cloudflare 的 `ADMIN_TOKEN` 已设置为 Pages 项目的 Production 环境变量/Secret，并重新部署；输入时不要带多余空格。

**可以不绑卡吗？**

云函数、D1、KV、Workers AI、Pages 都有免费额度；默认使用 KV 存图片就是为了尽量避开 R2 的订阅/支付方式流程。但 Cloudflare 自身注册和未来政策、QQ 开放平台的认证要求仍以平台为准。不要使用“免费容器保活”之类的灰色方案。

**为什么不用 GitHub Actions 保持 24 小时在线？**

Actions 单 job 最长 6 小时，接力依赖定时触发，状态/日志不可靠；而且 QQ Webhook 要求公网 HTTPS 端点，Actions 无法很好承接。事件驱动的 Pages Functions 在空闲时零实例、发消息时按请求执行，更符合“无服务器”。

## 许可

代码使用 MIT License。QQ 开放平台、Cloudflare、Workers AI/Qwen、OCR.space 等第三方服务另有各自的条款和额度规则；使用前请阅读并遵守。
