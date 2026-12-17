// V0.1.1 兼容性回归。所有页面、系统信息和缓存都由 Node 进程模拟。
const test = require('node:test')
const assert = require('node:assert/strict')
const { recordPage, scheduleRefresh, syncTabBar } = require('../utils/refresh')
const { openCreate, takeEntry } = require('../utils/open-create')
const { emptyForm } = require('../utils/party-form')
const { STORAGE_KEY } = require('../config/index')
const { switchUser } = require('../services/identity')
const party = require('../services/party')
const polls = require('../services/polls')
const { readRecords } = require('../services/records')
const { readPreview } = require('../services/share-preview')

const form = {
  ...emptyForm(), title: '兼容性检查', type: '同学聚会', date: '2099-01-01',
  people: '6', budget: '300', startTime: '18:00', endTime: '21:30', venueIds: ['B01', 'B03']
}

function setup(t) {
  const state = { reads: 0, writes: 0, failed: false, patches: [] }
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageInfoSync: () => ({ keys: state.db ? [STORAGE_KEY] : [] }),
    getStorageSync(key) {
      assert.equal(key, STORAGE_KEY)
      state.reads++
      return structuredClone(state.db)
    },
    setStorageSync(key, data) {
      assert.equal(key, STORAGE_KEY)
      if (state.failed) throw Error('full')
      state.writes++
      state.db = structuredClone(data)
    }
  }
  global.Page = page => {
    state.page = { ...page, setData(patch, done) {
      state.patches.push(patch)
      Object.assign(this.data, patch)
      if (done) done()
    } }
  }
  t.after(async () => {
    if (state.page && state.page.onUnload) await state.page.onUnload()
    takeEntry()
    delete global.Page
    delete global.Component
    delete global.wx
  })
  return state
}

function load(state, name) {
  const path = '../pages/' + name + '/' + name
  delete require.cache[require.resolve(path)]
  require(path)
  return state.page
}

function navigation(t) {
  setup(t)
  let component
  global.Component = definition => { component = definition }
  const path = '../components/navigation-bar/navigation-bar'
  delete require.cache[require.resolve(path)]
  require(path)
  return () => {
    let styles
    component.lifetimes.attached.call({ setData(patch) { styles = patch } })
    assert.doesNotMatch(JSON.stringify(styles), /NaN|undefined|Infinity/)
    return styles
  }
}

test('导航栏在设备、窗口或胶囊接口缺失与抛错时仍有可用留白', t => {
  const attach = navigation(t)
  assert.equal(attach().leftWidth, 'width: 192rpx')
  wx.getSystemInfoSync = () => ({ platform: 'android', statusBarHeight: 31, windowWidth: 320 })
  wx.getMenuButtonBoundingClientRect = () => ({ left: 230 })
  assert.deepEqual(attach(), { ios: false, leftWidth: 'width: 90px', innerPaddingRight: 'padding-right: 90px',
    safeAreaTop: 'height: calc(var(--height) + 31px); padding-top: 31px' })
  wx.getDeviceInfo = wx.getMenuButtonBoundingClientRect = () => { throw Error('unavailable') }
  wx.getWindowInfo = () => ({ safeArea: null })
  assert.equal(attach().ios, false)
  assert.equal(attach().leftWidth, 'width: 192rpx')
})

test('iOS 和 Android 的有效系统信息优先，胶囊异常时预留宽度', t => {
  const attach = navigation(t)
  let legacy = 0
  wx.getSystemInfoSync = () => { legacy++ }
  for (const platform of ['ios', 'android']) {
    wx.getDeviceInfo = () => ({ platform })
    wx.getWindowInfo = () => ({ safeArea: { top: 47 }, statusBarHeight: 44, windowWidth: 390 })
    wx.getMenuButtonBoundingClientRect = () => ({ left: 0 })
    const data = attach()
    assert.equal(data.ios, platform === 'ios')
    assert.equal(data.leftWidth, 'width: 192rpx')
    assert.match(data.safeAreaTop, /47px/)
  }
  assert.equal(legacy, 0)
})

test('连续点击场景只跳转一次，过期的失败回调不能清除新入口', t => {
  setup(t)
  const requests = []
  wx.switchTab = options => requests.push(options)
  wx.showToast = () => {}
  openCreate({ type: '生日派对' })
  openCreate({ type: '同学聚会' })
  assert.equal(requests.length, 1)
  assert.equal(takeEntry().type, '生日派对')
  openCreate({ draftId: 'copy_1' })
  requests[0].fail()
  assert.equal(takeEntry().draftId, 'copy_1')
})

