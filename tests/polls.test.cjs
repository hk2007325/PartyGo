// node --test tests/polls.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const { emptyForm } = require('../utils/party-form')
const party = require('../services/party')
const { readRecords, filterRecords, homeRecords } = require('../services/records')
const { copyParty, removeDraft } = require('../services/drafts')
const { startPoll, castVote, endPoll, confirmPlan, cancelParty } = require('../services/polls')
const { session, switchUser } = require('../services/identity')
const { LOCAL_USER_ID, STORAGE_KEY } = require('../config/index')
const remote = require('../services/poll-remote')

const form = {
  ...emptyForm(), title: '周末聚餐', type: '朋友聚会', people: '6', budget: '600',
  date: '2099-01-01', startTime: '18:00', endTime: '21:30', preferences: ['美食', '桌游']
}

async function setup(t, selected = 2) {
  let now = new Date(2030, 2, 1, 10).getTime()
  const realNow = Date.now
  Date.now = () => now
  const state = { env: 'develop', db: null, blocked: false }
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: state.env } }),
    getStorageInfoSync: () => ({ keys: state.db ? [STORAGE_KEY] : [] }),
    getStorageSync: () => structuredClone(state.db),
    setStorageSync(key, data) {
      assert.equal(key, STORAGE_KEY)
      if (state.blocked) throw Error('disk full')
      state.db = structuredClone(data)
    }
  }
  t.after(() => { delete global.wx; Date.now = realNow })
  const id = await party.saveParty(form)
  const view = () => party.getOverview(id)
  const ids = (await view()).plans.map(p => p.id)
  assert.equal(ids.length, 3)
  for (const key of ids.slice(0, selected)) await party.toggleSelection(id, key)
  const rules = { deadlineAt: now + 60000, allowChange: true }
  const start = fields => startPoll(id, { ...rules, ...fields })
  return { id, ids, view, state, start, rules, move: ms => { now += ms } }
}

test('发起前检查范围、时间和改票规则，投票中禁止换批和重复发起', async t => {
  const { id, ids, view, start } = await setup(t, 1)
  await assert.rejects(start(), { code: 'BALLOT_SIZE' })
  await party.toggleSelection(id, ids[2])
  for (const deadlineAt of [null, Date.now(), Date.now() - 1, NaN]) {
    await assert.rejects(start({ deadlineAt }), { code: 'DEADLINE' })
  }
  await assert.rejects(start({ allowChange: 'false' }), { code: 'RULE' })
  const poll = await start()
  await assert.rejects(start(), { code: 'POLL_OPEN' })
  await assert.rejects(party.toggleSelection(id, ids[1]), { code: 'POLL_OPEN' })
  await assert.rejects(party.regenerate(id), { code: 'POLL_OPEN' })
  await assert.rejects(castVote(id, poll, ids[1]), { code: 'INVALID_VOTE' })
  await assert.rejects(confirmPlan(id, ids[0], poll), { code: 'POLL_OPEN' })
  const data = await view()
  assert.deepEqual(data.ballotPlans.map(p => p.id), [ids[0], ids[2]])
  assert.equal(data.voteCount, 0)
})

test('三位用户重复提交及改票，进度和占比分母不同，重读记录不重复累加', async t => {
  const { id, ids: [a, b], view, state, start } = await setup(t)
  const poll = await start()
  await Promise.all([castVote(id, poll, a), castVote(id, poll, a)])
  const original = state.db.votes[0].id
  await castVote(id, poll, b)
  assert.equal(state.db.votes[0].id, original)
  assert.equal(state.db.votes.length, 1)
  await switchUser('mock_2')
  assert.equal((await view()).poll.myPlanId, '')
  await castVote(id, poll, b)
  await switchUser('mock_3')
  await castVote(id, poll, a)
  const data = await view()
  assert.equal(data.poll.progress, 50)
  assert.equal(data.voteCount, 3)
  assert.equal(data.poll.myPlanId, a)
  assert.deepEqual(data.ballotPlans.map(p => [p.count, p.percent]), [[1, 33.3], [2, 66.7]])
  await switchUser(LOCAL_USER_ID)
  assert.equal((await view()).poll.myPlanId, b)
  assert.equal(state.db.votes.length, 3)
})

