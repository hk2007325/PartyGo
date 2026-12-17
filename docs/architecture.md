# PartyGo 系统架构

[运行方法](../README.md) · [数据与状态](database.md) · [验收记录](testing.md) · [版本路线](../ROADMAP.md)

本文描述 2026-12-17 工作区。基线标签 `v0.1.0` 只有七页，下面包含未发布的第八页和交互改动。末节是设计方向，当前没有云端运行路径。

## 从一次点击看各层职责

```text
页面 pages + 组件 components + custom-tab-bar
  │  用户操作、页面状态和反馈
  ├─ utils  表单校验、页面刷新、投票操作与错误提示
  ↓
业务服务 services
  ├─ party → generate-plans → itineraries → transport
  │          └─ plan-summary 统一复核费用和行程
  ├─ drafts / records / identity / polls → party-state、poll-state
  ├─ storage → 微信本机缓存 partygo:v1
  └─ share-preview → 演示场地库、交通估算、费用复算 → 只读分享页
```

1. 在[创建页](../pages/create/create.js)**填写聚会信息**时，`next` 按步骤验证，`submit` 先用 `matchActivities` 检查场地。页面遇到冲突或无可用场地会保留表单并提示。直接调用服务时，自动推荐也可能返回零套和原因。
2. **生成并保存**时，[`saveParty`](../services/party.js) 校验字段和身份，计算候选，再次检查用户、草稿归属和原聚会的 `generation`。通过同一次本地更新关联聚会、方案、站点并删除对应草稿。仅保存成功后跳转。
3. **重读数据**时，推荐、详情、投票和结果复用 `partyPage`，通过 `getOverview` 取同一份聚会、权限、对比和轮次结果。页面重新可见时按 ID 重读，`revision` 防止较早的读取覆盖新结果。
4. **投票**时，`startPoll` 固定候选快照，`castVote` 从当前会话识别用户，`endPoll` 结束本轮，`confirmPlan` 锁定最终结果。页面显示按钮前检查权限，服务写入前再次检查。见[状态转换与计票约束](database.md)。
5. **分享**时，`prepareShare` 生成可公开的行程摘要。收件页只用链接和本地演示库还原内容，不需要发起人的缓存，也不写入投票。给群里发送消息和本机计票是独立操作。

## 路由与参数

注册顺序以 [app.json](../app.json) 为准。每页路径均为 `pages/页面名/页面名`。

| 页面 | 入口及参数 | 检查重点 |
| --- | --- | --- |
| home、create、mine | 自定义底栏，`wx.switchTab` | `openCreate` 暂存一次性 `type`、`id` 或 `draftId`，消费后清空 |
| plans | `partyId` | 修改、换批、对比、勾选、分享和本机投票设置 |
| detail | `partyId`、`planId`，可带 `from=poll` | 只展示属于当前聚会的方案 |
| vote | `partyId`，可带 `invite` | `invite` 是本机轮次 ID，仅供发起人首次打开本轮分享面板，不授予访问权 |
| result | `partyId` | 展示本轮与历史统计，按权限结束、加投或确认 |
| share | `s` 为公开行程快照 | 无效链接提示重新分享，返回首页可独立使用 |

## 当前项目结构

