# TGQQ Forwarder

TGQQ Forwarder 用于在 Telegram、QQ 官方机器人、个人微信之间按规则转发消息：来源可以是 Telegram 用户账号、个人微信（扫码登录）或 QQ 机器人收到的消息，投递目标可以是 QQ 官方机器人会话、个人微信好友或 Telegram 会话。

## 功能

- 使用 Telethon 登录一个或多个 Telegram 用户账号。
- 并行监听各账号可见的频道、群组、私聊、Bot 消息。
- 支持个人微信作为来源与目标：扫码登录、长轮询收消息、按 wxid 定向发送。
- **支持 QQ / 微信 → Telegram**：机器人收到的消息可以按规则转发到 Telegram 频道、群或私聊；用用户账号发送时可以发到任意会话（含收藏夹 `me`），也可以改用 Bot API 发送。
- QQ / 微信入站的图片、视频、语音、文件会下载落盘后作为真实文件转发（不是只发链接）。
- 按规则筛选要转发的消息。
- 支持按来源平台、Telegram 账号、会话、发送者、Bot 标记、关键词、文本正则、媒体类型匹配。
- Telegram 附件下载前按启用规则筛选来源账号和会话，相册聚合后再匹配关键词等条件。
- 一条规则可同时投递到多个目标：多个 QQ 群/频道、多个微信好友、多个 Telegram 会话可以混排；每个目标单独发送、单独记日志，一个失败不影响其它目标。
- 自动提取 Telegram 普通 URL、文字超链接和 URL 按钮；可见 URL 不重复追加，隐藏链接会以“文字: URL”形式显示。
- 优先使用 QQ 原生 markdown 发送，若 QQ 官方接口拒绝 markdown，会自动降级为纯文本。
- 定时清理 `data/media/` 下的媒体下载缓存。
- 自动聚合 Telegram 相册/多图图文消息，避免同一组图文被拆成多次转发。
- 使用 QQ 官方机器人 WebSocket 模式连接 QQ。
- 支持转发到 QQ 群、C2C、频道、频道私信场景。
- 通过 Telegram 管理 Bot 查看状态、管理规则、查询日志。
- 提供 Telegram Mini App 管理台，可用可视化规则工坊管理关键词、目标、模板、日志和暂停状态；系统页可直接扫码登录个人微信。
- 内置 RSS / RSSHub 订阅：在管理台「订阅」入口统一管理，新条目发布到 Telegram 频道/群；想让订阅内容进 QQ / 微信，在该频道上再建一条转发规则即可（订阅页的「配置转发规则」按钮会自动预填来源频道）。可选把非中文条目自动翻译成中文（原文在上、译文在下）。
- 使用 Docker Compose 部署到 VPS。
- GitHub Actions 为 PR 运行测试和代码检查。推送 `v*` 标签时，检查通过后自动发布 Docker 镜像。

## 重要限制

1. `TELEGRAM_SESSION_PATH` / 各账号 `session_path` 保存 Telegram 用户登录态，等同账号凭据，必须妥善保管。
2. QQ 群目标使用的是 QQ 官方机器人 API 中的 `group_openid`，不是普通 QQ 群号。
3. QQ 官方机器人不同场景的主动发送能力不同。部分群或频道发送可能需要先由 QQ 目标会话给机器人发送一条消息，以便程序缓存最近的 QQ `msg_id`。
4. 媒体转发已支持常见图片、视频、语音、文件场景，但某些 QQ 目标类型不支持直接上传时会退化为文本说明。
5. QQ 原生 markdown 能否显示取决于 QQ 官方机器人权限和消息场景；程序会优先尝试 markdown，失败后自动降级为纯文本。
6. Telegram 匿名管理员消息、频道签名消息、隐私受限的转发消息，可能无法拿到真实发送者 ID。
7. RSS 订阅为进程内单实例调度；Telegram 发送在“响应丢失 / 进程中断”后不能保证 exactly-once，重试可能造成重复发布。条目去重与“首次基线”策略可避免正常情况下的重复推送。
8. RSS 抓取默认禁止访问非公网地址（SSRF 防护）。自建 RSSHub 与转发器同机时，需把主机名加入 `RSS_ALLOWED_PRIVATE_HOSTS` 白名单。
9. RSS 自动翻译使用 OpenAI 兼容的 `/v1/chat/completions` 接口（可自选服务商与模型），译文质量与限流取决于所选服务；翻译失败会自动回退原文，不影响发布。
10. **个人微信只能“回复”最近主动给本号发过消息的联系人**。微信 iLink 协议要求每次发送都携带该联系人的 `context_token`，它只能从对方发来的消息中获得。因此转发到微信前，需要对方先发一条消息；收到后程序会自动缓存，并在 `data/weixin/<账号>/credentials.json` 中持久化。**token 无法主动刷新**（协议里没有换发接口），只能等对方再发一条消息；程序能做的优化是：每次重试都重新读取最新 token、`sendmessage` 响应里若带回新 token 会自动落库、管理台联系人卡片显示 token 新鲜度、失效后打上 `token_stale` 标记并在对方下次发消息时自动清除。
11. 个人微信走的是腾讯 `openclaw-weixin` / iLink 通道（扫码登录 + 长轮询），不是公开稳定的开放平台接口，协议细节可能调整；登录态失效（`errcode=-14`）时程序会清空凭证并重新等待扫码。
12. 微信来源只支持好友私聊（1:1），不支持群聊；语音消息保存为 `.silk`，不做转码。
13. **QQ 来源受官方机器人权限限制**：群里通常要 `@机器人` 才会收到消息（部分场景可收到全部群消息），频道只收到 @ 消息，私聊/C2C 正常；机器人不会收到自己发出的消息。
14. QQ 附件（图片/视频/语音/文件）会在收到消息时立刻下载到 `data/media/qq/<会话ID>/`，再作为真实文件转发（Telegram 用 `send_file`，微信走 CDN 上传）；受 `QQ_MAX_MEDIA_MB` 限制，超限或下载失败时退化成 `[图片] https://...` 文本说明。QQ CDN 链接有时效，转发到队列积压过久或关闭下载时只能拿到链接。
15. **文件名的还原**：微信、QQ 入站时会记录原始文件名（`media_filenames`），转发到 Telegram 用 `DocumentAttributeFilename` / Bot API `filename` 还原，转发到微信写进 `file_item.file_name` 并自动补扩展名。**QQ 上传接口必须带 `file_name` 字段，否则客户端显示「未命名」且没有扩展名**——现在会带上原始文件名（缺扩展名时用本地后缀补）。QQ 原生只预览 `jpg/png`、`mp4`、`silk`，其它格式按 `file_type=4` 以文件形式发送；若该场景仍被拒，会降级成带文件名的文本消息而不是整条失败。
16. **防回环**：转发到 Telegram 后，程序会记录自己发出的消息 ID，监听侧自动跳过；同时「来源会话 = 目标会话」的投递会被直接跳过（日志状态 `skipped`），避免 TG → TG 自激。
17. 用 Bot API 发送 Telegram 目标时，Bot 必须已经在目标会话里，且不能主动私聊用户；Bot 也无法发送到收藏夹，需要收藏夹时请用用户账号。

## 文件结构

```text
app/
  main.py                    # 主入口
  channels/                  # 跨平台投递路由（QQ / 微信 / Telegram）
  telegram_user/             # Telegram 用户账号登录与监听
  telegram_outbound/         # 转发到 Telegram（用户账号 / Bot API 发送 + 防回环登记）
  telegram_admin/            # Telegram 管理 Bot
  weixin/                    # 个人微信 iLink 通道（扫码登录、长轮询、媒体加解密）
  qq_official/               # QQ 官方机器人 WebSocket 发送模块
  rules/                     # 转发规则匹配与格式化
  rss/                       # RSS / RSSHub 订阅抓取、去重、发布与调度
  storage/                   # SQLite 数据库与 Repository
  worker/                    # 转发队列与 RSS worker
Dockerfile
docker-compose.yml              # VPS 默认使用 GHCR 远程镜像
docker-compose.build.yml        # 本地构建/调试使用
.env.example
.github/workflows/docker-image.yml
```

## VPS 部署

### 1. 安装 Docker 与 Docker Compose

以 Ubuntu/Debian 为例，建议按 Docker 官方文档安装 Docker Engine 和 Compose 插件。安装完成后确认：

```bash
docker version
docker compose version
```

### 2. 准备镜像

默认的 [docker-compose.yml](docker-compose.yml) 不在 VPS 上构建镜像，而是拉取你通过 GitHub Actions 发布到 GHCR 的真实镜像。

先在本地或 GitHub 上打一个版本标签并推送：

```bash
git tag v0.1.0
git push origin v0.1.0
```

GitHub Actions 构建完成后，镜像地址通常是：

```text
ghcr.io/<GitHub用户名或组织名>/<仓库名>:latest
ghcr.io/<GitHub用户名或组织名>/<仓库名>:v0.1.0
```

### 3. 上传部署文件到 VPS

VPS 上至少需要这些文件：

```text
docker-compose.yml
.env.example
```

如果你使用 `git clone` 部署，也可以上传完整项目目录：

```bash
git clone <你的仓库地址> tgqq-forwarder
cd tgqq-forwarder
```

### 4. 创建配置文件

```bash
cp .env.example .env
nano .env
```

必须填写：