test('禁止改票时只能查看本人选择，其他用户仍能投票', async t => {
  const { id, ids: [a, b], view, start } = await setup(t)
  const poll = await start({ allowChange: false })
  await castVote(id, poll, a)
  await assert.rejects(castVote(id, poll, b), { code: 'NO_CHANGE' })
  assert.equal((await view()).poll.canVote, false)
  await switchUser('mock_2')
  await castVote(id, poll, b)
  assert.equal((await view()).voteCount, 2)
})

test('只有发起人可以控制投票、调整方案和定案，切换身份不会转移权限', async t => {
  const { id, ids: [a], start, view } = await setup(t)
  await switchUser('mock_2')
  await assert.rejects(start(), { code: 'OWNER' })
  await assert.rejects(party.toggleSelection(id, a), { code: 'OWNER' })
  await assert.rejects(party.saveParty(form, id), { code: 'OWNER' })
  await switchUser(LOCAL_USER_ID)
  const poll = await start()
  await switchUser('mock_2')
  assert.equal((await view()).viewer.isOwner, false)
  await assert.rejects(endPoll(id, poll), { code: 'OWNER' })
  await switchUser(LOCAL_USER_ID)
  await endPoll(id, poll)
  await switchUser('mock_2')
  await assert.rejects(confirmPlan(id, a, poll), { code: 'OWNER' })
  await assert.rejects(start(), { code: 'OWNER' })
})

test('截止前 1 毫秒可投，截止瞬间停止，关闭状态写回本机缓存', async t => {
  const { id, ids: [a, b], view, start, state, move, rules } = await setup(t)
  const poll = await start()
  move(59999)
  await castVote(id, poll, a)
  move(1)
  await assert.rejects(castVote(id, poll, b), { code: 'CLOSED' })
  assert.equal(state.db.polls[0].closedAt, rules.deadlineAt)
  assert.equal(state.db.polls[0].closeReason, 'deadline')
  move(-1000)
  await assert.rejects(castVote(id, poll, b), { code: 'CLOSED' })
  assert.equal((await view()).poll.myPlanId, a)
  assert.equal((await view()).finalPlan, null)
})

test('无人参与不算平票，不自动定案，结束后不可投票，可重新创建独立轮次', async t => {
  const { id, ids: [a], view, start } = await setup(t)
  const first = await start()
  await endPoll(id, first)
  await assert.rejects(castVote(id, first, a), { code: 'CLOSED' })
  await assert.rejects(start({ runoffOf: first }), { code: 'NO_TIE' })
  const empty = await view()
  assert.equal(empty.finalPlan, null)
  assert.equal(empty.poll.tied, false)
  assert.deepEqual(empty.poll.leaders, [])
  assert.ok(empty.ballotPlans.every(p => p.percent === 0))
  const second = await start()
  assert.notEqual(second, first)
  assert.equal((await view()).poll.round, 2)
})

test('平票加投仅保留并列第一的方案，旧轮次不可提交，之前的票仍可查', async t => {
  const { id, ids: [a, b, c], start, view, state } = await setup(t, 3)
  const first = await start()
  await castVote(id, first, a)
  await switchUser('mock_2')
  await castVote(id, first, b)
  await switchUser(LOCAL_USER_ID)
  await endPoll(id, first)
  const firstView = await view()
  assert.equal(firstView.poll.tied, true)
  assert.deepEqual(firstView.poll.leaders, [a, b])
  const second = await start({ runoffOf: first, allowChange: false })
  const next = await view()
  assert.equal(next.poll.total, 0)
  assert.equal(next.poll.myPlanId, '')
  assert.deepEqual(next.ballotPlans.map(p => p.id), [a, b])
  assert.deepEqual(next.history[0].choices.map(p => p.count), [1, 1, 0])
  await assert.rejects(castVote(id, second, c), { code: 'INVALID_VOTE' })
  await assert.rejects(castVote(id, first, b), { code: 'STALE_POLL' })
  await assert.rejects(endPoll(id, first), { code: 'STALE_POLL' })
  await castVote(id, second, b)
  assert.equal(state.db.votes.length, 3)
  await endPoll(id, second)
  await assert.rejects(confirmPlan(id, b, first), { code: 'STALE_POLL' })
  await assert.rejects(confirmPlan(id, c, second), { code: 'INVALID_PLAN' })
  await confirmPlan(id, b, second)
  assert.equal((await view()).finalPlan.id, b)
})