| 路径 | 用途 |
| --- | --- |
| [app.js](../app.js) | 用 App 注册小程序，目前没有全局业务逻辑或云初始化 |
| [app.json](../app.json) | 注册八个页面、三个自定义底部入口和全局导航栏，配置渲染器、组件框架和按需加载 |
| [components/share-sheet.wxml](../components/share-sheet.wxml) 和 [utils/party-page.js](../utils/party-page.js) | 选好候选、确定行程和发起投票后直接弹出群分享面板，复用预览及微信转发内容 |
| [pages/share/](../pages/share/) | 只读分享预览、原生微信转发和复制群回复 |
| [services/activity-options.js](../services/activity-options.js) | 分开提供大类和具体项目，计算单价及均摊，检查项目与聚会条件的冲突 |
| [components/activity-picker.wxml](../components/activity-picker.wxml) 和 [utils/activity-picker.js](../utils/activity-picker.js) | 创建页和时间轴共用的换项目菜单、分页及选择处理 |
| [services/share-preview.js](../services/share-preview.js) | 确定分享范围、生成和校验只读链接、还原行程 |
| [tests/activities-share.test.cjs](../tests/activities-share.test.cjs) | 活动选择、草稿兼容、投票入口及无缓存分享预览测试 |
| [app.wxss](../app.wxss) | 定义全局样式 |
| [pages/](../pages/) | home 首页、create 创建聚会、mine 我的、plans 方案推荐、detail 方案详情、vote 投票、result 投票结果、share 群分享预览 |
| [components/](../components/) | 自定义顶部导航栏、聚会卡片信息、投票设置、分享和错误提示模板 |
| [styles/theme.wxss](../styles/theme.wxss) 和 [app.wxss](../app.wxss) | 字体、颜色、间距等主题变量和全局通用样式 |
| [assets/icons/](../assets/icons/) | 本地橙色标志、地图主视觉、场景及导航 PNG 图标 |
| [custom-tab-bar/](../custom-tab-bar/) | 首页、中央加号、我的，按实际路由同步选中状态 |
| [utils/format.wxs](../utils/format.wxs) | 模板里的金额去尾零和路线分隔符显示 |
| [services/party.js](../services/party.js) | 管理聚会与候选方案，提交时只清除对应的草稿，组合各页展示数据 |
| [services/party-state.js](../services/party-state.js) | 定义七种状态、允许的转换、可编辑条件、结束时间和操作权限 |
| [services/records.js](../services/records.js) | 归集本人草稿、聚会和历史投票，提供筛选、首页列表和跳转地址 |
| [services/drafts.js](../services/drafts.js) | 隔离用户草稿、兼容旧表单、复制为独立草稿、校验删除权限 |
| [utils/refresh.js](../utils/refresh.js) | 进入前台时重读，页面可见时在最近的截止时刻刷新，切到后台时清理计时器 |
| [services/polls.js](../services/polls.js) | 发起、投票、改票、计票、提前结束、加投、最终确认、取消聚会和权限检查 |
| [services/poll-state.js](../services/poll-state.js) | 将旧投票迁移为独立轮次，处理投票到期、聚会结束和旧状态迁移，保存候选摘要 |
| [services/identity.js](../services/identity.js) | 读取本机身份，限制开发版切换入口和模拟身份写入 |
| [services/poll-remote.js](../services/poll-remote.js) | 预留 createShare 和 syncPoll，未接入时分别返回 SHARE_OFFLINE 和 SYNC_OFFLINE 错误 |
| [utils/poll-controls.js](../utils/poll-controls.js) | 处理截止时间输入、改票规则、切换用户和提前结束的页面操作 |
| [components/](../components/) 下的投票模板 | user-switch.wxml 显示模拟身份，poll-settings.wxml 配置规则，poll-summary.wxml 展示进度与本人状态 |
| [tests/polls.test.cjs](../tests/polls.test.cjs) | 轮次、权限、统计、缓存迁移、截止边界、聚会分类、草稿隔离和模拟页面流程测试 |
| [tests/review.test.cjs](../tests/review.test.cjs) | 十人投票、表单边界、费用一致性、异常路由、缓存损坏与重试测试 |
| [tests/pages.test.cjs](../tests/pages.test.cjs) | 页面路径、模板事件、按钮绑定及底部入口参数检查 |
| [QA-REPORT.md](../QA-REPORT.md) | v0.1.0 历史 A–E 场景实测、修复、手工验收项和云开发改造范围 |
| [services/plan-summary.js](../services/plan-summary.js) | 统一汇总活动与转场费用、用时、偏好命中项，并将下一段交通放到出发站下方 |
| [components/plan-actions.wxml](../components/plan-actions.wxml) | 推荐页和详情页共用的勾选、直接确定和已确定标记 |
| [utils/party-form.js](../utils/party-form.js) | 表单初值、日期与时间校验、人均和总预算换算、时长计算 |
| [utils/open-create.js](../utils/open-create.js) | 跨底部标签传递一次性的场景或待编辑聚会 ID |
| [config/party-options.js](../config/party-options.js) | 首页和创建页共用的聚会类型、偏好、环境和交通选项 |
| [services/models.js](../services/models.js) | 构造六类记录并统一分配 ID、状态和时间戳 |
| [services/storage.js](../services/storage.js) | 集中管理缓存读取、更新和异常处理 |
| [utils/](../utils/) | errors.js 处理错误，party-page.js 复用二级页加载和刷新逻辑 |
| [mock/activities.js](../mock/activities.js) | 深圳市南山区 38 条虚构场地数据，包含费用、容量、营业时段、经纬度和偏好标签 |
| [services/transport.js](../services/transport.js) | 按模拟坐标、出行方式和人数估算场地间距离、时间和费用 |
| [services/itineraries.js](../services/itineraries.js) | 过滤场地，枚举可行活动顺序和转场方式 |
| [services/generate-plans.js](../services/generate-plans.js) | 提供统一推荐接口，对可行行程评分、去重并生成推荐理由和调整建议 |
| [tests/generate-plans.test.cjs](../tests/generate-plans.test.cjs) | 用 Node.js 独立验证推荐规则和模拟缓存流程 |
| [config/index.js](../config/index.js) | 定义缓存键、本机用户 ID、人数和总预算上限 |
| [project.config.json](../project.config.json) | 保存项目类型、AppID 和编译设置 |
| `project.private.config.json` | 仅保留在本机，保存开发工具设置，包括基础库版本与 Skyline 开关 |
| [sitemap.json](../sitemap.json) | 配置页面收录规则 |
| [AGENTS.md](../AGENTS.md) | 记录开发约束、代码组织方式和协作要求 |