```env
TGQQ_IMAGE=ghcr.io/你的GitHub用户名/你的仓库名:latest
TELEGRAM_API_ID=123456
TELEGRAM_API_HASH=请替换为你的_api_hash
TELEGRAM_PHONE=+8613800000000
TG_ADMIN_BOT_TOKEN=123456:请替换为你的管理BotToken
ADMIN_TELEGRAM_USER_IDS=11111111,22222222
TG_ADMIN_BOT_CONNECT_TIMEOUT=15
TG_ADMIN_BOT_REQUEST_TIMEOUT=30
TG_ADMIN_BOT_POOL_TIMEOUT=15
TG_ADMIN_BOT_POLL_TIMEOUT=30
TG_ADMIN_BOT_POLL_READ_TIMEOUT=45
# 可选：Bot API（api.telegram.org）代理。留空则沿用容器 HTTP_PROXY / HTTPS_PROXY。
# Telethon 走 MTProto，不受此项影响；RSS 发布与管理 Bot 共用该设置。
# TELEGRAM_BOT_PROXY=http://host.docker.internal:7890
# TELEGRAM_BOT_PROXY=socks5://host.docker.internal:1080
QQ_BOT_APPID=请替换为你的QQ机器人AppID
QQ_BOT_SECRET=请替换为你的QQ机器人Secret
```

说明：

- `TGQQ_IMAGE` 必须填写 GitHub Actions 已发布到 GHCR 的真实镜像地址，例如 `ghcr.io/alice/tgqq-forwarder:latest`。
- `TELEGRAM_API_ID` 和 `TELEGRAM_API_HASH` 从 <https://my.telegram.org/apps> 获取。
- `TG_ADMIN_BOT_TOKEN` 由 Telegram 的 BotFather 创建。
- `ADMIN_TELEGRAM_USER_IDS` 是允许管理本程序的 Telegram 用户 ID，多个 ID 用英文逗号分隔。
- `QQ_BOT_APPID` 与 `QQ_BOT_SECRET` 来自 QQ 官方机器人后台。

### 5. 首次登录 Telegram 用户账号

首次运行前，需要授权 Telegram 用户账号。

**单账号（兼容旧配置）**：

```bash
docker compose run --rm tgqq-forwarder python -m app.telegram_user.login
```

登录成功后，session 文件会保存到：

```text
data/sessions/user.session
```

（Telethon 运行时还可能生成同目录下的 `user.session-journal`，属正常现象。）

**多账号**：在 `.env` 配置 `TELEGRAM_ACCOUNTS_JSON` 后，分别或一次登录全部账号。  
默认每个账号使用独立子目录，避免 `.session` / `.session-journal` 混在同一层：

```text
data/sessions/main/account.session
data/sessions/news/account.session
```

配置示例：

```env
TELEGRAM_SESSIONS_DIR=/app/data/sessions
TELEGRAM_ACCOUNTS_JSON=[{"id":"main","phone":"+8613800000000"},{"id":"news","phone":"+8613900000000"}]
```

```bash
docker compose run --rm tgqq-forwarder python -m app.telegram_user.login --account main
docker compose run --rm tgqq-forwarder python -m app.telegram_user.login --account news
# 或
docker compose run --rm tgqq-forwarder python -m app.telegram_user.login --account all
```

按提示输入验证码。如开启两步验证，还需要输入 Telegram 二步验证密码。  
不要泄露任何 `*.session` 文件。

### 6. 启动服务

默认从 `TGQQ_IMAGE` 指定的 GHCR 镜像拉取并启动：

```bash
docker compose pull
docker compose up -d
```

查看日志：

```bash
docker compose logs -f
```

如果启用了 Mini App，Compose 会把容器内 `${MINI_APP_PORT:-8000}` 端口映射到主机同名端口，请用 HTTPS 反向代理暴露给 Telegram。

停止服务：

```bash
docker compose down
```

更新到最新远程镜像：

```bash
docker compose pull
docker compose up -d
```

如果你明确要在 VPS 上本地构建，而不是使用 GHCR 镜像，请使用本地构建专用文件：

```bash
docker compose -f docker-compose.build.yml up -d --build
```

## 配置项说明

`.env.example` 中的主要配置：

```env
APP_ENV=production
TZ=Asia/Shanghai
LOG_LEVEL=INFO
TGQQ_IMAGE=ghcr.io/你的GitHub用户名/你的仓库名:latest

DATA_DIR=/app/data
LOG_DIR=/app/data/logs
MEDIA_DIR=/app/data/media
DATABASE_URL=sqlite+aiosqlite:////app/data/app.db

TELEGRAM_API_ID=123456
TELEGRAM_API_HASH=请替换为你的_api_hash
TELEGRAM_PHONE=+8613800000000
TELEGRAM_SESSION_PATH=/app/data/sessions/user.session
TELEGRAM_SESSIONS_DIR=/app/data/sessions
# 多账号示例（省略 session_path 时默认 sessions/<id>/account.session）：
# TELEGRAM_ACCOUNTS_JSON=[{"id":"main","phone":"+8613800000000"},{"id":"news","phone":"+8613900000000"}]
TELEGRAM_REQUIRE_ALL_ACCOUNTS=true
TELEGRAM_RECONNECT_ENABLED=true
TELEGRAM_RECONNECT_DELAY_SECONDS=5.0
TELEGRAM_DEDUPE_CROSS_ACCOUNT=false
TELEGRAM_DOWNLOAD_MEDIA=true
TELEGRAM_FORWARD_LINK_PREVIEW_MEDIA=false
TELEGRAM_MAX_MEDIA_MB=20
TELEGRAM_ALBUM_BUFFER_SECONDS=2.0
MEDIA_CLEANUP_INTERVAL_SECONDS=3600
MEDIA_RETENTION_SECONDS=86400
FORWARD_LOG_RETENTION_DAYS=0
RSS_HISTORY_RETENTION_DAYS=0

# RSS / RSSHub 订阅（在 Mini App「订阅」入口管理，默认复用管理 Bot 发布）
RSS_ENABLED=true
# 可选：独立发布 Bot 的 token，只用于 sendMessage，不会开启 getUpdates
# RSS_BOT_TOKEN=123456:请替换为发布BotToken
RSS_POLL_SECONDS=10
RSS_REQUEST_TIMEOUT_SECONDS=20
RSS_MAX_FEED_BYTES=2097152
RSS_MAX_ENTRIES_PER_FEED=500
RSS_SEND_INTERVAL_SECONDS=1.1
RSS_MAX_SEND_ATTEMPTS=5
# 非公网地址默认拒绝；自建 RSSHub（如 docker-compose 服务名 rsshub）在此显式登记
RSS_ALLOWED_PRIVATE_HOSTS=
# RSS 条目自动翻译：调用 OpenAI 兼容的 /v1/chat/completions 接口，源语言自动检测，
# 非中文才翻译，原文在上、译文在下。可对接 OpenAI、DeepSeek、通义千问、自建网关等。
# 接口地址可填完整端点（.../v1/chat/completions）或基础地址（.../v1，自动补全）。
# API Key 与接口地址均视为凭据不要外泄；翻译失败自动回退原文，可整体关闭。
RSS_TRANSLATE_ENABLED=true
RSS_TRANSLATE_TARGET=ZH
RSS_TRANSLATE_API_URL=https://api.openai.com/v1/chat/completions
RSS_TRANSLATE_API_KEY=
RSS_TRANSLATE_MODEL=gpt-4o-mini
RSS_TRANSLATE_TIMEOUT_SECONDS=30
RSS_TRANSLATE_MAX_CHARS=1200
RSS_TRANSLATE_MAX_CONCURRENCY=1
RSS_TRANSLATE_MAX_ATTEMPTS=3
RSS_TRANSLATE_RETRY_BACKOFF_SECONDS=1

TG_ADMIN_BOT_TOKEN=123456:请替换为你的管理BotToken
ADMIN_TELEGRAM_USER_IDS=11111111,22222222
TG_ADMIN_BOT_CONNECT_TIMEOUT=15
TG_ADMIN_BOT_REQUEST_TIMEOUT=30
TG_ADMIN_BOT_POOL_TIMEOUT=15
TG_ADMIN_BOT_POLL_TIMEOUT=30
TG_ADMIN_BOT_POLL_READ_TIMEOUT=45
# 可选：Bot API（api.telegram.org）代理。留空则沿用容器 HTTP_PROXY / HTTPS_PROXY。
# Telethon 走 MTProto，不受此项影响；RSS 发布与管理 Bot 共用该设置。
# TELEGRAM_BOT_PROXY=http://host.docker.internal:7890
# TELEGRAM_BOT_PROXY=socks5://host.docker.internal:1080

QQ_BOT_APPID=请替换为你的QQ机器人AppID
QQ_BOT_SECRET=请替换为你的QQ机器人Secret
QQ_ENABLE_GROUP_C2C=true
QQ_ENABLE_GUILD_DIRECT_MESSAGE=false
QQ_ALLOW_SEND_WITHOUT_CACHED_MSG_ID=true
QQ_USE_MARKDOWN=true
QQ_AI_MODERATION_ENABLED=false

MINI_APP_ENABLED=true
MINI_APP_HOST=0.0.0.0
MINI_APP_PORT=8000
MINI_APP_PUBLIC_URL=https://你的域名.example.com
MINI_APP_AUTH_TTL_SECONDS=3600
MINI_APP_ALLOWED_ORIGINS=https://你的域名.example.com

# 单条 QQ 发送（含多图与重试）总超时；超时后记失败并继续消费队列
QQ_SEND_TIMEOUT_SECONDS=120
# QQ 入站附件下载（图片/视频/文件）；关闭后转发只带 `[图片] https://...` 文本
QQ_DOWNLOAD_MEDIA=true
QQ_MAX_MEDIA_MB=20
QQ_MEDIA_TIMEOUT_SECONDS=30
FORWARD_QUEUE_SIZE=1000
FORWARD_CONCURRENCY=4
FORWARD_DRAIN_TIMEOUT_SECONDS=10
TGQQ_STOP_GRACE_PERIOD=30s