test('发起人可手动解决平票，确认后所有修改入口均锁定', async t => {
  const { id, ids: [a, b], view, start, state } = await setup(t)
  const poll = await start()
  await castVote(id, poll, a)
  await switchUser('mock_2')
  await castVote(id, poll, b)
  await switchUser(LOCAL_USER_ID)
  await endPoll(id, poll)
  await confirmPlan(id, a, poll)
  const locked = structuredClone(state.db)
  for (const fn of [() => confirmPlan(id, b, poll), () => castVote(id, poll, b),
    () => endPoll(id, poll), () => party.toggleSelection(id, a), () => party.regenerate(id),
    () => party.saveParty(form, id), () => start()]) {
    await assert.rejects(fn(), { code: 'LOCKED' })
  }
  assert.deepEqual(state.db, locked)
  assert.equal((await view()).poll.locked, true)
  assert.equal((await view()).finalPlan.id, a)
})

test('投票写入失败不产生虚假票数，重试后正常保存', async t => {
  const { id, ids: [a], view, start, state } = await setup(t)
  const poll = await start()
  state.blocked = true
  await assert.rejects(castVote(id, poll, a), { code: 'WRITE_FAILED' })
  assert.equal((await view()).voteCount, 0)
  state.blocked = false
  await castVote(id, poll, a)
  assert.equal((await view()).voteCount, 1)
})

test('仅开发环境允许切换，切换后草稿独立，体验版与正式版忽略调试身份', async t => {
  const { state } = await setup(t)
  await party.saveDraft('', form)
  await switchUser('mock_2')
  assert.equal((await party.loadForm()).restored, false)
  await party.saveDraft('', { ...form, title: '另一份草稿' })
  const other = await party.saveParty(form)
  assert.equal((await party.getOverview(other)).party.ownerId, 'mock_2')
  for (const env of ['trial', 'release', undefined]) {
    state.env = env
    assert.equal((await session()).development, false)
    assert.equal((await session()).userId, LOCAL_USER_ID)
    assert.deepEqual((await session()).users, [])
    await assert.rejects(switchUser('mock_3'), { code: 'DEV_ONLY' })
    assert.equal((await party.loadForm()).form.title, form.title)
  }
  delete global.wx.getAccountInfoSync
  assert.equal((await session()).development, false)
})

test('旧版候选范围和票归入第一轮，不篡改投票时间或伪造截止日期', async t => {
  const { id, ids: [a, b], view, state } = await setup(t)
  delete state.db.polls
  state.db.parties[0].ballotIds = [a, b]
  state.db.votes.push({ id: 'old', userId: LOCAL_USER_ID, partyId: id, planId: a,
    status: 'active', createdAt: 10, updatedAt: 10 })
  const data = await view()
  assert.equal(data.voteCount, 1)
  assert.equal(data.poll.deadlineAt, null)
  assert.equal(data.poll.myPlanId, a)
  assert.equal(state.db.votes[0].updatedAt, 10)
  assert.equal(state.db.polls.length, 1)
  await endPoll(id, data.poll.id)
  assert.equal((await view()).poll.open, false)
})

test('云端接口明确返回尚未接入', async () => {
  await assert.rejects(remote.createShare('p', 'r'), { code: 'SHARE_OFFLINE' })
  await assert.rejects(remote.syncPoll('p', 'r'), { code: 'SYNC_OFFLINE' })
})