test('异步底栏回调与读取晚于页面隐藏时不改变界面，卸载释放截止计时器', async () => {
  let respond, deliver
  const page = { ...recordPage(() => new Promise(resolve => { respond = resolve })),
    data: {}, setData(patch) { Object.assign(this.data, patch) } }
  const loading = page.onShow()
  syncTabBar({ getTabBar(callback) { deliver = callback }, get visible() { return page.visible } })
  page.onHide()
  deliver({ sync() { assert.fail('旧页面抢回选中状态') } })
  respond({ items: ['旧数据'], refreshAt: Date.now() + 2000 })
  await loading
  assert.equal(page.data.items, undefined)
  page.visible = true
  scheduleRefresh(page, Date.now() + 60000)
  assert.ok(page.deadlineTimer)
  page.onUnload()
  assert.equal(page.deadlineTimer, null)
})

test('创建页首次加载只读一份快照，保存草稿后切换用户不会串表单', async t => {
  const state = setup(t)
  await party.saveDraft('', form)
  const page = load(state, 'create')
  await page.onShow()
  assert.equal(state.reads, 1)
  assert.equal(page.data.form.title, form.title)
  page.change({ title: '长'.repeat(30) })
  assert.equal('totalBudget' in state.patches.at(-1), false)
  await page.onHide()
  await switchUser('mock_2')
  await page.onShow()
  assert.equal(page.data.form.title, '')
  assert.equal(page.userId, 'mock_2')
  await switchUser('user_local')
  await page.onShow()
  assert.equal(page.data.form.title.length, 30)
})

test('同一键盘高度无需重复定位，旧回调不能在键盘收起后滚动', async t => {
  const state = setup(t)
  const page = load(state, 'create')
  await page.onShow()
  const focus = { type: 'focus', currentTarget: { dataset: { field: 'title' } }, detail: { height: 300 } }
  page.focusField(focus)
  const count = state.patches.length
  page.keyboardChange(focus)
  assert.equal(state.patches.length, count)
  let after
  page.setData = (patch, done) => { Object.assign(page.data, patch); if (done) after = done }
  page.keyboardChange({ ...focus, detail: { height: 280 } })
  const stale = after
  page.keyboardChange({ ...focus, detail: { height: 0 } })
  stale()
  assert.equal(page.data.fieldTarget, '')
})

test('保存期间继续编辑不丢新内容，隐藏及卸载同一份草稿不重复写', async t => {
  const state = setup(t)
  const page = load(state, 'create')
  await page.onShow()
  page.change({ title: '旧标题' })
  const saving = page.flush()
  page.change({ title: '新标题' })
  await saving
  assert.ok(page.dirty)
  await Promise.all([page.onHide(), page.onUnload()])
  assert.equal(state.db.drafts.new.form.title, '新标题')
  assert.equal(state.writes, 2)
})

test('缓存写满时不显示保存成功，恢复后留在同一份草稿', async t => {
  const state = setup(t)
  const page = load(state, 'create')
  await page.onShow()
  page.change({ title: '待重试' })
  state.failed = true
  await page.onHide()
  await page.onShow()
  assert.ok(page.data.draftError)
  assert.equal(state.db, undefined)
  state.failed = false
  await page.flush()
  assert.equal(state.db.drafts.new.form.title, '待重试')
  assert.equal(page.data.draftError, '')
})

test('多场开放投票列表与详情一致，旧轮次、重复和归档票不能串入计数', async t => {
  const state = setup(t)
  const rules = { deadlineAt: Date.now() + 60000, allowChange: true }
  for (let i = 0; i < 6; i++) {
    const id = await party.saveParty({ ...form, title: '聚会' + i })
    const [a, b] = (await party.getOverview(id)).plans
    await party.toggleSelection(id, a.id)
    await party.toggleSelection(id, b.id)
    const old = await polls.startPoll(id, rules)
    await polls.castVote(id, old, a.id)
    await polls.endPoll(id, old)
    const current = await polls.startPoll(id, rules)
    if (i % 2) {
      await polls.castVote(id, current, a.id)
      const v = state.db.votes.at(-1)
      state.db.votes.push({ ...v, id: 'dup' + i, planId: b.id })
      state.db.votes.push({ ...v, id: 'archived' + i, userId: 'mock_2', status: 'archived' })
    }
  }
  const { items } = await readRecords()
  assert.equal(items.length, 6)
  for (const item of items) {
    const view = await party.getOverview(item.id)
    assert.equal(item.poll.total, Number(item.title.slice(-1)) % 2)
    assert.equal(item.poll.total, view.poll.total)
    assert.equal(item.poll.voted, !!view.poll.myChoice)
    assert.equal(item.poll.progress, view.poll.progress)
    assert.equal(view.history[0].total, 1)
  }
})

