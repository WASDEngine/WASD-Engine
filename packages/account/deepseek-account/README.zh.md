---
description: "通过系统浏览器登录，并将账号凭证保存在现有本地凭证存储中。本地取消会阻止迟到的回调和兑换响应使用户登录。"
kind: "package-reference"
---

# @deepseek-ai/dsh-deepseek-account

[English](README.md) | 中文

每个到达 Platform 的操作都接收调用方的 `AccountClientMetadata`：客户端版本、当前界面语言和以秒为单位的 UTC 偏移。服务据此与组合出的平台推导五个 Platform 客户端请求头，因此每个请求报告的是发起它的界面，而不是 Host 上一次见到的调用方。新的登录申请会为该申请的初始化、兑换和取消捕获这份元数据，中途加入的调用方不会替换它；退登则为在请求之后继续进行的撤销重试捕获这份元数据。

getPlatformSession 仅在已存授权的 issuer 与 platformOrigin 一致时导出该授权。这个仅限 Host 的操作支持原生 Platform 内嵌，不扩大 `resolveRequestCredential` 限定的推理来源。其 userId 复制最近一次成功 getProfile 得到的稳定账号 ID；尚无一次成功读取或资料不含 ID 时为 null。快照不自行发起资料请求，因此资料请求缓慢或失败都不会延迟它；ID 未知时 userId 为 null，使用方将其视为临时存储模式。读取授权期间凭证变化时丢弃快照。

`desktopPlatform` 默认为 `null`，此时携带 `x-client-platform: web`；Desktop profile 提供 `darwin`、`win32` 或 `linux`，分别对应 `desktop-mac`、`desktop-win` 或 `desktop-linux`。五个请求头均由 provider 拥有，部署配置无法覆盖；`x-client-bundle-id` 有意保持为空，`x-client-locale` 将调用方语言归约为 `zh_CN` 或 `en_US`。PlatformSession 只携带部署请求头，内嵌客户端为自行打开的 Platform 文档和 API 请求组装同样的五个请求头，且仅在配置来源发送。

资料和余额接口返回 HTTP 401 或顶层响应码 `40003`（鉴权失效）时清除被拒绝的本地凭据，并发送实时 `deepseek-account/session-expired` 通知。并发响应共用一次清除操作；已失效凭据代次的响应不能清除替换后的凭据。其他 HTTP 错误保留凭据。`resolveRequestCredential(url)` 把一个允许目标的凭据以请求头、`reject()` 和 `revoked` 信号的形式释放；`reject()` 在 HTTP 401 后、且存储的授权仍匹配该 token 时清除它并隔离存储失败；清除在 `reject()` 被调用时挂载的账号服务上执行，因此请求与目的地应答之间发生的重载仍会清除授权。[`ctx.deepseekAuth`](../deepseek-auth/README.zh.md) 代账号模型路由和 DeepSeek Web 提供方调用它，后两者在 `revoked` 中止时结束携带该 token 的请求。

对于使用 DSH 账号 token 的请求，`resolveRequestCredential()` 返回可直接发送的 `headers`（含 `x-dsh-auth-token`、`x-client-platform` 和 `x-client-version`），以及仅含 `x-dsh-auth-token` 的 `credentialHeaders`。平台值由 `desktopPlatform` 决定。账号 token 请求不依赖 UI，因此使用 Host 上安装的 `@deepseek-ai/dsh-deepseek-account` 包版本；Platform HTTP 请求则使用 UI 提供的 `client.version`。使用 API 密钥的请求不使用此凭据。

## 概述

通过系统浏览器登录，并将账号凭证保存在现有本地凭证存储中。本地取消会阻止迟到的回调和兑换响应使用户登录。

当 fetch 在返回 Response 前拒绝（包括单次请求超时）时，Platform 请求报告 `no-response`。HTTP 错误和响应体失败不使用此代码；授权尝试到期仍使用 `expired`。

设备身份读取会校验已有登录设备记录，仅提供设备 ID、当前账户 ID 和与登录共用的操作系统版本字符串。

## 目录