以创建页为例，create.js 处理输入和提交，create.wxml 描述页面结构，create.wxss 控制表单样式，create.json 声明页面配置。

## 渲染和页面交互

项目采用微信原生小程序。app.json 指定 Skyline 负责界面渲染，glass-easel 负责组件运行，启用自定义导航和组件按需加载。本次审查电脑的本机配置基础库版本为 3.18.2，已开启 Skyline。以上来自静态配置检查，尚未通过模拟器或真机验证。

### 主题与字体

- 改 [styles/theme.wxss](../styles/theme.wxss) 中的 `--brand`、`--deep`、`--tint`、`--canvas` 调整主题。主按钮白字使用 `--action`，当前为 #C94400，白字对比度约 4.87:1。通用布局、选中状态和安全区在 [app.wxss](../app.wxss)。
- 全局中文字体由 [styles/theme.wxss](../styles/theme.wxss) 的 `--font-cn: sans-serif;` 控制，使用设备默认无衬线字形。页面、输入框与导航栏共用，不下载字体，具体字形随系统而异。
- 首页左上角使用用户提供的 [PartyGo 原始标志](../assets/icons/partygo.png)，品牌字横向排列，始终保留右侧胶囊空间。主题换色时需另核对 PNG、app.json 的导航颜色、投票开关和原生确认弹窗。
- 「我的」状态选择器将 UTF-8 中文标签与 [down.png](../assets/icons/down.png) 分开绘制，避免特殊箭头在缺字设备上显示方框。金额只在界面去除小数尾零，费用核算仍用整数分。
- 页面在滚动区外预留底栏高度和安全区。创建页根据键盘事件调整占位，定位到正在编辑的字段。草稿内容沿用原缓存格式，步骤只在当前页面存活期间保留，重新打开草稿从基础信息开始。

