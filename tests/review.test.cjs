const test = require('node:test')
const assert = require('node:assert/strict')
const { validateForm, emptyForm } = require('../utils/party-form')
const party = require('../services/party')
const { startPoll, endPoll, castVote, confirmPlan, cancelParty } = require('../services/polls')
const { readRecords, homeRecords } = require('../services/records')
const { switchUser } = require('../services/identity')
const { STORAGE_KEY, LOCAL_USER_ID } = require('../config/index')

const form = {
  ...emptyForm(), title: '十人聚会', type: '朋友聚会', date: '2099-01-01',
  people: '10', budgetType: 'perPerson', budget: '100.01', startTime: '14:00', endTime: '19:00'
}

// 全部数据在内存中，读写时复制快照，不操作开发者工具里的 partygo:v1。
function mockStorage(t) {
  const state = {}
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageInfoSync: () => ({ keys: state.db ? [STORAGE_KEY] : [] }),
    getStorageSync: () => structuredClone(state.db),
    setStorageSync(key, value) {
      assert.equal(key, STORAGE_KEY)
      if (state.full) throw Error('storage full')
      state.db = structuredClone(value)
    }
  }
  t.after(() => { delete global.wx })
  return state
}

async function pollFixture(t) {
  const state = mockStorage(t)
  const id = await party.saveParty(form)
  const view = () => party.getOverview(id)
  const [a, b] = (await view()).plans.map(p => p.id)
  await party.toggleSelection(id, a)
  await party.toggleSelection(id, b)
  const rules = { deadlineAt: Date.now() + 3600000, allowChange: true }
  const poll = await startPoll(id, rules)
  return { state, id, view, a, b, rules, poll }
}

test('场景 E · 10 个身份重复提交、6 比 4 改成平票、提前截止、加投及锁定', async t => {
  const { state, id, view, a, b, poll, rules } = await pollFixture(t)
  const users = [LOCAL_USER_ID, ...Array.from({ length: 9 }, (_, i) => 'mock_' + (i + 2))]
  for (const [i, user] of users.entries()) {
    await switchUser(user)
    const plan = i < 6 ? a : b
    await Promise.all([castVote(id, poll, plan), castVote(id, poll, plan)])
    assert.equal((await view()).poll.myPlanId, plan)
    assert.equal((await homeRecords()).recent[0].id, id)
  }
  assert.deepEqual((await view()).poll.choices.map(c => c.count), [6, 4])
  await switchUser('mock_6')
  await castVote(id, poll, b)
  const tied = (await view()).poll
  assert.equal(tied.tied, true)
  assert.equal(tied.progress, 100)
  assert.deepEqual(tied.choices.map(c => [c.count, c.percent]), [[5, 50], [5, 50]])
  assert.equal(state.db.votes.length, 10)
  assert.equal(new Set(state.db.votes.map(v => v.userId)).size, 10)
  await assert.rejects(endPoll(id, poll), { code: 'OWNER' })
  await assert.rejects(cancelParty(id), { code: 'OWNER' })
  await switchUser(LOCAL_USER_ID)
  await endPoll(id, poll)
  assert.equal((await view()).party.status, 'pending')
  await assert.rejects(castVote(id, poll, a), { code: 'CLOSED' })
  const second = await startPoll(id, { ...rules, runoffOf: poll, allowChange: false })
  assert.equal((await view()).voteCount, 0)
  await castVote(id, second, a)
  await assert.rejects(castVote(id, second, b), { code: 'NO_CHANGE' })
  await endPoll(id, second)
  await confirmPlan(id, a, second)
  assert.equal((await view()).history[0].total, 10)
  assert.ok((await readRecords()).items[0].url.endsWith('&planId=' + a))
  await assert.rejects(castVote(id, second, a), { code: 'LOCKED' })
})

test('表单边界 · 精确到分、人数、日期、时段和互斥偏好', () => {
  const now = new Date(2028, 1, 29, 12)
  const validate = patch => validateForm({ ...form, ...patch }, now)
  assert.equal(validate({}).budgetCents, 100010)
  assert.equal(validate({ budgetType: 'total', budget: '100.05' }).perPersonCents, 1001)
  assert.equal(validate({ date: '2028-02-29', startTime: '12:01' }).durationMinutes, 419)
  for (const [patch, code] of [
    [{ title: '  ' }, 'TITLE'], [{ region: ['深圳市'] }, 'REGION'],
    ...['0', '-2', '3.5', '101', ''].map(people => [{ people }, 'PEOPLE']),
    ...['', '0', '-5', '2.001', '2e2', '10000.01'].map(budget => [{ budget }, 'BUDGET']),
    [{ date: '2029-02-29' }, 'DATE'], [{ date: '2028-02-28' }, 'DATE'],
    [{ date: '2028-02-29', startTime: '12:00' }, 'PAST'],
    [{ endTime: '24:00' }, 'TIME'], [{ endTime: '14:00' }, 'TIME'], [{ endTime: '13:59' }, 'TIME'],
    [{ preferences: ['美食', '不限'] }, 'OPTIONS']
  ]) assert.throws(() => validate(patch), { code })
})