test('分享参数缺失和重复站点均显示无效，不能触发重复视图键', t => {
  const state = setup(t)
  const page = load(state, 'share')
  page.onLoad()
  page.onShow()
  assert.ok(page.data.error)
  assert.throws(() => readPreview('v1.2099-01-01.2.options.A-0-O01_600_0-O01_660_1'), { code: 'SHARE_INVALID' })
  assert.equal(state.writes, 0)
})

test('无网络接口可完成草稿、修改、投票改票、锁定、取消和历史回顾', async t => {
  const state = setup(t)
  const page = load(state, 'create')
  let jumps = 0
  wx.navigateTo = () => { jumps++ }
  await page.onShow()
  page.change(form)
  page.next()
  page.next()
  await page.flush()
  await Promise.all([page.submit(), page.submit()])
  assert.equal(jumps, 1)
  assert.equal(state.db.parties.length, 1)
  const id = state.db.parties[0].id
  await party.saveParty({ ...form, title: '已修改', people: '5' }, id)
  const { plans } = await party.getOverview(id)
  for (const plan of plans) await party.toggleSelection(id, plan.id)
  const round = await polls.startPoll(id, { deadlineAt: Date.now() + 60000, allowChange: true })
  await polls.castVote(id, round, plans[0].id)
  await polls.castVote(id, round, plans[1].id)
  await polls.endPoll(id, round)
  await polls.confirmPlan(id, plans[1].id, round)
  await polls.cancelParty(id)
  const [item] = (await readRecords()).items
  assert.equal(item.status, 'cancelled')
  assert.equal(item.title, '已修改')
  assert.equal(item.joined, true)
  assert.equal((await party.getOverview(id)).finalPlan.id, plans[1].id)
})

test('后台跨过截止时间后返回投票页，倒计时重读且不可继续投票', async t => {
  const state = setup(t)
  const now = Date.now()
  const original = Date.now
  t.after(() => { Date.now = original })
  const id = await party.saveParty(form)
  const options = (await party.getOverview(id)).plans
  for (const p of options) await party.toggleSelection(id, p.id)
  await polls.startPoll(id, { deadlineAt: now + 60000, allowChange: true })
  const page = load(state, 'vote')
  page.onLoad({ partyId: id })
  await page.onShow()
  assert.ok(page.data.poll.canVote)
  assert.ok(page.deadlineTimer)
  page.onHide()
  assert.equal(page.deadlineTimer, null)
  Date.now = () => now + 60000
  await page.onShow()
  assert.equal(page.data.party.status, 'pending')
  assert.equal(page.data.poll.canVote, false)
  await page.choose({ currentTarget: { dataset: { id: options[0].id } } })
  assert.equal(state.db.votes.length, 0)
})

test('已删除的个人草稿不会在返回创建页或重试时被复活', async t => {
  const state = setup(t)
  const page = load(state, 'create')
  await page.onShow()
  page.change(form)
  await page.onHide()
  const { removeDraft } = require('../services/drafts')
  await removeDraft('new', state.db.drafts.new.updatedAt)
  await page.onShow()
  assert.equal(page.data.form.title, '')
  assert.equal(page.data.formStep, 1)
  await page.onHide()
  assert.equal(state.db.drafts.new, undefined)
})

test('返回创建页时旧身份曾写入失败，也不得把私人草稿显示给另一人', async t => {
  const state = setup(t)
  const page = load(state, 'create')
  await page.onShow()
  page.change({ ...form, requirements: '旧用户未保存的备注' })
  state.failed = true
  await page.onHide()
  state.failed = false
  await switchUser('mock_2')
  await page.onShow()
  assert.equal(page.data.form.requirements, '')
  assert.equal(page.data.nickname, '模拟成员 2')
  assert.equal(state.db.drafts, undefined)
})