# 转发到 Telegram（QQ / 微信 → TG）。目标用「用户账号」发送时不需要任何新配置，
# 直接复用已登录的 Telethon 账号；想用 Bot API 发送时再填下面两项。
# 留空会依次回退 RSS_BOT_TOKEN、TG_ADMIN_BOT_TOKEN。
TELEGRAM_SEND_BOT_TOKEN=
# 单条 Telegram 发送超时（秒）
TELEGRAM_SEND_TIMEOUT_SECONDS=60

# 个人微信（可选，默认关闭）。开启后可用扫码登录，把微信消息转发到 QQ，
# 或把 Telegram 消息转发到微信好友。
WEIXIN_ENABLED=false
WEIXIN_ACCOUNT_ID=default
# 登录凭证与 context_token 落盘目录（0600 权限，等同账号凭据）
WEIXIN_STATE_DIR=/app/data/weixin
WEIXIN_BASE_URL=https://ilinkai.weixin.qq.com
WEIXIN_CDN_BASE_URL=https://novac2c.cdn.weixin.qq.com/c2c
# 扫码 bot 类型，与 openclaw-weixin 默认值一致，一般无需修改
WEIXIN_BOT_TYPE=3
# 长轮询超时与接口超时（秒）
WEIXIN_LONG_POLL_TIMEOUT_SECONDS=35
WEIXIN_API_TIMEOUT_SECONDS=60
# 二维码轮询间隔与最多自动刷新次数
WEIXIN_QR_POLL_INTERVAL_SECONDS=1.5
WEIXIN_QR_MAX_REFRESH=3
# 单条微信发送超时（秒）与单条文本长度上限（超长会自动分段）
WEIXIN_SEND_TIMEOUT_SECONDS=60
WEIXIN_MAX_TEXT_CHARS=1500
# 微信连续发送会被限流（errcode=-2 prepare failed）；两条消息最小间隔与 -2 重试间隔
WEIXIN_SEND_MIN_INTERVAL_SECONDS=2
WEIXIN_SEND_RETRY_DELAYS_SECONDS=2,4
# token 失效时把消息挂起，等对方发消息（token 刷新）后自动补发（默认关闭）
WEIXIN_PENDING_SEND_ENABLED=false
WEIXIN_PENDING_SEND_TTL_SECONDS=3600
WEIXIN_PENDING_SEND_MAX_PER_CONTACT=5
WEIXIN_PENDING_SEND_RETRY_SECONDS=120
# 微信媒体收发开关与单文件大小上限
WEIXIN_DOWNLOAD_MEDIA=true
WEIXIN_SEND_MEDIA=true
WEIXIN_MAX_MEDIA_MB=20
```

转发默认同时处理最多 4 个目标，同一目标 ID 按消息入队顺序发送。`FORWARD_QUEUE_SIZE` 统计等待和投递中的来源消息，达到上限会记录丢弃。规则配置变更、停用或删除后，按旧版本排队的投递会记为 `skipped`。开启 `TELEGRAM_DEDUPE_CROSS_ACCOUNT` 后，同一条 Telegram 消息按命中的规则去重，每条规则只投递一次。正常停机默认共用 10 秒等待 Telegram 已接收的消息处理完成、合并相册并排空转发队列。提高 `FORWARD_DRAIN_TIMEOUT_SECONDS` 时，请给 Docker 的 `TGQQ_STOP_GRACE_PERIOD` 留出额外的通道关闭时间。

## 个人微信（扫码登录）

个人微信通过腾讯 `openclaw-weixin`（iLink / ClawBot）通道接入：扫码登录换取 `bot_token`，随后用长轮询 `ilink/bot/getupdates` 收消息、`ilink/bot/sendmessage` 发消息，**不需要 Webhook 回调地址，也不需要 AppID / Secret**。

微信入站附件按 `WEIXIN_MAX_MEDIA_MB` 在读取时限制大小，超限会提前停止下载。配置了上限时，媒体 CDN 需返回未压缩的密文。

### token 失效与「挂起补发」

`context_token` 只能从对方发来的消息里拿到，协议**没有换发/刷新接口**。所以当它过期时（`errcode=-2 prepare failed`，与限流同码），唯一能刷新它的方式就是让对方再给本号发一条消息。

打开 `WEIXIN_PENDING_SEND_ENABLED=true` 后，发送失败的消息不会被丢弃，而是**挂起等待**：

- 对方下次发消息 → token 刷新 → 立刻自动补发（按原顺序）。长文本从尚未确认送达的段落继续发送。
- 后台每 `WEIXIN_PENDING_SEND_RETRY_SECONDS` 秒也会再试一次（覆盖「只是限流」的情况）
- 最多等 `WEIXIN_PENDING_SEND_TTL_SECONDS`（默认 1 小时），每个联系人最多挂起 `WEIXIN_PENDING_SEND_MAX_PER_CONTACT` 条，超出丢最旧的
- 补发时检查转发暂停状态和原规则版本。暂停期间尝试补发，或原规则已停用、删除、更改时，该条投递记为 `skipped`
- 系统页显示当前挂起条数。补发结束后，原日志的 `pending` 更新为 `success`、`skipped` 或 `failed`，过期和被淘汰的消息记为 `failed`

注意：挂起队列在内存里，**重启进程会丢失**；挂起超过保留时长后媒体文件也可能已被清理。

### 1. 开启通道

在 `.env` 中设置 `WEIXIN_ENABLED=true` 后重启容器：

```bash
docker compose up -d
```

首次启动没有凭证时，服务会自动申请二维码，日志里会打印二维码图片路径和扫码内容：

```bash
docker compose logs -f | grep -i weixin
```

微信接口返回的 `qrcode_img_content` 是扫码链接（`https://liteapp.weixin.qq.com/...`），程序会用 `segno` 在本地渲染成二维码图片，不依赖任何第三方二维码服务。

### 2. 扫码登录（两种方式任选）

方式 A：终端扫码登录（推荐，Docker 部署同样适用）

```bash
docker compose run --rm tgqq-forwarder python -m app.weixin.login
```

程序会直接在终端打印 ASCII 二维码，同时给出二维码图片路径（`/app/data/weixin/default/login-qrcode.png`）。用微信「扫一扫」后在手机上确认即可。凭证写入 `data/weixin/<账号>/credentials.json`，重启后自动复用。

方式 B：管理台扫码

打开 Telegram Mini App 管理台 → 「系统」页 → 「个人微信」面板 → 「扫码登录」，二维码会直接显示在页面上，扫码确认后状态自动变为「已登录」（后台长轮询约 30 秒返回一次状态，最多等待半分钟）。

### 3. 配置规则

在规则工坊里：

- **来源平台** 选 `Telegram`、`个人微信` 或 `QQ 机器人`，留空表示任意；
- **投递目标** 是一个列表，可以点「＋ 添加目标」加任意多行，每行独立选择平台（`QQ 机器人` / `个人微信` / `Telegram`）与目标 ID；
- 目标是微信时，目标 ID 选一个已缓存联系人（wxid），类型固定为 `friend`；
- 目标是 Telegram 时，类型选 `用户账号发送`（默认，可再选发送账号）或 `Bot 发送`；目标 ID 填数字 `chat_id`、`@频道用户名`，或 `me`（收藏夹，仅用户账号）；
- 点下方的「QQ 缓存目标」/「微信联系人」/「Telegram 会话」卡片可以直接把该目标追加进列表，重复的会自动跳过。

微信目标只能发给最近主动给本号发过消息的联系人，因为协议要求每次发送都带上该联系人的 `context_token`。联系人列表会随收到的消息自动累积，可在规则工坊的微信联系人卡片中直接选择。

**QQ / 微信 → Telegram 的最小配置**：建一条来源平台为 `QQ 机器人`（或 `个人微信`）、匹配模式为「全部消息」、目标为某个 Telegram 会话的规则即可。用用户账号发送时，消息会显示为该 Telegram 账号发出的；想让频道里显示为机器人发的，就改用 `Bot 发送`，并把 Bot 拉进目标频道。

### 4. 让 RSS 订阅内容进 QQ / 微信

订阅本身只发布到 Telegram，所以需要两跳：

1. 在「订阅」页把订阅发到一个 Telegram 频道/群；
2. 在同一订阅上点「配置转发规则」，来源频道已自动填好，你只需添加 QQ / 微信目标。

这条规则对频道里所有消息生效（包括发布 Bot 发的帖子），所以建议该频道专用于订阅。