test('异常表单 · 不接受重复偏好、数组时间或绕过页面长度限制的值', () => {
  for (const patch of [{ preferences: ['KTV', 'KTV'] }, { startTime: ['14:00'] },
    { title: '长'.repeat(31) }, { people: ['10'] }, { budget: ['100'] },
    { title: null }, { date: null }, { requirements: {} }]) {
    assert.throws(() => validateForm({ ...form, ...patch }), error => !!error.code)
  }
})

test('从列表、推荐、对比、投票和详情读取同一份费用与行程，错误路由不显示其他方案', async t => {
  const { id, a, state, view } = await pollFixture(t)
  const data = await view()
  const saved = state.db.plans.find(p => p.id === a)
  const plan = data.plans.find(p => p.id === a)
  assert.equal(saved.totalCents, plan.totalCents)
  assert.equal(plan.costs.reduce((sum, c) => sum + Math.round(Number(c.value) * 100), 0), saved.totalCents)
  assert.equal(data.comparison.find(p => p.id === a).total, plan.total)
  assert.equal(data.ballotPlans.find(p => p.id === a).perPerson, plan.perPerson)
  assert.equal(data.party.budget, '1000.10')
  const record = (await readRecords()).items[0]
  assert.equal(record.url, '/pages/vote/vote?partyId=' + id)
  assert.ok(record.description.includes(data.party.budget))
  let page
  global.Page = def => { page = { ...def, setData(patch) { Object.assign(this.data, patch) } } }
  require('../pages/detail/detail')
  t.after(() => { page.onUnload(); delete global.Page })
  page.onLoad({ partyId: id, planId: a })
  await page.onShow()
  assert.deepEqual(page.data.plan, plan)
  for (const query of [{}, { partyId: 'absent', planId: a }, { partyId: id, planId: 'absent' }]) {
    page.onLoad(query)
    await page.onShow()
    assert.ok(page.data.error)
    assert.equal(page.data.party, null)
  }
})

test('损坏缓存 · 缺少部分活动时拒绝把低估的费用展示给用户', async t => {
  const { view, state } = await pollFixture(t)
  const plan = (await view()).plans.find(p => p.activities.length > 1)
  assert.ok(plan)
  const missing = plan.activities.find(a => a.costCents > 0)
  state.db.activities = state.db.activities.filter(a => a.id !== missing.id)
  await assert.rejects(view(), { code: 'INVALID_PLAN' })
})

test('损坏缓存 · 不把字符串 false 当成允许改票，不允许普通投票丢失截止时间或重复选项', async t => {
  const { state, view } = await pollFixture(t)
  const original = structuredClone(state.db.polls[0])
  for (const patch of [{ allowChange: 'false' }, { deadlineAt: null }, { choices: [original.choices[0], original.choices[0]] }]) {
    state.db.polls[0] = { ...original, ...patch }
    await assert.rejects(view(), { code: 'INVALID_CACHE' })
  }
})

test('损坏缓存 · 重复票按最近一条计，修改和统计操作同一条选票', async t => {
  const { state, id, a, b, poll, view } = await pollFixture(t)
  await castVote(id, poll, a)
  const vote = state.db.votes[0]
  state.db.votes.push({ ...vote, id: 'duplicate', planId: b })
  assert.equal((await view()).poll.myPlanId, b)
  await castVote(id, poll, a)
  assert.equal((await view()).poll.myPlanId, a)
  assert.equal(state.db.votes.filter(v => v.status === 'active').length, 1)
})

test('身份缓存损坏时不意外切回发起人并执行结束投票', async t => {
  const { state, id, poll } = await pollFixture(t)
  await switchUser('mock_2')
  state.db.users = state.db.users.filter(u => u.id !== 'mock_2')
  await assert.rejects(endPoll(id, poll), { code: 'USER' })
  assert.equal(state.db.polls[0].status, 'open')
})

test('本人未发起、未参与且从未发起投票的记录不能经旧路由直接打开', async t => {
  mockStorage(t)
  const id = await party.saveParty(form)
  await switchUser('mock_2')
  assert.equal((await readRecords()).items.length, 0)
  await assert.rejects(party.getOverview(id), { code: 'NO_PARTY' })
})

test('缓存缺失整套候选时不能只显示一套却统计两套选票', async t => {
  const { id, state, a, b, poll, view } = await pollFixture(t)
  await castVote(id, poll, a)
  state.db.plans = state.db.plans.filter(p => p.id !== a)
  await assert.rejects(view(), { code: 'INVALID_PLAN' })
  await assert.rejects(castVote(id, poll, b), { code: 'INVALID_PLAN' })
})

test('创建页首次读取失败，重试后应展示实际模拟身份与对应草稿', async t => {
  const state = mockStorage(t)
  await switchUser('mock_2')
  await party.saveDraft('', form)
  const read = wx.getStorageSync
  wx.getStorageSync = () => { throw Error('unavailable') }
  let page
  global.Page = def => { page = { ...def, setData(patch) { Object.assign(this.data, patch) } } }
  require('../pages/create/create')
  t.after(() => { page.onUnload(); delete global.Page })
  await page.onShow()
  assert.ok(page.data.loadError)
  wx.getStorageSync = read
  await page.reload()
  assert.equal(page.data.loadError, '')
  assert.equal(page.data.nickname, state.db.users.find(u => u.id === 'mock_2').nickname)
  assert.equal(page.data.form.title, form.title)
})