### 页面与数据流

首页、创建聚会和「我的」使用自定义 tabBar。三个入口仍由 app.json 注册，切换调用 wx.switchTab。创建成功后进入方案推荐。聚会记录按状态进入方案、投票、结果或最终行程，也可以从「聚会记录」回看完整信息。方案推荐可打开详情、投票或结果页。二级页面按 partyId 读取聚会，详情页还需要 planId。投票和结果之间使用 redirect 跳转，反复改票不会持续增加页面栈深度。

页面通过业务服务获取聚会数据。服务通过 read() 读取本机快照，通过 update(change) 在一次同步读写中保存关联记录。两个接口对外均返回 Promise，更新回调必须同步执行。数据保存在微信缓存 partygo:v1 中，仅在键不存在时初始化。服务错误包含 code 和 message，页面展示可读提示。

## 「我的」与首页

- 「我发起的」包含本人的草稿和已提交聚会。「我参与的」按当前身份投过的票归类，包含以往轮次。同一人发起并投票时两类都能找到，在「全部聚会」中只列一次。
- 「全部聚会」合并本机可见的记录。开发版还展示本机发起过投票的聚会，方便其他模拟用户首次投票。其他用户的草稿始终不可见。
- 三个分类均可按状态筛选。首页列出进行中的投票，另按本人最近一次投票或改票的时间展示最近参与的三场。正在投票且已参与的聚会会同时出现。
- 卡片的「更多操作」按权限显示聚会记录、复制新建、取消聚会或删除草稿。「复制新建」只能复制本人发起或参与的聚会。保留名称、人数、预算、地点、时段和偏好等表单信息，清空日期，单独保存副本。重新选择日期并提交后生成新的聚会 ID 和行程，原投票和行程不变。
- 「删除草稿」经二次确认后只移除本人选中的草稿。「取消聚会」仅发起人可操作，确认后关闭正在进行的投票，保留历史和已确定的方案。已结束或已取消的记录只供查看和复制。

## 创建和编辑规则

- 地区默认广东省深圳市南山区。province、city、district 分别保存省市区，location 为城市和行政区拼接的展示文本，meetingPoint 是选填的集合地点。
- 参与人数为 1 至 100 的整数。budgetType 取 total 或 perPerson，切换类型时保留输入数字并重新计算。金额最多两位小数，全员总预算限 1 至 100000 元。budgetCents 保存总额，perPersonCents 保存四舍五入到分的人均值，以总额为准。
- date 保存本地日期，startTime 和 endTime 保存同一天的 24 小时时间，durationMinutes 为两者相差的分钟数。提交时开始时间必须在未来。
- preferences 为多选数组，「不限」与具体选项互斥。environment 和 transport 单选，requirements 可填写最多 300 字。
- 停止输入 300 毫秒或离开页面时自动保存。本机缓存 partygo:v1 中的 drafts.new 保存默认用户的新建草稿，其他用户按身份单独保存，已有聚会的编辑草稿按聚会 ID 保存，历史副本使用独立的 copy_ 前缀键。原聚会不可再编辑时，继续编辑遗留草稿会另存为新聚会。首页场景仅覆盖新建草稿的类型。保存成功只清除对应草稿。
- 从方案推荐页点击「修改聚会条件」可更新原记录并重新匹配。旧版聚会的自由文本会带入特殊需求，修改时请核对地区并补齐类型、日期和时间。

## 本地方案推荐

聚会服务调用 `generatePlans(party, { previousKeys })`，输入为校验后的 Party，第二个参数可省略。调用方使用 `await`，当前枚举和评分仍在调用线程同步完成。接口返回 `{ plans, notice }`，每个方案内含按顺序排列的 activities。推荐器不访问微信缓存。聚会服务统一处理 ID、记录关联、持久化和展示金额，未来可替换推荐器与交通估算服务。