### 5. 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 日志提示「微信需要扫码登录」 | 没有凭证或凭证失效，按上面步骤扫码 |
| 管理台二维码显示「二维码图片未能生成」 | 镜像里缺少 `segno`（旧镜像），重新构建镜像；也可改用终端 `python -m app.weixin.login` 扫码 |
| 发送失败：缺少 context_token | 对方还没有给本号发过消息，先让对方发一条 |
| 发送失败：errcode=-2 prepare failed | 要么是连续发送触发限流，要么是该联系人的 context_token 已过期（两者错误码相同）。程序会按 `WEIXIN_SEND_RETRY_DELAYS_SECONDS` 自动退避重试，并在重试时重新读取最新 token；仍失败会让对方在微信里给本号发一条消息刷新 token，或调大 `WEIXIN_SEND_MIN_INTERVAL_SECONDS` 降低发送频率。规则工坊的微信联系人卡片会显示「token 已失效 / N 小时前刷新」 |
| 登录态失效（errcode=-14） | 手机端退出了登录或长时间未使用，程序会清空凭证并重新等待扫码 |
| 二维码反复过期 | 已自动刷新 3 次后停止；重新点击「扫码登录」或重启服务 |
| RSS 订阅发不到微信 | 订阅只发 Telegram；需要在订阅页点「配置转发规则」，在该频道上建一条目标为微信的转发规则，并确保该微信联系人给本号发过消息（context_token） |
| 只想微信→QQ，不需要 Telegram | 设置 `TELEGRAM_ENABLED=false`、`QQ_ENABLED=false/true` 按需组合 |
| QQ / 微信消息没有转发到 Telegram | 确认规则来源平台、来源会话/发送者过滤是否命中；Telegram 目标若是 `Bot 发送`，Bot 必须已在目标会话内；日志里状态 `skipped` 且提示「目标与来源是同一个会话」表示被防回环保护拦下了 |
| Telegram 目标发送失败：账号未启动 | 目标里选的 `account_id` 不在 `TELEGRAM_ACCOUNTS_JSON` 里，或该账号未登录；留空则使用默认账号 |
| QQ 群里机器人收不到消息 | QQ 官方机器人在群里通常需要 `@机器人`；确认 `QQ_ENABLE_GROUP_C2C=true`，且机器人已入群 |
| QQ 图片/文件转发成了链接 | 附件超过 `QQ_MAX_MEDIA_MB`、下载失败（CDN 链接过期/网络问题）或 `QQ_DOWNLOAD_MEDIA=false`；看日志里的 `Skip QQ attachment` / `Failed to download QQ attachment` |
| 转发到微信的文件名叫「媒体」或没有扩展名 | 旧版本拿规则名当 `file_item.file_name`；现在改为原始文件名并自动补扩展名，重新转发即可 |
| 文件发到 QQ 显示「未命名」或格式不对 | QQ 上传接口要求带 `file_name`；现在会带上原始文件名并补扩展名。若文件仍变成一条文本，说明该场景拒绝了 `file_type=4`，程序已降级为 `[文件] 名称` |

## Telegram Mini App 管理台

本项目内置一个 Telegram Mini App 管理台，用于替代复杂的 `/add_rule` 长命令。管理台提供：

- 运行状态总览：Telegram 连接、QQ WebSocket、个人微信登录态、转发暂停状态、队列深度。
- 规则工坊：选择来源平台/会话、维护多目标投递列表（QQ / 微信 / Telegram 可混排），编辑关键词、正则、媒体类型、模板并实时预览。
- 规则库：编辑、复制、启用/禁用、删除规则，卡片上直接显示该规则的多个目标；关键词规则会自动解码显示。
- 日志页：查看最近转发结果和错误（每个目标一条，含来源/目标平台与目标 ID）。
- 系统页：下载完整备份、校验并还原全部应用数据，查看部署状态、个人微信扫码登录与排查提示。

### 外观与移动导航

新客户端默认使用「潮汐信图」，浅色为晨潮，深色为夜航。原有的石墨薄荷、群青纸面和琥珀路线图仍可在「系统与部署 → 外观」选择，已保存的偏好保持不变。明暗模式与主题独立：浅色、深色或自动（优先跟随 Telegram，普通浏览器跟随系统）。外观只保存在当前客户端。

手机底部保留总览、规则、订阅和日志。总览显示最近 5 条投递；从近 30 条中统计的失败数可直达完整失败日志。点通道状态可跳到对应的 Telegram、QQ 或微信设置。

### RSS 订阅工作清单

有失败的订阅排在前面；桌面可在原位展开条目历史，手机使用独立详情，返回保留原筛选。选择或手填 Telegram 目标后，可在同一数字频道的 QQ 转发规则里继续编辑，也可以另建一条；候选规则不代表已绑定。重试只把失败条目重新排队，不代表已发送；预览不保存也不发送，试发会向目标发送消息。

### 完整备份与还原

在管理台「系统与部署 → 完整备份与还原」操作：

1. 点击「下载完整备份」，保存生成的 ZIP。
2. 还原时选择 ZIP，等待上传与校验，核对备份时间、文件数量和数据大小。
3. 勾选覆盖确认，点击「确认还原并重启」。程序先关闭发送器、数据库和登录会话，启动前自动保留一份当前完整备份，再应用还原数据。
4. 服务重新启动后重新打开管理台，查看「最近还原」结果。「还原前保留的备份」可下载，用于再次还原、回退。

备份覆盖全部已持久化的应用数据：数据库中的规则、全部目标、QQ 屏蔽词、RSS 订阅与条目历史、转发日志和暂停状态；全部有效配置（含 AI 接口、机器人凭据与管理员名单）；Telegram 会话文件、微信登录凭据、已下载媒体与日志文件。`DATA_DIR` 外单独配置的数据库、会话、微信、媒体和日志路径也会收集。

数据库和 SQLite 会话使用在线备份 API，包含已提交的 WAL 内容；其他文件保存读取时已落盘的内容。进程内尚未落盘的队列、程序源码、Conda 环境和 Docker 镜像不在数据备份内。暂存文件和历史备份不会递归打包；符号链接/目录联接会被拒绝，避免误包含其他目录。

**ZIP 包未加密，包含密钥和登录会话。仅管理员可下载或上传，请妥善保管并仅还原可信备份。** 校验预览不会显示凭据。还原会覆盖当前数据，并恢复备份里的管理 Bot 和管理员名单；如与当前不同，需要从恢复后的管理 Bot 重新进入管理台。

还原时所有路径会迁移到当前 `DATA_DIR` 下，自定义外部目录也会收纳到其中；不会按备份里的绝对路径向系统任意位置写入。外部目录原文件保留，应用改用还原后的副本。有效配置保存在 `DATA_DIR/.restored-settings.json`，优先于 `.env` 与容器环境变量；之后调整配置需编辑此文件，或删除它以重新使用 `.env`。原 `.env` 若存在，会一并保存为 `DATA_DIR/.restored.env` 供参考。

还原包会核对格式、文件清单、大小、SHA-256 与数据库完整性，并拒绝路径穿越、重复路径、链接和解压超限。覆盖期间记录恢复日志；写入失败会回退，意外退出后会在下次启动、打开数据库前恢复。如果数据切换已提交，重启会完成收尾并保留原始回滚编号。还原前备份保留在 `DATA_DIR/.backup/rollback-*.zip`，可在系统页下载。完整备份目前支持项目默认的文件型 SQLite；建议用同版本程序还原。

默认限制可以在配置中调整；反向代理也需要允许相应上传大小及处理时间：

```env
BACKUP_MAX_ARCHIVE_MB=1024
BACKUP_MAX_UNPACKED_MB=4096
BACKUP_MAX_FILES=100000
```

```nginx
client_max_body_size 1024m;
proxy_read_timeout 600s;
proxy_send_timeout 600s;
```

没有 Mini App 时可使用 CLI（路径按自己的备份位置替换）：

```powershell
conda run -n tgqq-forwarder python -m app.backup create ./tgqq-backup.zip
conda run -n tgqq-forwarder python -m app.backup inspect ./tgqq-backup.zip
conda run -n tgqq-forwarder python -m app.backup restore ./tgqq-backup.zip --confirm
```

CLI 还原先校验并安排任务；随后启动或重启服务才会执行覆盖。重启前可保留当前服务运行，覆盖阶段的数据目录锁会阻止其他实例同时使用数据。还原前备份会自动产生，命令不会直接覆盖运行中的数据库。

### Mini App 配置

`.env` 中启用并配置：

```env
MINI_APP_ENABLED=true
MINI_APP_HOST=0.0.0.0
MINI_APP_PORT=8000
MINI_APP_PUBLIC_URL=https://你的域名.example.com
MINI_APP_AUTH_TTL_SECONDS=3600
MINI_APP_ALLOWED_ORIGINS=https://你的域名.example.com
```

安全规则：

1. Mini App API 会校验 Telegram 传入的 `initData` HMAC 签名，不能伪造前端用户 ID。
2. 只有 `ADMIN_TELEGRAM_USER_IDS` 中的 Telegram 用户能调用管理 API。
3. 前端不会展示 `TG_ADMIN_BOT_TOKEN`、Telegram session、QQ secret 等敏感信息。
4. Telegram Mini App 生产环境必须使用公网 HTTPS；普通 HTTP 或内网地址不能作为正式入口。

### 打开 Mini App

启动服务后，管理 Bot 会注册 `/app` 命令。如果配置了 `MINI_APP_PUBLIC_URL`，可以：

```text
/app
```