test('模拟页面流程：设置规则、查看详情、切换身份、平票加投和锁定', async t => {
  const { id, ids: [a, b] } = await setup(t, 0)
  const pages = {}
  let target
  const nextTick = () => new Promise(resolve => setImmediate(resolve))
  const tap = key => ({ currentTarget: { dataset: { id: key } } })
  const pick = value => ({ detail: { value } })
  global.wx.navigateTo = global.wx.redirectTo = options => { target = options.url }
  global.wx.showModal = options => {
    assert.notEqual(options.showCancel, false, options.content)
    options.success({ confirm: true })
  }
  t.after(() => {
    for (const p of Object.values(pages)) p.onUnload()
    delete global.Page
  })
  for (const name of ['plans', 'detail', 'vote', 'result']) {
    global.Page = definition => {
      pages[name] = { ...definition, setData(data) { Object.assign(this.data, data) } }
    }
    require('../pages/' + name + '/' + name)
    pages[name].onLoad({ partyId: id, planId: a, from: name === 'detail' ? 'poll' : '' })
  }
  const { plans, detail, vote, result } = pages
  await plans.onShow()
  await plans.togglePlan(tap(a))
  await plans.togglePlan(tap(b))
  plans.setRule({ currentTarget: { dataset: { field: 'allowChange' } }, detail: { value: false } })
  await plans.launch()
  assert.ok(target.includes('/pages/vote/vote'))
  plans.onHide()
  await vote.onShow()
  assert.equal(vote.data.poll.allowChange, false)
  assert.equal(vote.data.ballotPlans.length, 2)
  await detail.onShow()
  assert.equal(detail.data.plan.id, a)
  assert.equal(detail.data.plan.canConfirm, false)
  detail.onHide()
  await vote.choose(tap(a))
  assert.ok(target.includes('/pages/result/result'))
  vote.onHide()
  await result.onShow()
  assert.equal(result.data.poll.canVote, false)
  await result.changeUser(pick('1'))
  assert.equal(result.data.viewer.isOwner, false)
  assert.equal(result.data.poll.myChoice, '')
  result.onHide()
  await vote.onShow()
  await vote.choose(tap(b))
  vote.onHide()
  await result.onShow()
  await result.changeUser(pick('0'))
  result.closeVoting()
  await nextTick()
  assert.ok(result.data.runoff && result.data.canEdit)
  await result.launch()
  assert.equal(result.data.poll.round, 2)
  assert.equal(result.data.voteCount, 0)
  result.onHide()
  await vote.onShow()
  await vote.choose(tap(a))
  vote.onHide()
  await result.onShow()
  result.closeVoting()
  await nextTick()
  result.decide(tap(a))
  await nextTick()
  result.onHide()
  await plans.onShow()
  assert.equal(plans.data.finalPlan.id, a)
  assert.equal(plans.data.canEdit, false)
  assert.equal(plans.data.history.length, 1)
})

test('按身份和状态查历史，首页按本人实际参与展示，取消后保留票数', async t => {
  const { id, ids: [a], start, view } = await setup(t)
  const list = async (category, status) => filterRecords((await readRecords()).items, category, status)
  assert.equal((await list('created', 'planning')).length, 1)
  const poll = await start()
  await switchUser('mock_2')
  assert.equal((await list('created', 'all')).length, 0)
  assert.equal((await list('joined', 'voting')).length, 0)
  assert.equal((await list('all', 'voting'))[0].id, id)
  assert.equal((await homeRecords()).voting.length, 1)
  await castVote(id, poll, a)
  assert.equal((await homeRecords()).recent[0].id, id)
  assert.equal((await list('joined', 'voting'))[0].canCancel, false)
  await assert.rejects(cancelParty(id), { code: 'OWNER' })
  await switchUser(LOCAL_USER_ID)
  await cancelParty(id)
  assert.equal((await homeRecords()).voting.length, 0)
  assert.equal((await view()).poll.canVote, false)
  assert.equal((await view()).voteCount, 1)
  await switchUser('mock_2')
  assert.equal((await list('joined', 'cancelled')).length, 1)
  await assert.rejects(castVote(id, poll, a), { code: 'CANCELLED' })
})

