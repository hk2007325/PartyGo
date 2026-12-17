# PartyGo 数据库设计

[系统架构](architecture.md) · [测试与验收](testing.md) · [版本路线](../ROADMAP.md)

**当前仅有微信本机缓存。** 第一部分描述实际读写的数据，末节是后续云数据库设计草案。没有创建云环境、集合、索引或权限规则。

## 本机数据如何保存

[配置](../config/index.js) 定义缓存键 `partygo:v1`。[存储服务](../services/storage.js) 在一次读写中处理整份快照。缓存键的 v1、状态迁移标记 `partyStateVersion: 2`、分享格式 v1 和 Git 版本各自独立。

| 顶层字段 | 类型 | 用途 |
| --- | --- | --- |
| `users` | 数组 | 默认本机用户以及已创建的模拟成员 |
| `parties`、`plans`、`activities` | 数组 | 已提交的聚会、方案、逐站行程 |
| `polls`、`votes` | 数组 | 当前及历史轮次、各轮选票 |
| `drafts` | 可选对象 | 按草稿键保存表单和归属 |
| `activeUserId` | 可选字符串 | 仅开发版使用的模拟身份 |
| `partyStateVersion` | 数字 | 当前值 2，用于区分旧的投票结束语义 |

首次读取时，只有键不存在才在内存初始化并创建默认用户。成功写入后才持久化。重新打开时从同一设备恢复，Git 不包含这些记录。真实数据没有云备份，排查时切勿清理缓存。

## 模型和关联

[模型工厂](../services/models.js) 创建的六类记录都有 id、createdAt、updatedAt 和 status。时间戳单位为毫秒，金额单位为分。默认本机用户 ID 为 user_local，模拟身份使用 mock_2 等稳定编号，其他记录的本地 ID 由类型、时间和随机后缀组成。

| 模型 | 初始状态 | 主要字段与关联 |
| --- | --- | --- |
| User 用户 | active | nickname，作为聚会发起人和投票人 |
| Party 聚会 | planning | ownerId 关联发起人，shortlistIds 为待选方案，currentPollId 为当前投票轮次，selectedPlanId 为锁定方案 |
| Plan 方案 | candidate | partyId 关联聚会，feature、reason 解释推荐特点，activityCents、transportCents、totalCents、perPersonCents、remainingCents 记录费用 |
| Activity 行程 | scheduled | planId 关联方案，venueId 关联场地。每站包含起止时间、单价、全员费用、营业时间、前一段交通 transfer 和等待分钟数 waitMinutes |
| Poll 轮次 | open | 每轮有独立 ID。保存候选快照 choices、轮次 round、预计人数 expected、截止时间 deadlineAt、是否可改票 allowChange 和上一轮 runoffOf |
| Vote 选票 | active | partyId、pollId、userId、planId 关联聚会、轮次、用户与方案。按 pollId 和 userId 唯一计票 |

```text
User.id  ← Party.ownerId
Party.id ← Plan.partyId       该聚会的候选及归档方案
Plan.id  ← Activity.planId    按 order 从 1 排序
Party.id ← Poll.partyId       currentPollId 指向当前轮次
Poll.id  ← Vote.pollId        userId 指投票人，planId 指本轮候选
```

### 数据含义和约束