然后点击“打开 Mini App 管理台”。Bot 也会尝试把 Telegram 菜单按钮设置为 Mini App 入口；如果 Telegram API 拒绝菜单按钮设置，服务只记录 warning，不影响转发。

也可以在 BotFather 中手动配置 Menu Button/Web App URL 为 `MINI_APP_PUBLIC_URL`。

### 反向代理示例

Caddy：

```caddyfile
你的域名.example.com {
  reverse_proxy 127.0.0.1:8000
}
```

Nginx：

```nginx
server {
    listen 443 ssl http2;
    server_name 你的域名.example.com;

    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

排查顺序：

- 浏览器访问 `https://你的域名.example.com/healthz` 应返回 `{"ok":true}`。
- `MINI_APP_PUBLIC_URL` 必须和 BotFather/菜单按钮 URL 一致。
- 管理账号 ID 必须在 `ADMIN_TELEGRAM_USER_IDS` 中。
- 若提示 `init_data_expired`，关闭 Mini App 后从 Telegram 重新打开。
- 若 QQ 目标为空，先在目标 QQ 群/C2C/频道里给机器人发一条消息或 @ 机器人。

## 相册、多图图文、链接、Markdown 与媒体清理

### Telegram 相册/多图图文聚合

Telegram 的多图图文消息在底层可能按多条 `NewMessage` 到达，但它们共享同一个 `grouped_id`。程序会等待一个很短的窗口，把同一组消息合并后再转发，避免出现“第一张图单独发一次，剩余图片和文字又发一次”的情况。

默认配置：

```env
TELEGRAM_ALBUM_BUFFER_SECONDS=2.0
```

含义：同一相册组等待 2 秒聚合。网络较慢或仍偶发拆分时，可调大到 `3.0` 或 `5.0`。设置为 `0` 可禁用聚合。