test('旧版投票结束迁移为待确认，确认后跨过聚会结束时间仍能打开最终行程', async t => {
  const { id, ids: [a], state, start, move, view } = await setup(t)
  const poll = await start()
  await endPoll(id, poll)
  assert.equal((await view()).party.status, 'pending')
  delete state.db.partyStateVersion
  state.db.parties[0].status = 'ended'
  assert.equal((await view()).party.status, 'pending')
  await confirmPlan(id, a, poll)
  const original = (await view()).finalPlan.activities
  assert.ok(original.length)
  move(new Date(2099, 0, 1, 21, 30).getTime() - Date.now())
  const item = (await readRecords()).items[0]
  assert.equal(item.status, 'ended')
  assert.ok(item.url.endsWith('&planId=' + a))
  assert.deepEqual((await view()).finalPlan.activities, original)
  await assert.rejects(cancelParty(id), { code: 'ENDED' })
  await assert.rejects(party.regenerate(id), { code: 'ENDED' })
})

test('重启时聚会已结束，即使原投票截止更晚，也不允许投票、加投或确认', async t => {
  const { id, ids: [a], start, move, view, state } = await setup(t)
  const end = new Date(2099, 0, 1, 21, 30).getTime()
  const poll = await start({ deadlineAt: end + 60000 })
  assert.equal((await view()).party.refreshAt, end)
  move(end - Date.now())
  await assert.rejects(castVote(id, poll, a), { code: 'ENDED' })
  assert.equal(state.db.polls[0].status, 'closed')
  assert.equal((await view()).party.status, 'ended')
  assert.equal((await view()).poll.canVote, false)
  await assert.rejects(confirmPlan(id, a, poll), { code: 'ENDED' })
  await assert.rejects(start({ deadlineAt: end + 60000 }), { code: 'ENDED' })
})

test('历史副本独立保存，跨用户不可删除，提交只消耗对应草稿', async t => {
  const { id, state } = await setup(t)
  await party.saveDraft('', { ...form, title: '保留的新建草稿' })
  await party.saveDraft(id, { ...form, title: '保留的编辑草稿' })
  const key = await copyParty(id)
  const draft = await party.loadForm('', key)
  assert.deepEqual(draft.form, { ...form, budget: '600.00', date: '' })
  assert.equal(draft.editId, '')
  const drafts = filterRecords((await readRecords()).items, 'created', 'draft')
  assert.equal(drafts.length, 3)
  const time = drafts.find(d => d.draftKey === key).updatedAt
  await switchUser('mock_2')
  assert.equal((await readRecords()).items.length, 0)
  await assert.rejects(removeDraft(key, time), { code: 'DRAFT_CHANGED' })
  await switchUser(LOCAL_USER_ID)
  const next = await party.saveParty({ ...draft.form, date: '2099-01-02' }, '', draft.userId, key)
  assert.notEqual(id, next)
  assert.equal(state.db.drafts[key], undefined)
  assert.equal((await party.loadForm()).form.title, '保留的新建草稿')
  assert.equal((await party.loadForm(id)).form.title, '保留的编辑草稿')
  await cancelParty(id)
  const restored = await party.loadForm('', id)
  assert.equal(restored.editId, '')
  await removeDraft(id, state.db.drafts[id].updatedAt)
  assert.equal((await party.getOverview(id)).party.status, 'cancelled')
})

test('有损数据与空列表分开提示，读取失败时不覆盖原缓存', async t => {
  const { state, id } = await setup(t)
  state.db.drafts = { new: { title: '损坏' } }
  state.db.parties.push({ id: 'broken', status: 'unknown' })
  const records = await readRecords()
  assert.ok(records.warning)
  assert.ok(records.items.find(item => item.draftKey === 'new').invalid)
  assert.ok(records.items.some(item => item.id === id))
  const before = structuredClone(state.db)
  const read = wx.getStorageSync
  wx.getStorageSync = () => { throw Error('unavailable') }
  await assert.rejects(homeRecords(), { code: 'READ_FAILED' })
  await assert.rejects(party.saveDraft('', form), { code: 'READ_FAILED' })
  assert.deepEqual(state.db, before)
  wx.getStorageSync = read
  assert.ok((await readRecords()).items.some(item => item.id === id))
  state.db.parties = null
  await assert.rejects(readRecords(), { code: 'INVALID_CACHE' })
})