- **用户**默认为 `user_local`，模拟成员使用 `mock_2` 等稳定 ID。开发版的模拟身份记录异常时拒绝继续操作。体验版和正式版忽略调试身份，仍使用本机用户。模拟 ID 不能映射为真实微信身份。
- **聚会**用 `title`、`type`、`province/city/district`、`location`、`meetingPoint` 保存名称和地点。`people` 为 1–100 的整数。`budgetType` 是 `total` 或 `perPerson`，`budgetCents` 是全员总额，范围 100 至 10,000,000 分（1 至 10 万元）。`perPersonCents` 最后四舍五入到分，不能乘人数反推总额。
- **日期与偏好**保存在聚会记录中。`date` 为设备本地 YYYY-MM-DD，`startTime/endTime` 为同日 HH:mm，`durationMinutes` 以分钟计。提交时开始时间须在未来。`preferences` 影响排序，`venueIds` 非空时限制生成时的场地范围。另有 `environment`、`transport`、`requirements`。特殊要求为自由文本，尚未自动解析。
- **方案**使用两种键。`routeKey` 按顺序连接场地编号，`combinationKey` 按排序后的编号标识集合。换批时同路线可复用方案 ID，只保留仍存在的勾选。被选票引用的旧方案按需标为 `archived`，历史轮次通过 `choices` 保留原 ID、标题、路线摘要。锁定结果看聚会的 `selectedPlanId`，方案本身仍可为 `candidate`。
- **站点**的 `venueId` 指向[演示场地库](../mock/activities.js)，与每条行程记录的 `id` 不同。保留标题、地址、标签、营业时间和单价快照。人均项目的 `costCents` 等于 `unitCents × people`，包场项目只计一次。首站 `transfer` 为空，其余站保存入程方式、米数、分钟、起止时刻和全员费用。展示的 `outgoing` 来自下一站，不能重复计费。
- **费用与时长**分别汇总。餐饮、娱乐、其他和交通合计为 `totalCents`，加 `remainingCents` 应等于总预算。活动、交通和等候合计为 `totalMinutes`，末站后的 `freeMinutes` 单列。生成和展示共用 [plan-summary.js](../services/plan-summary.js)。
- 为避免**写入冲突**，修改聚会、换批和换站时核对 `generation`，更新后递增。过期请求返回 `STALE`。本机 ID 由时间与随机后缀生成，仅用于关联，不作为授权凭证。

### 草稿与历史副本

[草稿服务](../services/drafts.js) 使用 `{ ownerId, form, updatedAt }`，允许未填写完的字符串。草稿没有独立的 Party 记录，列表展示 ID 为 `draft:` 加草稿键。

| 键 | 含义 |
| --- | --- |
| `new`、`new_<userId>` | 默认用户及其他本机用户各自的新建表单 |
| 聚会 ID | 编辑已有聚会。原记录锁定后只能另存新聚会 |
| `copy_<时间>_<随机后缀>` | 历史副本，清空日期，不带旧票、行程或定案状态 |

读取时兼容旧的裸表单，缺少 `venueIds` 时默认空数组。保存要核对当前身份和可编辑状态。删除检查归属和 `updatedAt`，提交成功只删除对应草稿。

## 聚会状态转换

| 当前状态 | 允许进入的状态 |
| --- | --- |
| 草稿 draft | 提交后进入方案已生成。可删除草稿 |
| 方案已生成 planning | 修改或换批后仍在本阶段。可进入投票中、已确定、已取消或已结束 |
| 投票中 voting | 到截止时间或提前结束后待确认。也可进入已取消或已结束 |
| 待确认 pending | 可确认、重新投票、修改或换批回到方案阶段，也可取消或到时结束 |
| 已确定 confirmed | 只能进入已结束或已取消，最终行程保持锁定 |
| 已结束 ended、已取消 cancelled | 无后续转换 |

草稿保存在 drafts 中，提交才建立正式聚会。生成服务可能返回零套，创建页会提前拦截单站筛选无解的表单。投票只在聚会为 voting、本轮开放、未过投票截止和聚会结束时间时允许。投票结束不会自动选出方案。

以设备本地日期和结束时间为准，聚会到时直接结束。前台会自动刷新，后台或关机期间没有常驻任务，恢复或再次读写缓存时重新计算。旧版仅有自由文本时间的聚会不能推断结束时刻。缺少状态版本号且符合旧投票结束条件的 ended 会一次性转为待确认，超过聚会结束时间的记录仍为已结束。

缓存键缺失时才初始化。单条聚会字段或轮次关联异常时，列表保留原数据并提示跳过。可识别归属的损坏草稿可由本人确认删除。缓存整体结构损坏、读取失败或写入失败都会提示错误，不用空列表覆盖原内容。

状态依据为 [party-state.js](../services/party-state.js) 与 [poll-state.js](../services/poll-state.js)。`confirmed` 可以取消或到时结束，仍保留最终行程。取消和结束均不可逆。