1. 按城市和行政区、人数、室内外要求、营业时段和预算过滤。单价按人均乘人数或整场计费，金额按整数分累加，不缩短活动时长。
2. 每套枚举一至三站，每个类别最多一次。按顺序计入交通、等候和游玩时间，任何一步超预算、超过关门时间或聚会结束时间都停止扩展。未用完的时段显示为自由时间。
3. 出行方式不限时比较步行、公交地铁、打车和自驾，排除更慢且不省钱的方式。距离用模拟坐标平面距离乘 1.25。公交地铁按每人 3 元估算，打车和自驾按每 4 人一车估算。无地图定位，集合地至首站及返程不计入预算和时长。
4. 评分鼓励命中偏好和场景，减少等候、换场时间和路线折返。聚会与 11:30–13:30 或 17:30–19:30 重合至少 30 分钟时，优先让用餐也覆盖至少 30 分钟饭点。经济型重视低开销，娱乐型重视多种互动，休闲型重视轻松项目和较少转场。评分是启发式选择，不保证全局最优。
5. 自动推荐按类别组合去重，手选按场地集合去重。重新生成时降低上批组合的优先级，有替代组合时至少更换一套。无更多组合时保留原结果并提示。挑选阶段没有匹配场地时可以返回修改条件。
6. 投票期间不可编辑或换批。投票结束后且尚未定案时，修改条件或成功换批会将结束的投票转入历史，保留旧轮次候选快照和选票。新方案中场地和顺序相同的行程沿用 ID，但票数不会跨轮累加。

## 对比、投票和确定方案

- 在创建页的已选项目下方或生成后的时间轴点「换项目」，每次最多显示三项，点「换一组」循环查看更多。先列同类项目，其他满足条件的类型也可选。草稿按单项筛选，确认生成时再计算整条路线。
- 时间轴更换只对发起人在方案已生成、尚未投票时开放。其余站点及顺序保持不变，重新核对人数、时长、营业时间、活动环境、预算和转场。没有可行替代时显示原因提示。选项展示全程总额及结束时间，确认后同步更新本机行程、方案对比及后续分享预览。已经分享的只读快照不会变化。
- 详情换项目只修改对应方案，保留勾选状态、其余候选和原创建条件。可显式选用原手选范围以外的场地，之后点「重新生成方案」仍按原条件匹配。需要长期保留到后续推荐时，请在创建页调整已选项目。
- 推荐页默认比较全部候选。勾选至少两套后只对比所选方案。偏好按命中的不同标签数量与所选偏好总数展示，选择「不限」时不计算匹配比例。
- 推荐页和详情页共用勾选状态，每次操作写入当前聚会的本机缓存。页面重新显示时按 ID 读取，不触发生成。修改条件或主动换批时，只保留仍存在的方案 ID。
- 发起人从推荐页勾选至少两套方案，设置未来的截止时间和是否允许改票。默认截止时间约为一小时后，默认允许修改。发起后固定候选范围，每轮有独立 ID。
- 投票期间，参与者可以查看候选详情、投票和查看统计。允许改票时更新同一条记录。重复点同一项不加票。只有发起人可以提前结束或确认最终方案。
- 到达截止时刻即不可再投。页面可见时定时刷新，回到前台和读写本地缓存时也会结算。截止判断依赖设备时钟。
- 投票进度为实际投票人数除以预计参与人数。预计人数用于对比，不限制模拟用户数。各方案百分比为该方案票数除以本轮实际投票人数，四舍五入到一位小数。无人参与时各项为 0%，不产生领先方案。
- 最高票并列时，发起人可在结果页手动确认，或只对并列第一的方案发起加投。新一轮重新配置时间及改票规则，从零票开始，历史记录仍可查看。也可在推荐页重新勾选并发起普通新轮次。
- 不发起投票时可直接确定一套。已有投票需先结束，再由发起人在该轮候选内手动确认。系统不自动定案。确认后最终结果锁定，禁止改票、重新投票、编辑、换批和更改最终方案。
- 时间轴按顺序展示等候、活动和前往下一站的交通。总时长为活动、交通、等候之和，末站结束后的自由时间不计入。游玩时长为各活动时长之和，含餐饮。
- 生成方案与页面读取共用 calculateTotals。按站点全员费用归类，餐饮单列，其余已知活动归入娱乐，未分类费用归入其他。每段交通只计一次。整数分合计后再计算人均值，四舍五入到分，剩余预算以全员总额为准。