- [使用此包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用此包

服务通过 `account` Remote 命名空间暴露可供客户端使用的操作。应用加载其生成的 `./remote` 贡献，无需单独的 controller。登录、资料、余额、通知、退出影响检查和凭据过期操作均通过 `ctx.remote.account` 调用。Remote `watch` 不接受仅供 Host 使用的身份订阅选项。`resolveRequestCredential`、`getPlatformSession` 和 `getDeviceIdentity` 仍仅供 Host 使用。

`DeepSeekAccount` 是具体服务，拥有登录、凭证和 Remote 操作。`/types` 提供不加载服务实现的类型出口。`watch` 返回完整状态与 `snapshot` 或 `credentials-changed` 类型；仅 Host 的 `watch(signal, true)` 还接收资料身份变化，Remote 订阅不启用该选项。

`/client-metadata` 为 Host 使用方提供纯函数形式的 Platform 请求头和 Cookie 辅助函数。配置 schema 为 `DeepSeekAccount.Config`；插件入口不导出辅助函数。

`hasRunningAccountTasks()` 通过模型路由在 `ctx.effect()` 内用 `registerRunningTaskReport()` 注册的报告作答；没有报告时视为没有运行中的工作。`llm-deepseek-account` 路由注册一份报告，并负责在退登后取消其运行中的 Agent。

账号资料投影将 `id_profile.picture` 映射为 `avatarUrl`，没有配置头像时返回 null。

本地退出登录期间拒绝解析 token。本地授权成功删除后，先发布 `deepseek-account/signed-out`，接着中止为该次登录释放的请求凭据的 `revoked` 信号，再返回已退出的状态快照；token 被拒绝时的退登同样如此。远程撤销独立执行。

getProfile / getBalance 将保存的授权 token 通过 x-dsh-auth-token 请求头，向 platformOrigin 上的 GET /auth-api/v0/users/current 和 GET /api/v0/users/get_user_summary 发起请求。授权签发来源必须与该来源一致。Host 只投影账号 UID、资料名称、头像 URL、由 Platform 脱敏的手机号或邮箱（原样保留），以及 normal_wallets / bonus_wallets 的币种和余额字符串，丢弃响应 token 与其他字段。余额和赠金金额字符串只要符合 Platform Web 客户端交给 big.js 的数字文法即可通过，该文法和 big.js 一致，允许省略整数或小数部分以及十进制指数，因此 0E-16、5.0000000000000000 这类值仍然有效；原始字符串会保留，NaN、Infinity 和非法文本仍被拒绝。赠送钱包不计入充值余额。凭证变化和销毁会使进行中的查询失效。

getNotifications 读取 `GET /api/v0/users/notifications/list`；getNotificationContent 读取 `GET /api/v0/users/notifications/content?id=<id>`，支持已消费通知。列表还会校验必填的正数 `next_poll_after` 不超出浏览器计时范围，并投影为 `nextPollAfterSeconds`。二者都通过 x-client-locale 指定语言。列表外层要求有效的轮询间隔和通知数组。每条通知单独解码；字段格式错误或操作不受支持时，记录诊断并跳过该条，保留其他有效通知及服务端顺序。被跳过的通知不会展示或上报。单条内容响应格式错误时仍拒绝请求，让客户端保留当前内容。reportNotificationEvent 向 `POST /api/v0/users/notifications/events` 发送 notification_id 和 type displayed、cta_clicked 或 dismissed。有效的 acked 响应表示服务端消费决策，不会关闭本地卡片。每项操作都捕获当前授权和取消生命周期，不前置查询当前用户；凭据变化会取消旧生命周期并丢弃迟到的响应，token 始终只留在 Host。其他 HTTP、业务和响应校验失败均拒绝；HTTP 401 或响应码 40003 仅使当前授权失效，并返回未登录结果。

openChatHistoryExport 仅供 Host 使用：它不是 Remote 操作，浏览器无法调用。它返回 `request` 和 `read` 两个请求，分别把保存的授权 token 发往 harnessOrigin 上的 `GET /api/v0/chat_history/export` 和 `GET /api/v0/chat_history/download`，请求头与通知请求相同。两者都属于打开时保存的那份授权：未登录时返回 null；该授权被替换或移除之后也返回 null，并且不再发送请求，因此先请求导出、再跟进任务的使用方不会中途换到另一个账号。导出请求的结果为 `created`、`exists`（服务端因已有进行中或不久前完成的导出而拒绝）或 `no-chat-user`。任务读取的结果为 `none`、`expired`、`no-chat-user`、`queued`、`running`、`failed`，或带有签名下载链接和导出时间（Unix 毫秒）的 `finished`。这两个接口用非 0 业务码表达上述结果，因此这两个请求把业务码交给调用方，而不是按失败处理；未在文档中列出的业务码、格式不符的任务，以及既不是 HTTPS、也不是 allowLoopbackHttp 下回环 HTTP 的链接，按协议失败拒绝。HTTP 401 和 code 40003 与其他账号请求一样会删除授权。使用方是 [DeepSeek 会话导入](../deepseek-chat-import/README.zh.md)。

余额请求使用 balanceTimeoutMs（默认 30,000ms）；超时返回失败结果，不清除账号，也不制造零余额。在插件行配置 platformOrigin、allowLoopbackHttp、requestTimeoutMs、balanceTimeoutMs 和 attemptTimeoutMs。HTTP 仅用于显式启用的本机开发。服务先在现有 Host webServer 注册 /oauth/callback，再调用 auth_init；校验 state、使用 S256 PKCE 授权码兑换一次，并在跳转 auth_exchange.biz_data.authorized_url 前提交授权记录。浏览器地址默认要求匹配配置的平台来源，并始终要求固定的 /dsh/authorize 或 /dsh/authorized 路径。完成页地址将 `login_source` 设为发起登录的客户端类型（`web` 或 `desktop`），并保留平台返回的其他查询参数。设备标识是独立的随机 UUID 记录，由使用同一凭证存储的进程共享；device_model 报告操作系统和架构。

platformOrigin 默认为 `https://platform.deepseek.com`，用于登录、资料、余额、退出登录、外部导航和原生内嵌页面。harnessOrigin 用于通知 list、content 和 events 接口，以及聊天记录导出请求；未设置时，platformOrigin 为 DeepSeek 平台则取 `https://harness.deepseek.com`，否则取 platformOrigin 本身（WASDEngine 分支，`src/wasdengine-harness-origin.ts`）；在其他 platformOrigin 下配置 DeepSeek 的 harnessOrigin 会使初始化失败，因为这些请求携带平台的 token。二者均接受 HTTPS；启用 allowLoopbackHttp 后也接受回环 HTTP。模型和文件 token 目标使用 inferenceOrigin。

`requestHeaders` 为 Platform 和通知 API 请求添加仅 Host 使用的请求头。`accountRequestHeaders` 为资料、余额、通知和原生内嵌页面覆盖这些请求头；Cookie 按名称合并。请求头值属于敏感配置，不包含在账号 UI 状态中。Authorization、X-DSH-Auth-Token、Host、Content-Type 及连接和消息分帧请求头由服务保留。客户端身份请求头覆盖部署配置中的同名请求头。重定向会失败，不会转发请求头。开发环境 Cookie 应保存在私有配置或环境变量中；不会自动收集浏览器 Cookie。

私有 patch 也可通过 Cordis 表达式读取环境变量：

```yaml
- id: deepseek-account
  config:
    platformOrigin: !!js process.env.DSH_PLATFORM_ORIGIN
    allowLoopbackHttp: !!js process.env.DSH_PLATFORM_ALLOW_LOOPBACK_HTTP === '1'
    requestHeaders: !!js |
      process.env.DSH_PLATFORM_COOKIE ? { Cookie: process.env.DSH_PLATFORM_COOKIE } : {}
```

已鉴权客户端提供浏览器可访问的回调来源（含 SSH 本地转发端口）和 UI 类型。服务固定回调路径，并在初始化与兑换时使用同一个 redirect_uri。临时 `webserver/request` 监听器在通用路由准入前处理本 WebServer 的精确回调 authority 和路径，让合法跨站浏览器返回进入 state 与 PKCE 校验，而非 RPC 鉴权。完成、取消和卸载仅移除本次尝试的监听器。兑换失败发布 failed 状态，不自动重试：Web 关闭授权标签页，原标签页显示失败弹窗；回调页尝试自行关闭，并提供手动关闭提示。Desktop 收到 HTTP 204，并通过账号状态流聚焦现有登录界面。

Host 诊断仅在请求、响应校验或登录失败时，通过 `console.error` 写入标准错误及 Host 调试器 Console，前缀为 `[deepseek-account]`。成功请求、调用方主动取消和正常账号状态变化不输出日志；请求超时仍记录为失败。失败诊断包含接口路径、HTTP 状态、数值响应码、失败阶段、校验失败的字段路径、实际类型和校验码，以及浏览器 URL 拒绝规则，不包含请求头、请求和响应正文、授权 URL 或原始异常。

`rewriteBrowserOrigin` 默认为 `false`，要求浏览器地址同源。私有开发 patch 可设为 `true`，将授权页和完成页地址映射到 `platformOrigin`，保留固定路径和查询字符串。原地址必须使用 HTTPS 或已匹配配置来源；仍拒绝用户名密码、片段和非预期路径。发布的 profile 保持严格同源校验。

inferenceOrigin 未设置时，platformOrigin 为 DeepSeek 平台则取 `https://api.deepseek.com`，否则取 platformOrigin 本身（WASDEngine 分支，`src/wasdengine-harness-origin.ts`）。私有部署 patch 可将其替换为一个精确的 HTTP(S) 来源（含端口），让推理及文件请求通过 x-dsh-auth-token 认证。配置不得包含路径、URL 凭证、查询或片段。其他来源要求授权由配置的 platformOrigin 签发；仍拒绝 Mock token。无论 inferenceOrigin 指向何处，DeepSeek 的来源只接收 DeepSeek 平台签发的授权，因此本机授权不能认证官方生产 API，其他平台的授权也不会发往 DeepSeek（WASDEngine 分支）。部署地址保存在私有 patch 中，不随默认配置发布。

服务初始化时，若有效的已存授权 issuer 与 platformOrigin 不同，会在使用方读取账号状态前删除该本地授权，以未登录态继续启动，不发送远端退登请求；API Key 和设备标识保留。存储错误仍明确报错，账号 HTTP 或响应校验失败不会删除来源匹配的授权。

<a id="understand-the-implementation"></a>
## 理解实现

账号是否存在直接读取凭证存储，尝试状态直接投影私有状态。异步取消和提交由行为测试验证。

<a id="further-exploration"></a>
## 深入探索

[凭证子系统](../../../docs/subsystems/credentials.zh.md)定义存储接口；[架构](../../../docs/architecture.zh.md)说明应用组合。

attemptTimeoutMs 包含初始化、等待浏览器和兑换的耗时。初始化不会延长绝对截止时间；服务端 TTL 只能缩短剩余时间。在到期前已获准的凭证持久化不再取消。

账号更新共用一条有序流。凭据写入优先于待发送的进度快照；状态读取期间若凭据生命周期被替换，则丢弃该次读取。

在 WASD Engine 上，就绪的 AccountDetails.balance 还可以带有 allowance，即 WASD Engine 账号服务代替美元余额报告的 AccountAllowance：套餐每月 AI 用量的剩余整数百分比（向下取整）、精确的剩余比例、刷新时间（refreshesAt；Free 不包含每月 AI 用量，此时缺省，百分比和比例表示剩余额度占免费额度的比例；免费额度不会刷新，每台电脑只发放一次，由第一个在其上登录的账号获得；账号因另一个账号已领取这台电脑的免费额度而没有 AI 用量时，freeCreditRefused 为 true）、套餐设为到期而不再续订时的到期时间（planEndsAt，无论账号能否重新订阅）、以套餐每月用量为基准的剩余额度整数百分比（额度来自邀请、自动充值与一次性购买；creditsPercent，额度用完时缺省），以及自动充值开关（autoRecharge：是否开启、自行关闭的原因（例如扣款失败或退款之后）、再充值一次就会使本月的扣款超过其上限时的 capped，以及 price，即说明每次充值从银行卡扣款多少的 AccountRechargePrice：cents，以及月价与之相同的套餐 samePricePlan，没有这样的套餐时缺省；还有 choice，即说明何时扣款以及账号可以如何选择的 AccountRechargeChoice：belowCents，即剩余 AI 用量低于多少时扣款，0 表示用完后才扣款，及其最小值 belowMinCents 和最大值 belowMaxCents，以及每次充值扣款的最小值 chargeMinCents 和最大值 chargeMaxCents，belowCents 最多为扣款金额的一半；limitCents，即自动充值每月最多扣款多少，为 limitStepCents 的倍数，最少为一次充值，最多为 maxCharges 次充值，后者即每月最多扣款多少次；chargedCents，即本月已扣款多少，以及 noMoreCharges，本月扣款次数已达到该次数时为 true，与上限无关；chargesFromCents，即下次使用 AI 时就会扣款的最小 belowCents，不会扣款时缺省；chargesAgainAt，即上限何时重新容得下一次充值；在月内开始的套餐不会让上限重新计算，因此这一天可能不是用量刷新的日期；上限仍有余地时缺省；以及 imagesPerUsd 和 musicMinutesPerUsd，即一次充值每扣款一美元约可生成多少内容；没有价格或服务不允许选择时缺省）；账号无法开启自动充值时 autoRecharge 缺省，Free 即是如此，只有仍处于开启状态时才报告；此时若它已自行关闭，rechargeFailure 说明原因。开关旁的 buyCredits 是付费套餐账号可以一次性购买的更多 AI 用量，即 AccountCreditsOffer：从保存的卡中扣款多少（cents）、约可生成多少张图片或多少分钟音乐（images、musicMinutes）、账号要求在购买的同时开启自动充值时采用的条款 AccountRechargeTerms（eachTime，自动充值已开启时缺省），以及 AI 用量快用完时为 true 的 low。开关旁还有 nextPlan，即下一档更大套餐的 AccountNextPlan：plan、其月价 monthlyCents，以及其每月 AI 用量约可生成的图片张数和音乐分钟数（images、musicMinutes），最高套餐上缺省；在没有每月上限的无限制档位上，unlimited 为 true，全部用量都算作剩余，且不报告额度和开关。账号持有用量重置（每次重置可将其 AI 用量恢复到全部可用一次）时，allowance 带有 usageResets，即 AccountUsageResets：持有的次数（held）、下一次使用的重置（即最早到期的一次）的不透明 id（next）、现在使用一次是否会带来变化（usable；全部用量都还剩余时为 false）、下一次使用的重置的最后有效日期（expiresOn，格式为 `YYYY-MM-DD`；没有会到期的重置时缺省），以及发放这些重置的缘由（promotions，从最新的开始；没有因特定缘由发放的重置时缺省）：每个 AccountPromotion 都有 id、与文字相配的图画（icon：christmas、gift、party 或 heart）、标题（title）、标题下方的说明（message，没有时缺省）以及该重置的最后有效日期（expiresOn，不会到期时缺省）；标题和说明是服务自己的文字，为纯文本，在各种语言下都相同。就绪的余额还可以带有 referral，即由账号邀请链接（url）、通过它加入的账号数（joined）以及通过它注册、即将加入的账号数（onTheWay，服务不统计时缺省）组成的 AccountReferral。它还可以带有 gameServers，即账号拥有的专用游戏服务器（无论是否有游戏使用）组成的 AccountGameServers，账号没有服务器时缺省：账号的套餐（plan）、服务器总数（total）、其中没有游戏使用的数量（unused），以及服务器列表（servers，未使用的在前），其中每个 AccountGameServer 带有规格名称（size）、状态（state：unused，或服务器自身的状态，例如 running）、该条目代表的相同服务器数量（count）、由什么覆盖（covered：套餐包含 included、赠送 granted 或付费 paid，没有任何覆盖时缺省），有游戏使用时还带有服务器名称（name）和游戏标题（game）。对于账号请求在 `x-wasd-offers` 请求头中写明 `pro-offer` 的应用，从未订阅过套餐的免费账号的 allowance 还可以带有 proOffer，即服务向该账号提供的 AccountProOffer：按 kind 区分为带 firstMonthCents 的 first-month-price、带 percentOff 的 first-month-percent-off，或 full-price，每种都带有 url（账号服务中打开该优惠结账流程的套餐页面）、monthlyCents（优惠结束后 Pro 的月价）和 quiet（应用不应主动提起该优惠时为 true，例如账号回答只是随便看看之后）。请求头还写明 `checkout-question` 时，如果账号打开过填写银行卡的页面，却没有开始订阅就离开了，这个 allowance 还可以带有 checkoutQuestion，即服务只向该账号询问一次的 AccountCheckoutQuestion：这次访问的不透明 id（visit，回答时要指明）和该页面对应的套餐（plan）。账号取消套餐后，在重新拥有会续订的套餐之前，allowance 带有 cancelledPlan，即账号可以重新订阅的 AccountCancelledPlan：套餐（plan）、套餐是否已经到期（ended，它决定重新订阅时是否立即从账号保存的银行卡扣款）、每月价格（monthlyCents），以及到期时间（endsAt，服务不知道时缺省）。请求头还写明 `cancel-question` 时，allowance 还可以带有 cancelQuestion，即询问账号为什么取消套餐的 AccountCancelQuestion；网站没有询问过的每次取消，服务只询问一次：这次取消的不透明 id（cancellation，回答时要指明）和套餐（plan）。除优惠、下一档套餐、已取消的套餐、每次充值和一次性购买的价格，以及自动充值的扣款界限和上限外，三者都不包含美元金额，也不说明一次充值或购买增加多少 AI 用量。余额读取解析该服务随钱包发送的 allowance 对象（remaining_percent、remaining_share、可选的 refreshes_at、可选的 plan_ends_at、可选的 refreshes 标记（为 false 时不提供 refreshesAt：服务在 Free 上如此报告，同时附带 Free 变更前发布的应用所需的刷新时间）、可选的 free_credit_refused 标记、可选的 credits_allowance_percent，由 enabled、failure、可选的 capped 标记、可选的 charge_cents 和 same_price_plan 以及可选的 terms 对象（由 below_cents、below_min_cents、below_max_cents、charge_min_cents、charge_max_cents、limit_cents、limit_step_cents、max_charges、charged_cents 以及可选的 charges_from_cents、charges_again_at、no_more_charges、images_per_usd、music_minutes_per_usd 和 plan_cents 组成；same_price_plan 和 terms 仅与 charge_cents 同时出现时有效）组成的可选 auto_recharge 对象、可选的 recharge_failure、由 cents、images、music_minutes、可选的 each_time 对象（below_cents、charge_cents 和 limit_cents）以及可选的 low 标记组成的可选 buy_credits 对象、由 plan、monthly_cents、images 和 music_minutes 组成的可选 next_plan 对象，无限制档位的可选 unlimited 标记、可选的 plan（free、pro、max 或 ultra）与 used_up 标记、由 held、next、usable、可选的 expires_on 以及可选的 promotions 列表（每项包含 id、icon、title、message 和 expires_on）组成的可选 usage_resets 对象，可选的 pro_offer 对象（带有可选的 quiet 标记），仅当其链接是所配置源的 `/upgrade` 页面时才保留，由 visit 和 plan 组成的可选 checkout_question 对象，由 plan、ended、monthly_cents 和可选的 ends_at 组成的可选 resubscribe 对象，以及由 cancellation 和 plan 组成的可选 cancel_question 对象）、referral 对象（url、joined 与可选的 on_the_way），仅当链接是所配置源的首页并带有 ref 邀请码时才保留，以及 game_servers 对象（plan、total、unused 和 servers，每台服务器由 size_name、state、count 以及可选的 covered、name、game 组成），其中没有合法的服务器时缺省；某个对象不合法时只丢弃它本身，不影响钱包读取，除 refreshes_at 外不合法的可选成员和不合法的服务器也只丢弃自身。没有 expires_on 的重置不会到期，因此不合法的 expires_on 会使带有它的 usage_resets 或 promotion 整体被丢弃；使用重置的请求要指明 next，因此缺少它的 usage_resets 也整体被丢弃；本版本不认识的 icon 读取为 gift。setAutoRecharge（`account` Remote 命名空间同样导出）开启或关闭自动充值，采用账号选择的 AccountRechargeTerms（belowCents、chargeCents 和 limitCents），未提供时采用已保存的，并返回 AccountAutoRechargeChange：当前是否开启；开启需要银行卡时还带有 cardUrl，即账号服务用于保存银行卡的页面，由调用方在浏览器中打开；已退出登录或授权已变化时返回 null。saveRechargeTerms（该命名空间同样导出）在自动充值开启期间保存账号选择的 AccountRechargeTerms，绝不会开启自动充值：自动充值已关闭（例如已在网站上关闭）、因此什么也没有保存时，返回的 enabled 为 false；返回 null 的情形与 setAutoRecharge 相同。buyCredits（该命名空间同样导出）一次性购买 buyCredits 所述的 AI 用量，并从账号保存的卡中扣款，因此只有账号所有者的点击才能调用它。它发送 AccountCreditsPurchase：press，即调用方为这次点击生成的 id，再次发送同一次点击时（例如在回复丢失之后）沿用它，因此绝不会重复扣款；cents，即所点控件显示的价格，服务只会照此扣款，否则不扣款；以及 eachTime，即勾选自动充值复选框时控件显示的条款。它返回 AccountCreditsBought：bought 表示 AI 用量已到账；pending 表示付款仍在处理中；unknown 表示尚无法得知是否已扣款，如果已扣款，AI 用量会自行到账；changed 表示价格或账号已与控件所示不同，因此没有扣款；这四种都带有自动充值当前是否开启（autoRecharge）；page 表示无法从任何保存的卡中扣款，并带有 url，即账号服务收取这笔付款的页面，由调用方在浏览器中打开。返回 null 的情形与 setAutoRecharge 相同。resetUsage（该命名空间同样导出）使用给定 id 的那次用量重置，绝不使用其他重置，并返回 AccountUsageResetOutcome：used；全部用量都还剩余、因此账号保留这次重置时为 full；这次重置此前已使用过（例如由回答丢失的请求使用）时为 already，因此再次请求不会带来任何变化；账号不再持有这次重置（例如已过最后有效日期）时为 none；返回 null 的情形与 setAutoRecharge 相同。answerCheckoutQuestion（该命名空间同样导出）发送对 checkoutQuestion 的回答，并指明这次访问的 id：just_looking、too_expensive、ongoing_charges、card_problem、需要用户自己写明原因的 other，或者用户关闭问题时的 closed。它返回 AccountCheckoutFollowUp：outcome 为 kept，或在已没有可问的内容时为 gone；回答会引向某个页面时还带有 offer，即与 proOffer 相同形式的套餐条款及对应的套餐（plan），其链接同样必须是所配置源的 `/upgrade` 页面；回答 card_problem 后还可带有 decline，即账号的银行卡上次被拒绝的原因（funds、details、confirmation，或代表其他所有原因的 declined；原因未知时缺省），以及 ways，即该页面可能提供的其他支付方式的名称。同一个回答可以再次发送，例如在回复丢失之后；返回 null 的情形与 setAutoRecharge 相同。answerCancelQuestion（该命名空间同样导出）发送对 cancelQuestion 的回答，并指明这次取消的 id：one_month、too_expensive、not_using、runs_out、quality、missing 或 other，每个都可以附带用户自己的话，也可以不附带，或者用户关闭问题时的 closed。它返回 AccountCancelFollowUp：outcome 为 kept，或在服务没有该账号的这次取消时为 gone；与 answerCheckoutQuestion 一样，可以再次发送，返回 null 的情形也相同。resubscribe（该命名空间同样导出）重新订阅已取消的套餐。它按用户所点控件显示的内容发送套餐、套餐是否已经到期以及价格，服务只会照此执行，否则什么也不做，因此只有账号所有者的点击才能调用它。它返回 AccountResubscribed：renews 表示仍在有效期内的套餐继续续订，没有扣款；started 表示已到期的套餐重新开始，并从保存的银行卡扣取了一个月的费用；already 表示账号已有会续订的套餐；这三种都带有该套餐（plan）及其下次续订时间（renewsAt，服务不知道时缺省）；changed 表示请求会带来与控件所示不同的结果，因此什么也没有发生；page 表示无法从任何保存的银行卡扣款，并带有 url，即所配置源的 `/upgrade` 页面，账号可以在那里开始订阅。再次发送的请求（例如在回复丢失之后）绝不会重复扣款；返回 null 的情形与 setAutoRecharge 相同。

在 WASD Engine 上，就绪的 AccountDetails.balance 还可以带有 assetLibrary，即说明账号是否在素材库中共享其生成内容的 AccountAssetLibrary：contributes 在共享期间为 true，账号所有者选择不共享后为 false，尚未询问所有者时为 null；discountPercent 是共享的账号使用 AI 时减免的百分比，范围为 0 到 100。服务不询问任何账号时，未做选择的账号没有这一项。余额读取解析服务随钱包一起发送的 asset_library 对象（contributes 与 discount_percent），格式错误时只丢弃该对象，不影响钱包。getAssetLibraryOffer 同样由 `account` Remote 命名空间导出，它无需登录即可向账号服务询问共享可减免多少，使引导能在账号登录前提出询问；它返回带有该 discountPercent 的 AccountAssetLibraryOffer，服务不询问任何账号时返回 null，并且从不询问 DeepSeek 自己的平台。getAssetLibraryPictures 也在其中导出，它以同样方式询问账号所共享素材的小图片，并按显示顺序返回，账号没有共享任何素材时返回空列表：每张都是一个 AccountAssetLibraryPicture，其 still 是 WebP 文件的 `data:` URL，动画还带有 loop，即不断重复播放的 AVIF 文件的 `data:` URL。它的回复最多可占 4 MiB，而其他回复都以 64 KiB 为限，回复若包含这类图片以外的内容、超过 60 张，或某个文件超过 200,000 个字符，则请求失败。setAssetLibrary 也由该命名空间导出，它发送只能由账号所有者做出的选择，返回服务当前保存的 AccountAssetLibrary，或与 setAutoRecharge 一样返回 null；带有 unlessAnswered 时，账号之前做出的选择保持不变。选择只对之后生成的内容生效，因此关闭共享后，已共享的内容仍保持共享。

在 WASD Engine 上，插件行开启 reportComputer，使平台能够区分一台电脑与另一台电脑上的账号，从而每台电脑只发放一次某项权益（`src/wasdengine-computer.ts`）：auth_init、auth_exchange 和余额读取会指明电脑，请求体中为 device_id 和 machine_id，余额读取的请求头中为 `x-wasd-device-id` 和 `x-wasd-machine-id`。device_id 是本次安装的随机 UUID，由首个需要它的请求创建。machine_id 是操作系统为电脑分配的标识的 SHA-256 摘要，因此删除应用文件不会改变它，而该标识本身从不离开电脑：macOS 上为 IOPlatformUUID；Windows 上为系统安装的 MachineGuid 与硬件的 LastConfig；Linux 上为 /etc/machine-id。每个进程只向操作系统询问一次，使用系统自带的程序且不显示窗口；操作系统未提供的标识会被省略，不会使请求失败。reportComputer 默认关闭，此时只有 auth_exchange 携带 device_id。

<a id="model-experience"></a>
## 模型体验

无，因为账号凭证只影响 HTTP 认证，不进入模型提示、Session 日志或工具结果。

#### KV Cache effect

不改变模型请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 浏览器登录需要 Host webServer，仅支持通过带显式端口的 HTTP localhost、127.0.0.1 或 [::1] 本机访问及 SSH 本地转发，不支持非本机域名的反向代理。账号 token 没有过期或刷新流程；用户主动在 DSH 退出登录时，先删除本地授权，再在后台调用 POST /auth-api/v0/users/logout。远程失败不会恢复本地登录态。默认仅针对捕获的旧 token 最多额外重试五次，指数退避间隔为 1、2、4、8、16 秒；logoutMaxRetries（0–5）和 logoutRetryDelayMs 可配置该策略。每次请求使用 requestTimeoutMs。服务关闭时取消请求和等待，不持久化待撤销任务。本地凭证删除失败仍向调用者报错。签发 token 前的授权尝试仍有有效期。初始化后的取消或超时会在后台发送一次 POST /auth-api/v0/dsh/auth_cancel，携带 auth_init.biz_data 中的 authorize_id 和原始 code_verifier，不附带账号授权。本地取消不等待该请求，也不会因失败而恢复；requestTimeoutMs 限制请求时间，服务关闭时中止请求。TODO(product-error-ui)：产品需定义已给定 biz code 的本地化文案和交互表现。在此之前，业务失败沿用现有“操作失败，请重试”兜底；其他 code 和 HTTP 错误也使用该兜底。开发授权不能认证生产请求。

<a id="dev-note"></a>
### 开发备注

登录后首次读取资料使用 auth_exchange 返回并经筛选的 user。user 为 null 或格式无效时回退到 current；后续刷新及 Host 重启也查询 current。current 请求失败时保留 Host 内存中同一凭证最近一次成功的资料；凭证变更或服务销毁时清空。current 成功返回的稳定账号 ID 首次可用或变化时仅通知使用 `watch(signal, true)` 的 Host 订阅者，供标识使用方重新读取 getPlatformSession；重复相同 ID 的刷新不通知。exchange 负责登记提交的设备信息。

accountRequestHeaders 覆盖 requestHeaders，供 current、余额以及内嵌 Platform 页面/API 请求使用。Cookie 按名称合并，路由覆盖保留其他部署 Cookie。授权初始化、兑换、取消和退登保持使用 requestHeaders。两组请求头仅供 Host 和 Electron 主进程使用；快照的 userId 同样仅限 Host，渲染层 bootstrap 仅接收 origin 和 token。

账号服务的 `embeddedPageDist` 配置为内嵌用量和充值页面 URL 添加 `dist` 查询参数。默认值为空；私有前端分支选择值应写在本地 profile patch 中。此配置不改变 API 地址或凭证传递方式。

Platform 钱包余额接受带可选科学计数法的十进制字符串（包括 `0E-16`），提供方保留原始字符串供调用方使用。