## 轮次、选票与权限

- 发起人选至少两个不同的有效候选，设置未来截止时间和布尔型改票开关。轮次从 `open` 进入 `closed`，手动确认后为 `locked`。关票原因包括 `deadline`、`early`、`cancelled`、`partyEnded`。没有投票时也可由发起人直接确定。
- [计票服务](../services/polls.js) 只统计聚会、轮次、候选匹配的有效票。同轮同人按最近更新时间取一条，时间相同取数组中靠后的记录。重复提交相同选项不加票，允许改票时更新原记录。遗留重复行在该用户成功提交时归档。
- 参与进度为有效人数除以 `expected`，预计人数不限投票名额，可能超过 100%。选项占比为选项票数除以实际有效人数，保留一位小数。零票没有领先者。最高票并列可以只对并列者加投，`runoffOf` 指向上轮，新轮从零票开始。
- 只有发起人可提前结束、确认或取消。确认时若有当前轮次，须从该轮候选中选取。旧轮次写入被拒绝。历史选票不能计入当前轮次。开发版允许模拟成员查看本机曾发起投票的聚会，这项调试例外不能沿用到线上。

## 读取、迁移与异常

1. `read()` 和 `update(change)` 对外返回 Promise，内部同步读写。`change` 必须同步完成。读取会校验集合、ID 与轮次，执行旧格式迁移和过期结算，必要时写回。读取并非始终无副作用。
2. 没有 `polls` 且没有当前轮次引用的旧记录，可按 `ballotIds` 或有效票恢复首轮。只有 `legacy` 轮次允许 `deadlineAt` 为 null。旧版无结构化时间的聚会不推断结束时间。
3. 整体结构或轮次异常返回 `INVALID_CACHE`，读写失败分别为 `READ_FAILED`、`WRITE_FAILED`。部分聚会异常会被列表跳过并提示，缺站或费用无法核对时拒绝展示失真的方案。保留原数据、检查空间后重试，不能承诺自动恢复已丢失记录。
4. [只读快照](../services/share-preview.js) 最长 512 个字符，包含日期、人数、类型标记、方案字母、场地编号、开始分钟、交通代码和总价核对值。收件方复算，不写入缓存。核对值不证明发送者身份，链接不能授予投票权。

## 后续云数据库草案 · 未实施

先按业务读写方式设计，集合名与索引需在相应版本复核。开发与生产分开，禁止自动将本机缓存上传。当前版本无需创建任何资源。

| 阶段 | 建议数据 | 主要查询与约束 |
| --- | --- | --- |
| V0.2.0 | 服务端确认的账户身份 | 同一账号在同一环境稳定识别。前端只接收必要的业务身份信息 |
| V0.3.0 | 用户、聚会、聚会成员 | 按发起人和更新时间查列表，按用户查参与记录，聚会与成员组合唯一 |
| V0.3.0 | 方案与站点快照 | 按聚会、批次和状态取候选。每套至多三站，可评估内嵌站点以减少读取 |
| V0.3.0 | 轮次、选票 | 按聚会和轮次序号查历史，按轮次查有效票。为每个轮次与用户组合确定唯一的投票记录键 |
| V0.4.0 | 受控邀请 | 按不可预测的邀请凭证查范围、有效期和撤销状态。独立校验成员关系，避免公开私人字段 |

### 一致性目标

写票时由服务端复核身份、成员关系、聚会状态、轮次、截止、改票开关和候选。让写票、关票、定案校验同一轮次版本，冲突后重新读取并校验。重复请求不能增加票数。先从有效票汇总，避免维护第二套可漂移的计数。事务方案参考 [CloudBase 事务操作说明](https://docs.cloudbase.net/database/transaction)（2026-12-17 查阅），实施时再核实所用环境和 SDK 的能力。

### 迁移与回退建议

默认将旧记录留在本机。若用户明确选择导入，先展示范围并排除模拟身份与历史票，按来源 ID 去重，校验条数、归属、费用与关联。失败保留本机原件，隔离未完成的导入，重试不得重复创建。回退到本地模式时不将云端未确认的投票显示为成功。