### 身份与本地存储

开发版（envVersion 为 develop）在「我的」、推荐、投票和结果页底部的「开发调试」内提供身份选择器。默认提供本机用户和五名模拟成员，人数较多时可扩展至 100 个身份。首次切换时创建对应用户。开发版可看到本机其他发起人已发起过投票的聚会。体验版、正式版及环境信息不可用时隐藏调试入口，同时拒绝调用切换接口。

本地缓存键仍为 partygo:v1。users、parties、plans、activities、polls 和 votes 分别存储各类记录，activeUserId 记录模拟身份。没有 `polls` 的旧缓存按原候选和有效票迁移为第一轮。未设置截止时间的旧轮次显示「旧版未设置」，发起人可手动结束。清除缓存会删除这些数据。

## V0.1.1 兼容性调整

创建页从同一份快照获得当前用户与草稿，按编辑版本合并重复保存。页面隐藏时使旧读取失效并清理计时器。场景入口等待消费期间忽略连点。列表和详情复用 `tally` 的去重和百分比规则。分享页拒绝重复站点。详见[实测结果](acceptance-v0.1.1.md)。

## 当前限制及后续替换位置

| 观察 | 影响 | 对应版本与建议 |
| --- | --- | --- |
| 导航栏按接口是否可用读取系统信息，异常时取备用值 | 缺失接口的模拟异常已修复，真机安全区待验 | V0.1.1 核对设备支持与回退路径，见[复现步骤](testing.md) |
| 推荐最多三站，仍会枚举顺序、路线和等候方式 | 长时段、宽预算时可行组合多，可能影响响应 | V0.1.1 已按站点顺序缓存单次搜索中的固定属性，仍需真机复测 |
| `storage` 同步读写整个快照，`records` 只为开放轮次归集选票，仍需遍历历史记录 | 数据增长可能拖慢页面和草稿保存 | V0.1.1 测量数据量与耗时，V0.3.0 再设计按需查询 |
| `party` 与 `drafts` 借用 `polls` 的聚会查询，`plan-summary` 用场地库补旧标签 | 直接替换数据源会牵连权限和历史展示 | 在对应版本提取必要查询和兼容逻辑，保持页面接口稳定 |
| 分享页依赖旧版演示编号和费率 | 目录或估价变化可能导致旧链接无法复算 | V0.4.0 将只读格式与在线邀请分开，V0.5.0 核验旧链接兼容性 |

### 分阶段设计，尚未实施

- **V0.2.0** 在 `app.js`、`config`、`services/identity.js` 区分离线模拟与云端身份。开发、生产分别配置，未明确环境不发起云端请求。云端身份由服务端取自可信上下文。规划依据为 [CloudBase 小程序调用云函数说明](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)（2026-12-17 查阅，实施前复核）。
- **V0.3.0** 让云端按具体业务操作校验成员、截止、轮次和锁定状态，按需读取聚会与选票。不能把本机整份快照上传后覆盖其他成员的修改。离线原型仍保留独立存储。
- **V0.4.0** 再接入 `poll-remote.js` 和可见页面的刷新逻辑。云请求失败要显示未同步，重试后重新取权威结果。当前两个接口只返回离线错误。
- **V0.5.0–V0.6.0** 在服务边界转换场地、交通和推荐结果。外部服务密钥只留在服务端。保留原有规则复核与离线演示，真实数据与演示明确标注。供应商和费用待对应版本核实。