群聊和 C2C 私聊启用 `QQ_USE_MARKDOWN=true` 时，程序会优先把图片与正文合成**一条 Markdown 图文消息**，支持单张图片及纯图片相册。图片先上传到 QQ 官方素材接口，再通过 `qqbot-media://` 引用嵌入正文，因此不需要自建图床，标题、加粗和文字超链接也能保留。发送结束后会释放本次上传的素材配额，QQ 已发送消息中的图片副本不受影响。依据：[QQ 官方文档：Markdown 图片](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/type/markdown.html#图片)、[素材管理](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/material-management.html)（同一官方来源）。

QQ 素材接口支持 PNG、JPEG、GIF、WebP，单张不超过 10MB。素材上传不可用、图文超过消息长度限制，或相册包含视频、语音和其他文件时，会使用媒体与正文分开发送的方式，避免 Markdown 标记被当作媒体附带的普通文本显示：

- 如果聚合后的文本非空，会先发送一条完整文本消息，内容由规则的消息模板渲染。
- 然后按 Telegram 原始顺序逐个发送媒体文件。
- 多媒体场景下，每个媒体消息随附的文字使用规则名；规则名为空时使用 `媒体`。这样可以避免每张图都重复发送完整正文。
- 模板不会暴露本地媒体缓存路径，也不会默认生成 `媒体：photo`、`媒体：photo、video` 这类媒体类型说明。

单媒体回退时先发送媒体（附带规则名，规则名为空时使用 `媒体`），再发送完整 Markdown 正文；媒体审核失败时停止后续正文发送。正文为空时只发媒体。关闭 Markdown 后，单媒体消息仍将正文随媒体一起发送。QQ 平台返回内容违规时停止发送原内容，按违规通知流程处理。

### 消息模板变量

规则的 `message_template` 使用 Python `str.format` 风格占位符，例如 `{text}`、`{sender_name}`。如果模板中使用了不存在的变量或格式化失败，程序会回退到默认模板。

默认模板：

```text
# {source_title_md}

账号：`{account_id}`

**发送者：{sender_name_md}**

{text}

{footer_note}
```

可用变量如下：

| 变量 | 含义 | 为空或注意事项 |
|---|---|---|
| `{message_id}` | Telegram 消息 ID。 | 多图相册聚合后使用该组第一条消息的 ID。 |
| `{chat_id}` | Telegram 会话 ID。 | 可能是频道、群组、私聊 ID；拿不到时为空字符串。 |
| `{chat_title}` | Telegram 会话标题或用户名。 | 私聊可能显示对方名称；拿不到时为空字符串。 |
| `{chat_type}` | Telegram 会话类型。 | 常见值为 `private`、`group`、`channel`、`unknown`。 |
| `{source_title}` | 面向展示的来源标题。 | 优先为 `Telegram：<会话标题>`；没有标题但有会话 ID 时为 `Telegram：<chat_id>`；都没有时为 `Telegram：unknown`。 |
| `{source_title_md}` | 适合放进 Markdown 的来源标题。 | 基于 `{source_title}`，会转义 `\`、`[`、`]`、`*`、`_`、反引号等字符，避免标题破坏 Markdown。默认模板建议用这个变量。 |
| `{account_id}` | 监听该消息的 Telegram 账号配置 ID。 | 对应 `TELEGRAM_ACCOUNTS_JSON` 里的 `id`；单账号兼容模式通常为 `default`；拿不到时为空字符串。默认模板会显示这一行。 |
| `{account_user_id}` | 监听账号登录后的 Telegram 用户数字 ID。 | 账号尚未完成登录或未 stamp 时为空字符串。 |
| `{account_username}` | 监听账号的 Telegram 用户名。 | 不包含 `@`；没有用户名或未 stamp 时为空字符串。 |
| `{sender_id}` | Telegram 发送者 ID。 | 匿名管理员、频道签名、隐私受限转发等场景可能为空。 |
| `{sender_username}` | Telegram 发送者用户名。 | 不包含 `@`；没有用户名时为空字符串。 |
| `{sender_name}` | 面向展示的发送者名称。 | 优先使用显示名，其次用户名，再其次发送者 ID；都没有时为 `unknown`。 |
| `{sender_name_md}` | 适合放进 Markdown 的发送者名称。 | 基于 `{sender_name}` 转义 Markdown 特殊字符。默认模板建议用这个变量。 |
| `{sender_is_bot}` | 发送者是否是 Telegram Bot。 | 渲染为 Python 布尔值文本 `True` 或 `False`。 |
| `{text}` | 最常用的正文变量。 | 来源是 Telegram 原始文本或媒体 caption，并经过格式化处理：可定位的文字超链接会嵌入为 Markdown 链接；链接预览标题/摘要会在不重复时追加到正文后；关键词规则命中时会用 `***关键词***` 高亮。 |
| `{webpage_title}` | Telegram 链接预览标题。 | 只表示网页预览里的标题，不是 Telegram 会话标题；没有链接预览时为空字符串。 |
| `{webpage_description}` | Telegram 链接预览摘要。 | 没有链接预览摘要时为空字符串。 |
| `{webpage_url}` | Telegram 链接预览 URL。 | 经过规范化；没有链接预览 URL 时为空字符串。 |
| `{webpage_preview_text}` | 链接预览标题和摘要的组合文本。 | 按“标题换行摘要”拼接；缺失的部分会跳过。这个变量是原始预览组合，和 `{text}` 中去重追加后的效果不同。 |
| `{raw_url}` | Telegram 链接预览 URL 的兼容变量。 | 当前通常与 `{webpage_url}` 一致；没有链接预览 URL 时为空字符串。 |
| `{media_type}` | 当前消息的首个媒体类型。 | 常见值包括 `photo`、`video`、`voice`、`audio`、`document`、`media`、`link_preview`；没有媒体时为空字符串。多媒体相册只显示第一项，不建议用于展示完整媒体列表。 |
| `{media_path}` | 本地媒体缓存路径。 | 为避免泄露服务器路径，这个变量始终渲染为空字符串。媒体文件仍会通过 QQ 媒体接口单独发送。 |
| `{media_note}` | 媒体说明兼容变量。 | 当前始终为空字符串；不会生成 `媒体：photo` 或多媒体类型摘要。保留此变量是为了兼容旧模板。 |
| `{links_note}` | 需要额外补全的隐藏链接或按钮链接。 | Markdown 格式，多行形如 `- [按钮文字](https://example.com)`；已在正文中可见的 URL 不会重复追加。 |
| `{plain_links_note}` | 纯文本形式的隐藏链接或按钮链接。 | 多行形如 `- 按钮文字: https://example.com`；适合不想依赖 Markdown 链接渲染的模板。 |
| `{keywords_note}` | 关键词命中说明。 | 只有规则是关键词规则且本条消息命中时才有内容，格式为 `检测到关键词：AI、Python`。 |
| `{footer_note}` | 默认模板使用的尾注组合。 | 由 `{links_note}`、`{media_note}`、`{keywords_note}` 按顺序合并并去掉空项；由于 `{media_note}` 当前为空，实际通常只包含补全链接和关键词说明。 |

补充规则：

- 如果模板没有包含 `{links_note}`、`{plain_links_note}` 或 `{footer_note}`，程序仍会把缺失的隐藏链接/按钮链接追加到消息末尾，避免链接丢失。
- 如果模板没有包含 `{keywords_note}` 或 `{footer_note}`，程序仍会把关键词命中说明追加到消息末尾。
- 普通可见 URL 只要已经出现在正文或渲染结果中，就不会再出现在 `{links_note}` 里。
- 多媒体文件列表本身不是模板变量；它由发送层按顺序逐个上传到 QQ。

### Telegram 超链接转发

程序会提取三类 Telegram 链接：

- 普通 URL，例如 `https://example.com`。这类 URL 已在正文可见时不会重复追加。
- 文字超链接，例如 Telegram 中显示为“点击查看”，实际链接是 `https://example.com`。
- URL 按钮，例如消息下方的“查看回复”“打开网页”等按钮。

默认模板会优先把文字超链接渲染回正文，例如 `[点击查看](https://example.com)`；按钮链接没有 Telegram 正文位置，如果按钮文字没有在正文中唯一出现，则会在末尾以 Markdown 链接补全：

```text
- [查看回复](https://example.com/reply)
```

按钮链接只显示按钮文字本身作为链接，不额外标注“按钮”。即使 QQ 场景无法渲染 markdown，隐藏链接和按钮链接仍会以可见 URL 形式显示。

### Telegram 链接预览媒体

默认配置：

```env
TELEGRAM_DOWNLOAD_MEDIA=true
TELEGRAM_FORWARD_LINK_PREVIEW_MEDIA=false
```

`TELEGRAM_DOWNLOAD_MEDIA` 是媒体下载总开关。默认仍会转发 Telegram 消息真实附带的图片、视频、语音和文件，但不会转发 Telegram 对网页链接自动生成的预览图片。若确实需要转发链接预览媒体，可设置 `TELEGRAM_FORWARD_LINK_PREVIEW_MEDIA=true`。

### QQ Markdown

默认配置：

```env
QQ_USE_MARKDOWN=true
```

程序会优先使用 QQ 原生 markdown 消息。默认模板会把 Telegram 来源作为标题、发送者加粗展示，并在末尾追加隐藏链接、按钮链接和 `检测到关键词：...`。当前不会追加媒体类型摘要。若 QQ 官方接口返回“不允许发送原生 markdown”之类的错误，会自动使用纯文本重发。是否能真正显示 markdown 取决于 QQ 官方机器人权限和目标场景。

### QQ 违规拦截与提醒

命中规则里的「QQ 屏蔽词」、AI 判定违规或被 QQ 平台审核拒绝后，该 QQ 目标仅收到固定提醒：

```text
检测到违规信息，已停止转发该条消息。
```

不会补发原文、原文链接或附件，提醒也不携带来源名称、命中词或模型原始回复。原文没有链接时同样可以发送提醒。旧 `QQ_AUDIT_LINK_FALLBACK` 已停用，可从现有 `.env` 中删除。

屏蔽词和 AI 审核都在发送正文或上传附件前执行。QQ 平台审核是最后一道检查；如果 QQ 在多图发送中途才拒绝，程序停止发送剩余内容并提醒，已经成功发出的内容无法由此撤回。

拦截成功发送提醒后，转发日志标记为「已跳过」，记录实际提醒和拦截原因；若提醒也发送失败，则记为失败，不尝试补发原文。同一规则的 Telegram / 微信目标仍照常发送。这里只停止**该条消息**发往 QQ，后续正常消息继续处理。

### QQ 屏蔽词

规则编辑器里的「QQ 屏蔽词」使用不区分大小写的子串匹配。检查范围包括原始正文、渲染后的正文、链接预览、隐藏链接与文件名；即使模板省略原始正文，也不会绕过检查。命中后先发送固定违规提醒，不再调用 AI。

### QQ AI 内容审核

默认关闭。需要时在 `.env` 中启用，重启服务后生效：

```env
QQ_AI_MODERATION_ENABLED=true
QQ_AI_MODERATION_CONFIRM_BLOCKED=true
QQ_AI_MODERATION_TIMEOUT_SECONDS=60
QQ_AI_MODERATION_MAX_CHARS=20000
```

接口地址、API Key 和模型默认分别复用 `RSS_TRANSLATE_API_URL`、`RSS_TRANSLATE_API_KEY`、`RSS_TRANSLATE_MODEL`，不依赖 RSS 或翻译开关。也可为审核单独指定：

```env
QQ_AI_MODERATION_API_URL=https://your-ai-gateway.example/v1/chat/completions
QQ_AI_MODERATION_API_KEY=your-api-key
QQ_AI_MODERATION_MODEL=your-model
```

接口须支持 Chat Completions 的 `response_format={"type":"json_object"}`，**图片和视频画面审核还要求所选模型支持 `image_url` 图片输入**。审核色情、性交易招揽、政治敏感等内容，普通技术和日常内容按正常消息处理。

审核按完整语境判断，提到 VPN、代理、隧道、下载、免费、白嫖、GitHub、海外平台或课程网站本身不构成违规。正常的开源工具介绍、VPN 产品资讯、免费套餐、地区可用性说明，以及“服务商禁止代理/VPN/隧道”的条款解读，均要求按普通内容处理；不凭工具的潜在用途、未知版权授权或未指定地区的法律推断违规。“其他违规”限于明确的暴力威胁、诈骗、窃取凭据或非法物品交易等实际有害内容。这些正常语境不会让同一条消息里的明确色情、政治煽动或实际有害内容免于审核。

默认启用疑似拦截复核：初审判定放行时不增加请求；初审判定拦截时，以原始文本和同一组图片重新独立判断，以复核结果为准。复核未确认违规时继续审核剩余图片、视频和音轨，全部通过后正常转发，转发日志注明“AI 初审疑似命中，复核未确认违规”；确认拦截时日志注明“已复核”。复核异常同样回落屏蔽词检测，不缓存未经复核的拦截结果。复核计入原有总超时，可能增加疑似消息的请求量和延迟；可设 `QQ_AI_MODERATION_CONFIRM_BLOCKED=false` 关闭。AI 判定仍可能出错，这些规则不等同于 QQ 平台审核标准。

- 文本：检查原始及渲染后的正文、链接预览、链接文字与 URL、文件名和媒体说明。
- 图片：读取真实像素，处理方向并缩放后交给视觉模型，检查画面及画面内文字；动图在整个帧序列上均匀采样。
- 视频：默认每 2 秒抽取一帧，超过 60 帧时增大间隔、覆盖全片时间范围；画面分批审核，同时提取全部音轨并完整分段转录、审核语音内容。静音视频仅检查画面，极短视频至少抽取一帧。
- 音频/语音：转为单声道 MP3，每 60 秒一段，将全部分段上传语音转录接口，再审核转录内容；转录文字也会额外匹配 QQ 屏蔽词。

整个审核发生在任何 QQ 正文、附件发送之前，任一部分被判定违规就只发送固定违规提醒。视频/动图采用抽样，不能保证发现短暂出现的画面；音频主要通过语音转录识别，非语言声音、低清画面或模型误判仍可能漏检。不读取普通文档内部内容或抓取链接目标网页。

**AI 超时或任何异常均回落 QQ 屏蔽词检测，未命中就继续正常转发。** 包括网络/鉴权失败、模型不支持视觉输入、转录不可用、响应格式不合法、未下载媒体、媒体超限或解码失败。已有转录文字会一起参与回落检测；本地屏蔽词本身始终优先执行。转发日志附带回落说明，不将审核失败记为 AI 安全结论，也不发送「检测到违规」提醒；QQ 平台随后真正拒绝内容时仍仅发送违规提醒。

多媒体配置示例：

```env
QQ_AI_MODERATION_MAX_MEDIA_MB=20
QQ_AI_MODERATION_IMAGE_MAX_SIDE=1280
QQ_AI_MODERATION_VIDEO_FRAME_INTERVAL_SECONDS=2
QQ_AI_MODERATION_MAX_VIDEO_FRAMES=60
QQ_AI_MODERATION_MAX_DURATION_SECONDS=600
QQ_AI_MODERATION_TRANSCRIBE_API_URL=
QQ_AI_MODERATION_TRANSCRIBE_API_KEY=
QQ_AI_MODERATION_TRANSCRIBE_MODEL=gpt-transcribe
```

转录接口为空时，从审核接口基础地址推导 `/audio/transcriptions`，凭据沿用审核 API Key；也可单独指定兼容的语音转录服务和模型。自定义网关路径或不提供语音能力的网关需要单独配置。媒体大小限制针对单个源文件，时长限制针对单个音频/视频；超限执行回落策略。完整处理的总超时由 `QQ_AI_MODERATION_TIMEOUT_SECONDS` 控制。

本地环境需要 FFmpeg（含 `ffprobe`）和 Pillow。可用 `conda env create -f environment.yml` 建立环境，已有环境用 `conda install -n tgqq-forwarder ffmpeg -y` 和 `conda run -n tgqq-forwarder python -m pip install -e '.[dev]'` 更新。Docker 镜像已加入 FFmpeg，需要重新构建/更新镜像。来源媒体须先下载落盘，下载关闭或失败时会记录审核回落。

同一进程缓存完整审核结果 5 分钟，最多 256 条；缓存键包含真实媒体内容摘要，相同文字配上不同图片/视频不会复用错误结论。失败结果不缓存。临时帧和音轨在处理完成或取消后清理，审核日志不记录 API 凭据、端点或原始请求与响应。

接口格式参考：[OpenAI 官方图片输入文档](https://developers.openai.com/api/docs/guides/images-vision?api-mode=chat)、[OpenAI 官方语音转录文档](https://developers.openai.com/api/docs/guides/speech-to-text)、[FFmpeg 官方文档](https://ffmpeg.org/ffmpeg-all.html)。

### media 目录清理

默认配置：

```env
MEDIA_CLEANUP_INTERVAL_SECONDS=3600
MEDIA_RETENTION_SECONDS=86400
```

含义：启动时先扫一次，之后每 3600 秒检查一次 `data/media/`（含 `telegram/`、`weixin/`、`qq/` 三个来源的落盘文件），删除修改时间超过 86400 秒的媒体文件，并顺手删掉空目录。设置任一值为 `0` 可禁用清理任务。

因此默认情况下**下载的文件会在 24 小时后被自动删除**。如果希望保留更久（例如做归档），把 `MEDIA_RETENTION_SECONDS` 调大；转发队列积压超过保留时长时，消息里的媒体文件可能已被清掉，投递会失败或只剩文本。

### 数据库历史保留

`FORWARD_LOG_RETENTION_DAYS` 和 `RSS_HISTORY_RETENTION_DAYS` 默认为 `0`，表示保留全部历史。设为正数后，服务启动时和此后每天分批清理超期数据。

RSS 清理移除已发布或已跳过条目的正文和历史记录，并保留去重键。待发、发送中和失败条目继续保留。清理后的条目会从历史列表和计数中移除，仍参与后续抓取去重。

## RSS / RSSHub 订阅推送

链路：**RSS 源 → 内置订阅 worker → Telegram 发布 Bot 发到专用频道 → 既有 Telethon 监听按规则转发到 QQ**。RSS 功能不需要单独的服务，随主程序一起运行。

### 1. 配置订阅

打开 Mini App 管理台，进入「订阅」→「新增订阅」：

- **Feed URL**：RSSHub 路由（如 `https://rsshub.app/github/issue/…`）或任意标准 RSS/Atom 地址。
- **Telegram 目标**：建议填专用频道的**数字 ID**（`-100…`），可从「从监听账号搜索频道」挑选；`@username` 无法作为 TG → QQ 规则的 `source_chat_id`。
- **检查间隔**：60–86400 秒。
- **首次处理策略**：默认「只建立基线」——首次检查只记录已有条目，不推送历史文章；选「发送最近 N 条」可把最新 N 条入队。
- **消息模板**：默认
  ```
  ━━━━━━━━━━━━━━
  📡 {subscription_name}
  🕒 {published_at}

  # {title}

  {summary}

  ┈┈┈┈┈┈┈┈┈┈┈┈┈┈
  🌐 译文
  {translation}

  🔗 {link}
  ```
  层次靠符号与空行做：顶部粗线是**卡片边**，`📡` 订阅名与 `🕒` 时间构成**元信息块**，`# {title}` 的**标题**独立成段，之后是**原文正文**；`┈┈` 细线 + `🌐 译文` 标签把**译文区**和原文明显隔开，`🔗` 收尾给出原文链接。
  标题用 `#` 是为了 **QQ 侧**：订阅消息发到 Telegram 频道时是纯文本（`parse_mode=None`，Telegram Bot API 也没有标题语法），`#` 会原样显示；再由规则转发到 QQ 时走 QQ 原生 markdown，`#` 会被渲染成**一号标题**（`##` 为二号）。如果只在 Telegram 里看，可以把 `# ` 去掉。
  `{published_at}` 渲染为**本地时间**（如 `2026-10-13 08:30`，按容器 `TZ` 换算）。其他可用变量：`feed_title`。原文链接总会附加在末尾，不会重复。
- **空字段自动收行**：模板里某一行引用的占位符**全部为空**时，这一行连同 `🕒`、`🔗` 等图标一起省略；某个空行分隔的**整段**占位符全空时，整段省略（`┈┈` 细线与 `🌐 译文` 标签会跟着译文一起消失）。所以可以放心给可选字段加装饰前缀，源里没时间、没有译文时不会留下孤零零的图标或空行。行内只有部分占位符为空时（如 `{title} · {published_at}`）整行保留，空值位置留空。
- **翻译成中文**：默认勾选。按目标语言判断是否需要翻译，消息里**原文在上、译文在下**。译文**只覆盖模板里出现的原文字段**：模板没写 `{title}` 就不翻译标题，`{translation}` 里也不会出现译文标题；没写 `{summary}` 同理。模板只写 `{translation}`（原文字段全由译文承担）时，标题与摘要都会翻译。译文会缓存到条目上，重试不会重复请求。
- **翻译判断**：默认使用本地规则；中英混排、技术内容可选择 **AI 语义判断**。本地规则先排除链接、邮箱、代码、数字和符号，避免把汉字较多的日文或中文里的完整外语段落直接当作中文跳过。AI 模式逐字段判断正文是否真正需要翻译，产品名、缩写、版本号通常不需要翻译；真正的外语句子即使夹在中文里也会送去翻译。AI 判断使用已有翻译接口、凭据和模型，会增加判断请求；每批最多 10 个字段，成功判断按文本和目标语言缓存 30 分钟。判断超时、接口异常或返回格式错误时立即回退本地规则，不阻塞原有发布流程。预览显示每个字段的判断来源、结果和原因。更换判断方式会清理尚未发布条目的旧翻译缓存，已发布内容不重发。
- 保存前可点「预览」真实抓取该源并渲染消息效果，**不保存、不建基线、不发送**；预览同样会展示译文。

> 翻译使用 **OpenAI 兼容的 `/v1/chat/completions` 接口**，可对接 OpenAI、DeepSeek、通义千问或任意自建网关：只需填接口地址、API Key 与模型名。接口地址可填完整端点（如 `https://api.openai.com/v1/chat/completions`），也可填基础地址（如 `https://api.deepseek.com/v1`），会**自动补全 `/chat/completions` 路径**。**API Key 与接口地址均视为凭据，不要外泄**；本地规则模式不额外请求 AI 判断；**翻译失败会自动回退原文**，不影响抓取与发布。AI 判断采用 JSON 模式并在本地严格校验字段，接口不支持 JSON 模式时按判断失败回退。协议依据：[OpenAI Docs：JSON mode](https://developers.openai.com/api/docs/guides/structured-outputs#json-mode)（单一官方来源）。可在 `.env` 关闭或调整：
>
> ```env
> RSS_TRANSLATE_ENABLED=true
> RSS_TRANSLATE_TARGET=ZH
> RSS_TRANSLATE_API_URL=https://api.openai.com/v1/chat/completions
> RSS_TRANSLATE_API_KEY=sk-...
> RSS_TRANSLATE_MODEL=gpt-4o-mini
> RSS_TRANSLATE_TIMEOUT_SECONDS=30
> RSS_TRANSLATE_DETECTION_TIMEOUT_SECONDS=8
> RSS_TRANSLATE_MAX_CHARS=1200
> ```
>
> 容器内请求默认沿用环境变量 `HTTP_PROXY` / `HTTPS_PROXY`。

### 2. 让 Telegram 一侧能收到

1. 用 BotFather 创建的 Bot（默认复用 `TG_ADMIN_BOT_TOKEN`，也可单独配 `RSS_BOT_TOKEN`）添加为目标频道管理员，允许发消息。
2. 项目已登录的 Telegram 用户账号加入该频道（用于 TG → QQ 监听）。

### 3. 让 QQ 一侧能收到

在「订阅」卡片点「配置 QQ 转发规则」，会自动带上频道 ID、会话类型 `channel`、匹配模式“全部消息”、模板 `{text}`；只需在规则工坊选择 QQ 目标并保存。注意：

- 按**频道数字 ID** 匹配，不要限制“发送者必须是 Bot”（频道消息在现有代码里不标记为 Bot）。
- 若使用 `@username` 作为发布目标，需要先改成数字频道 ID 才能配置规则。

### 4. 运行行为

- 「立即检查」与「重试失败」只提交异步任务，页面提示“已排队”，之后刷新查看结果。
- 「立即试发」用于**端到端自检**：同步抓取当前源、取最新一条，走完整链路（翻译 → 渲染 → 发布到 TG 频道）并**立即返回结果**。它**绕过首次基线与去重**，关键词未命中时也会强制发送（页面会提示）；不写入条目历史，因此不会污染去重基线。发布失败（Bot 权限、频道无效、限流、网络）会在卡片上给出原因。注意：试发只保证 TG 频道收到，TG → QQ 转发仍取决于监听账号是否就绪、转发是否暂停。
- 抓取失败按指数退避；Telegram 发送失败自动重试，触达 `RSS_MAX_SEND_ATTEMPTS` 后标记失败，可一键重试。
- 全局转发暂停或 Telegram 监听未就绪时，RSS 仍会抓取和入队，但**不会发布**，面板会显式提示。
- 修改 Feed URL 会重建基线并跳过旧源未发送条目。「按关键词重判」只处理当前订阅源中因关键词被跳过的条目。修改 TG 目标只影响之后待发送的条目，已发布的条目会保留在历史中。
- 翻译在发送前完成并缓存到条目上：已缓存的译文不会重复请求；翻译失败会记录 warning 并按原文发布，不会因此重试或标记失败。
- 翻译请求**全局限流**：所有翻译调用（预览 / 发送 / 试发）共享 `RSS_TRANSLATE_MAX_CONCURRENCY`（默认 `1`，即串行），避免并发过高触发上游限流；遇 `429` / 超时 / `5xx` 会按 `RSS_TRANSLATE_MAX_ATTEMPTS` 与 `RSS_TRANSLATE_RETRY_BACKOFF_SECONDS` **指数退避重试**（并遵循上游 `Retry-After`），`4xx`（鉴权/参数/模型不存在）与响应格式错误不重试。

## Telegram 管理 Bot 命令

服务启动后，管理 Bot 会自动注入中文命令和命令说明。只有 `ADMIN_TELEGRAM_USER_IDS` 中的用户可以操作。

| 命令 | 说明 |
|---|---|
| `/start` | 显示帮助信息 |
| `/status` | 查看运行状态 |
| `/accounts` | 查看各 Telegram 账号连接状态 |
| `/dialogs [账号ID] [关键词]` | 查看或搜索指定账号的 Telegram 会话 |
| `/rules` | 查看转发规则 |
| `/qq_targets` | 查看已缓存的 QQ 目标 ID |
| `/add_rule <名称> [TG账号ID|*] <TG会话ID|*> <TG发送者ID|*> <QQ目标类型> <QQ目标ID> [关键词...]` | 新增规则；名称可含空格；重复规则会合并关键词 |
| `/del_rule <ID>` | 删除规则 |
| `/enable_rule <ID>` | 启用规则 |
| `/disable_rule <ID>` | 禁用规则 |
| `/logs [数量]` | 查看最近转发日志 |
| `/errors [数量]` | 查看最近错误日志 |
| `/pause` | 暂停全部转发 |
| `/resume` | 恢复全部转发 |

### 查看 Telegram 会话 ID

```text
/accounts
/dialogs
/dialogs main
/dialogs main 频道关键词
```

返回示例：

```text
channel | -1001234567890 | 某频道
group | -1009876543210 | 某群组
private | 123456789 | 某用户
```

### 查询 QQ 目标 ID

QQ 官方机器人使用的目标 ID 不是普通 QQ 群号或 QQ 号：

| QQ目标类型 | 需要的目标 ID |
|---|---|
| `group` | QQ 官方机器人事件中的 `group_openid` |
| `c2c` | QQ 官方机器人事件中的用户 `openid` |
| `channel` | QQ 频道 ID |
| `dms` | QQ 频道私信对应的 guild ID |

查询方式：

1. 确保服务已经启动，QQ 官方机器人 WebSocket 已连接。
2. 在目标 QQ 群、C2C、频道里给机器人发一条消息，或在群/频道中 @ 机器人。
3. 回到 Telegram 管理 Bot，执行：

```text
/qq_targets
```

返回示例：

```text
已缓存的 QQ 目标 ID：
格式：类型 | 目标ID | 最近消息ID | 说明
group | GROUP_OPENID_xxx | msg_xxx | QQ群
c2c | USER_OPENID_xxx | msg_xxx | QQ用户
channel | 123456789 | msg_xxx | 频道 123456789
```

复制 `目标ID` 一列，用在 `/add_rule` 的最后一个参数。

注意：缓存只保存在当前进程内。程序重启后需要目标 QQ 会话再次给机器人发消息，才能重新出现在 `/qq_targets` 中。

### 添加规则示例

转发某个频道全部消息到 QQ 群：

```text
/add_rule channel_news -1001234567890 * group QQ_GROUP_OPENID
```

指定只监听某个 Telegram 账号收到的消息：

```text
/add_rule channel_news main -1001234567890 * group QQ_GROUP_OPENID
```

转发某个频道中包含特定关键词的消息到 QQ 群：

```text
/add_rule channel_ai -1001234567890 * group QQ_GROUP_OPENID AI,Python,机器人
```

规则名称可以包含空格，程序会从后往前识别可选的 `TG账号ID`、`TG会话ID`、`TG发送者ID`、`QQ目标类型`、`QQ目标ID`：

```text
/add_rule LINUX DO Channel -1002035446470 * c2c 3BAABA13021BB09F7298EC3EBC7 gpt,注册机,公益
```

也可以用空格分隔多个关键词，并指定账号：

```text
/add_rule channel_ai main -1001234567890 * group QQ_GROUP_OPENID AI Python 机器人
```

关键词为可选项；不设置关键词时，匹配该规则的全部消息都会转发。设置一个或多个关键词后，只要消息正文包含任一关键词就会转发。

如果新增规则与已有规则的名称、TG 账号、TG 会话、TG 发送者、QQ 目标、模板等条件相同，仅关键词不同，程序不会创建重复规则，而是合并关键词并去重。若历史数据中已经存在多条这类重复规则，再次添加同条件规则时会保留第一条并删除多余重复项。

转发某个群里某个人的消息到 QQ 群：

```text
/add_rule one_user -1009876543210 123456789 group QQ_GROUP_OPENID
```

转发某个 Telegram Bot 的消息到 QQ 群：

```text
/add_rule one_bot * 777000111 group QQ_GROUP_OPENID
```

`QQ目标类型` 可选：

| 类型 | 含义 |
|---|---|
| `group` | QQ 群，目标 ID 为 `group_openid` |
| `c2c` | QQ 用户，目标 ID 为用户 `openid` |
| `channel` | QQ 频道，目标 ID 为频道 ID |
| `dms` | QQ 频道私信，目标 ID 为 guild ID |

## GitHub Actions 自动发布镜像

工作流文件：

```text
.github/workflows/docker-image.yml
.github/workflows/checks.yml
```

PR 会运行 Ruff 与 pytest。发布工作流支持以下入口：

- **从网页发布**：打开 GitHub **Actions → Publish version → Run workflow**，选 `main`，填版本号（如 `v0.9.2`）。`commit_sha` 可以留空，默认使用点击运行时锁定的 `main` 提交；也可以填 `main` 上可唯一解析的提交 SHA。测试通过后才创建新 tag，已有 tag 不会被覆盖，然后在同一次运行中构建镜像。
- **从终端发布**：推送 `v*` 标签。工作流测试标签指向的提交，检查通过才发布镜像。
- **提交明确版本请求**：经维护者批准后，单独向 `main` 提交一个新文件 `.github/release-requests/<version>.json`，写入匹配文件名的 `version` 和提交之前已在 `main` 上的完整 `commit_sha`。该提交不能修改其他文件。工作流检查并测试指定提交，无误后创建 tag 并在同一次运行中构建镜像。

普通的 `main` 推送不会发布。这些入口都将镜像推送到 GitHub Container Registry（同时更新版本标签和 `latest`），不会部署到 VPS。

```text
ghcr.io/<owner>/<repo>:<tag>
ghcr.io/<owner>/<repo>:latest
```

示例：

```bash
git tag v0.1.0
git push origin v0.1.0
```

GitHub Actions 使用仓库内置的 `GITHUB_TOKEN`，不需要长期 Token。写入权限仅给创建 tag（`contents: write`）和推送镜像（`packages: write`）的各自步骤所在任务。测试失败不会创建 tag；若 tag 已创建但镜像构建失败，在原运行选择重跑失败任务，不要重复创建标签。

## 常见故障排查

### `telegram.error.NetworkError: httpx.ConnectError`（管理 Bot 轮询 / RSS 发布失败）

现象：日志里管理 Bot 报 `Exception happened while polling for updates`，或者 RSS 订阅一直发布失败，但 Telegram 用户监听（Telethon）正常。

原因：Telethon 走 **MTProto**，管理 Bot 与 RSS 发布走 **Bot API（api.telegram.org，HTTPS）**，两者是不同的通道。大陆 VPS 上常见“MTProto 可用、api.telegram.org 被阻断或间歇失败”。

排查与处理：

```bash
# 1. 容器内直连 Bot API 是否可用（超时/报错即为不通）
docker compose exec tgqq-forwarder python -c "import httpx;print(httpx.get('https://api.telegram.org',timeout=10).status_code)"

# 2. 看是否只有某个地址族不通（IPv6 无路由是常见原因）
docker compose exec tgqq-forwarder python -c "import socket;print(socket.getaddrinfo('api.telegram.org',443,proto=socket.IPPROTO_TCP))"
```

- **偶发一次**：PTB 自带指数退避重试，通常自愈，观察是否持续刷屏即可。
- **持续失败**：给 Bot API 配代理，在 `.env` 设置 `TELEGRAM_BOT_PROXY`。容器要访问宿主机代理时，先在 `docker-compose.yml` 增加
  `extra_hosts: ["host.docker.internal:host-gateway"]`，再写 `TELEGRAM_BOT_PROXY=http://host.docker.internal:7890`。
- 该设置对管理 Bot 与 RSS 发布同时生效；`socks5://` 需要镜像内 `httpx[socks]`（本项目已声明该依赖）。

## 本地开发

本项目不要求 Conda。本地开发可使用 Python 3.12 虚拟环境：

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -e '.[dev]'
```

运行：

```bash
python -m app.telegram_user.login --account all
python -m app.main
```

测试：

```bash
pytest
```

## 数据目录

运行数据默认保存在 `data/`：

```text
data/app.db                    # SQLite 数据库
data/logs/                     # 日志
data/media/{account_id}/...    # Telegram 媒体下载缓存（按账号分目录）
data/sessions/user.session              # 单账号兼容 session（account=default）
data/sessions/main/account.session      # 多账号推荐布局
data/sessions/news/account.session
```

建议定期备份 `data/`，尤其是 `app.db` 和全部账号 session 目录（含 `.session` / `.session-journal`）。
