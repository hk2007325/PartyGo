const test = require('node:test')
const assert = require('node:assert/strict')
const { emptyForm, validateForm } = require('../utils/party-form')
const { listCategories, listActivities, matchActivities } = require('../services/activity-options')
const { openCreate } = require('../utils/open-create')
const { generatePlans } = require('../services/generate-plans')
const { buildPreview, readPreview } = require('../services/share-preview')
const { saveParty, loadForm, regenerate, toggleSelection, getOverview, planAlternatives, replaceActivity } = require('../services/party')
const { startPoll, endPoll, confirmPlan } = require('../services/polls')
const { STORAGE_KEY } = require('../config/index')

const form = {
  ...emptyForm(), title: '仅自己可见', type: '朋友聚会', people: '6', budget: '600',
  date: '2099-01-01', startTime: '14:00', endTime: '21:30', preferences: ['美食', '桌游'],
  requirements: '私人备注', meetingPoint: '私密集合地点'
}

function setup(t) {
  const state = {}
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageInfoSync: () => ({ keys: state.db ? [STORAGE_KEY] : [] }),
    getStorageSync: () => structuredClone(state.db),
    setStorageSync(key, value) { state.db = structuredClone(value) },
    navigateTo({ url }) { state.url = url }
  }
  t.after(() => { delete global.wx; delete global.Page })
  return state
}

const tap = dataset => ({ currentTarget: { dataset } })

function createPage(t, path = '../pages/create/create') {
  let page
  global.Page = def => { page = { ...def, setData(patch, done) { Object.assign(this.data, patch); if (done) done() } } }
  delete require.cache[require.resolve(path)]
  require(path)
  t.after(() => page.onUnload())
  return page
}

function advanceToPreferences(page, values) {
  assert.equal(page.data.formStep, 1)
  if (values) page.change(values)
  page.next()
  assert.equal(page.data.formStep, 2)
  page.next()
  assert.equal(page.data.formStep, 3)
}

test('第三步挑选项目时只提供六个大类，进入运动才展示运动项目，切换分类不丢选择', async t => {
  const state = setup(t)
  const page = createPage(t)
  wx.switchTab = () => {}
  openCreate({ type: '朋友聚会' })
  await page.onShow()
  assert.equal(page.data.form.type, '朋友聚会')
  assert.equal(page.data.step, 'form')
  assert.equal(page.data.formStep, 1)
  advanceToPreferences(page, form)
  page.showCategories()
  assert.equal(page.data.step, 'categories')
  assert.equal(page.data.categories.length, 6)
  assert.ok(page.data.categories.every(c => !c.items))
  assert.deepEqual(page.data.activities, [])
  assert.deepEqual(page.data.picked, [])
  assert.equal(state.db, undefined)
  page.selectCategory(tap({ name: '运动健身' }))
  assert.equal(page.data.step, 'items')
  assert.ok(page.data.activities.every(v => v.type === '运动'))
  const sport = page.data.activities.find(v => v.id === 'S01')
  assert.equal(sport.pricing, '包场')
  assert.equal(sport.price, '90.00')
  assert.equal(sport.perPerson, '15.00')
  assert.equal(listActivities('运动健身', emptyForm()).find(v => v.id === 'S01').perPerson, '')
  page.toggleActivity(tap({ id: 'S01' }))
  page.showCategories()
  assert.equal(page.data.categories.find(c => c.name === '运动健身').count, 1)
  assert.deepEqual(page.data.activities, [])
  page.selectCategory(tap({ name: '美食聚餐' }))
  assert.ok(page.data.activities.every(v => v.type === '餐饮'))
  page.toggleActivity(tap({ id: 'F01' }))
  page.showForm()
  page.change({ people: '6' })
  assert.deepEqual(page.data.picked.map(v => v.perPerson), ['15.00', '18.00'])
  await page.flush()
  assert.equal(state.db.parties.length, 0)
  assert.deepEqual((await loadForm()).form.venueIds, ['S01', 'F01'])
})

test('所有演示项目均可从各自的大类进入，且不会出现在两个分类里', () => {
  const items = listCategories([]).flatMap(c => listActivities(c.name, emptyForm()))
  assert.equal(items.length, require('../mock/activities').length)
  assert.equal(new Set(items.map(item => item.id)).size, items.length)
})

test('跳过项目可自动推荐，显式编辑或续写草稿直达表单，首页新建从基础信息开始', async t => {
  const state = setup(t)
  wx.switchTab = () => {}
  const page = createPage(t)
  await page.onShow()
  advanceToPreferences(page, form)
  await page.submit()
  const id = state.db.parties[0].id
  assert.ok(state.db.plans.length)
  openCreate({ id })
  await page.onShow()
  assert.equal(page.data.step, 'form')
  assert.equal(page.data.editId, id)
  page.change({ title: '修改中的草稿' })
  await page.flush()
  openCreate({ draftId: id })
  await page.onShow()
  assert.equal(page.data.step, 'form')
  assert.equal(page.data.form.title, '修改中的草稿')
  openCreate()
  await page.onShow()
  assert.equal(page.data.step, 'form')
  assert.equal(page.data.formStep, 1)
  assert.equal(page.data.editId, '')
  assert.equal(page.data.form.title, '')
})

test('选活动后修改条件，超出容量明确提示并保留选择，修改后可生成', async t => {
  const state = setup(t)
  const page = createPage(t)
  await page.onShow()
  advanceToPreferences(page, form)
  page.showCategories()
  page.selectCategory(tap({ name: '运动健身' }))
  page.toggleActivity(tap({ id: 'S01' }))
  page.showForm()
  page.change({ ...form, venueIds: ['S01'], people: '15' })
  await page.submit()
  assert.equal(page.data.conflicts[0].id, 'S01')
  assert.match(page.data.conflicts[0].reason, /人数/)
  assert.equal(state.db.parties.length, 0)
  assert.deepEqual(page.data.form.venueIds, ['S01'])
  page.change({ people: '6' })
  await page.submit()
  assert.equal(state.db.parties.length, 1)
  assert.equal(state.db.plans[0].routeKey, 'S01')
})

test('活动匹配按大类列出地址、时长、包场与人均价，并按预算及人数排除场地', () => {
  const result = matchActivities(form)
  assert.equal(result.categories.length, 6)
  const all = result.categories.flatMap(c => c.items)
  assert.equal(new Set(all.map(v => v.id)).size, all.length)
  const room = all.find(v => v.id === 'K01')
  assert.equal(room.total, '96.00')
  assert.equal(room.perPerson, '16.00')
  assert.match(room.address, /南山区/)
  assert.equal(room.minutes, 90)
  assert.equal(all.find(v => v.id === 'B01').total, '72.00')
  const changed = matchActivities({ ...form, venueIds: ['K01', 'O01'], people: '15', budget: '1' })
  assert.deepEqual(changed.selected, ['O01'])
  assert.deepEqual(changed.conflicts.map(c => c.id), ['K01'])
  assert.ok(changed.categories.every(c => c.items.every(v => v.total === '0.00')))
  assert.match(matchActivities({ ...form, region: ['广东省', '深圳市', '福田区'] }).reason, /南山区/)
})

test('手选两家同类场地分别成案，跨类合并仍遵守交通和总预算，失效编号不能提交', () => {
  const party = validateForm({ ...form, venueIds: ['B01', 'B03'] })
  const plans = generatePlans(party).plans
  assert.deepEqual(plans.map(p => p.routeKey).sort(), ['B01', 'B03'])
  const trip = { ...party, venueIds: ['F01', 'B01'], transport: '公交地铁', budgetCents: 19799 }
  assert.ok(generatePlans(trip).plans.every(p => p.activities.length === 1))
  assert.ok(generatePlans({ ...trip, budgetCents: 19800 }).plans.some(p => p.activities.length === 2))
  assert.throws(() => generatePlans({ ...party, venueIds: ['unknown'] }), { code: 'VENUES' })
})

test('从旧版草稿进入第二步，跨类多选、返回、恢复、保存及换批只使用已选活动', async t => {
  const state = setup(t)
  const original = await saveParty({ ...form, venueIds: ['B01'] })
  const legacy = { ...form }
  delete legacy.venueIds
  state.db.drafts = { new: legacy }
  const page = createPage(t)
  await page.onShow()
  assert.deepEqual(page.data.form.venueIds, [])
  advanceToPreferences(page)
  page.showCategories()
  assert.equal(page.data.step, 'categories')
  assert.equal(state.db.parties.length, 1)
  for (const [name, id] of [['美食聚餐', 'F01'], ['休闲娱乐', 'B01']]) {
    page.showCategories()
    page.selectCategory(tap({ name }))
    assert.ok(page.data.activities.find(a => a.id === id))
    page.toggleActivity(tap({ id }))
  }
  await page.flush()
  await page.onShow()
  assert.equal(page.data.step, 'items')
  assert.equal(page.data.category, '休闲娱乐')
  page.showForm()
  assert.equal(page.data.step, 'form')
  assert.equal(page.data.picked.length, 2)
  await page.submit()
  const id = state.db.parties[0].id
  assert.notEqual(original, id)
  assert.equal(state.url, '/pages/plans/plans?partyId=' + id)
  assert.deepEqual((await loadForm(id)).form.venueIds, ['F01', 'B01'])
  await regenerate(id)
  const overview = await getOverview(id)
  assert.ok(overview.plans.length >= 2)
  assert.ok(overview.plans.every(p => p.activities.every(a => ['F01', 'B01'].includes(a.venueId))))
})

test('分享快照只传公开行程，另一台无缓存的设备可按原金额和时段还原，不触发投票', async t => {
  setup(t)
  const id = await saveParty({ ...form, venueIds: ['F01', 'B01', 'K01'], transport: '打车' })
  const data = await getOverview(id)
  const path = buildPreview(data)
  assert.ok(path.length < 512)
  for (const secret of [id, form.title, form.meetingPoint, form.requirements, data.viewer.userId]) {
    assert.ok(!path.includes(secret))
  }
  const s = path.split('?s=')[1]
  let page
  let reply
  global.Page = def => { page = { ...def, setData(patch) { Object.assign(this.data, patch) } } }
  global.wx = { setClipboardData({ data }) { reply = data } }
  require('../pages/share/share')
  page.onLoad({ s })
  page.onShow()
  assert.equal(page.data.error, '')
  assert.equal(page.onShareAppMessage().path, path)
  assert.equal(page.data.plans.length, data.plans.length)
  page.data.plans.forEach((p, index) => {
    const source = data.plans[index]
    assert.equal(p.total, source.total)
    assert.equal(p.perPerson, source.perPerson)
    assert.deepEqual(p.activities.map(a => a.time), source.activities.map(a => a.startTime + '–' + a.endTime))
  })
  page.copyReply({ currentTarget: { dataset: { label: 'B' } } })
  assert.match(reply, /我选方案 B/)
  for (const invalid of [undefined, 'v1', 'x'.repeat(513), s.replace('F01', 'Z99'), s.replace('.6.', '.0.'), s.replace(/A-\d+/, 'A-999999')]) {
    assert.throws(() => readPreview(invalid), { code: 'SHARE_INVALID' })
  }
})

test('分享范围跟随勾选、本轮投票、最终行程，单套分享保留原方案字母', async t => {
  setup(t)
  const id = await saveParty({ ...form, venueIds: ['F01', 'B01', 'K01'] })
  const preview = async () => readPreview(buildPreview(await getOverview(id)).split('?s=')[1])
  const data = await getOverview(id)
  const [, b, c] = data.plans
  assert.equal((await preview()).plans.length, 3)
  await toggleSelection(id, b.id)
  assert.equal((await preview()).plans[0].label, 'B')
  await toggleSelection(id, c.id)
  const poll = await startPoll(id, { deadlineAt: Date.now() + 3600000, allowChange: true })
  assert.deepEqual((await preview()).plans.map(p => p.label), ['B', 'C'])
  await endPoll(id, poll)
  await confirmPlan(id, c.id, poll)
  const final = await preview()
  assert.equal(final.final, true)
  assert.deepEqual(final.plans.map(p => p.label), ['C'])
})

test('方案页顶部展开投票，选择两套、预览和发起投票共用同一份勾选', async t => {
  const state = setup(t)
  const id = await saveParty({ ...form, venueIds: ['B01', 'B03'] })
  let page
  global.Page = def => { page = { ...def, setData(patch, done) { Object.assign(this.data, patch); if (done) done() } } }
  require('../pages/plans/plans')
  t.after(() => page.onUnload())
  page.onLoad({ partyId: id })
  await page.onShow()
  page.toggleVoting()
  assert.equal(page.data.votingSetup, true)
  for (const plan of page.data.plans) {
    await page.togglePlan({ currentTarget: { dataset: { id: plan.id } } })
  }
  assert.equal(page.data.checkedCount, 2)
  assert.equal(page.data.shareSheet.options.length, 2)
  page.previewShare()
  assert.ok(state.url.startsWith('/pages/share/share?s='))
  assert.equal(readPreview(state.url.split('?s=')[1]).plans.length, 2)
  await page.launch()
  assert.equal(state.url, '/pages/vote/vote?partyId=' + id + '&invite=' + page.data.poll.id)
  assert.equal(page.data.poll.open, true)
  assert.equal(page.data.votingSetup, false)
  assert.equal(page.data.ballotPlans.length, 2)
  const vote = createPage(t, '../pages/vote/vote')
  vote.onLoad({ partyId: id, invite: page.data.poll.id })
  await vote.onShow()
  assert.equal(vote.data.shareSheet.options.length, 2)
  assert.equal(vote.onShareAppMessage({ from: 'button' }).path, buildPreview(page.data))
  vote.closeShareSheet()
  await vote.onShow()
  assert.equal(vote.data.shareSheet, null)
  vote.openShareSheet()
  assert.equal(vote.data.shareSheet.options.length, 2)
  const stale = createPage(t, '../pages/vote/vote')
  stale.onLoad({ partyId: id, invite: 'old-round' })
  await stale.onShow()
  assert.equal(stale.data.shareSheet, null)
})

test('分步校验、人数上下限、手动输入、键盘收起和前后切换保留草稿', async t => {
  const state = setup(t)
  const page = createPage(t)
  await page.onShow()
  page.next()
  assert.match(page.data.error, /名称/)
  assert.equal(page.data.formStep, 1)
  page.change({ title: form.title, type: form.type })
  page.next()
  assert.equal(page.data.formStep, 2)
  page.next()
  assert.match(page.data.error, /人数/)
  const field = tap({ field: 'people' })
  page.focusField({ ...field, type: 'focus', detail: { height: 280 } })
  assert.equal(page.data.fieldTarget, 'field-people')
  page.focusField({ ...field, type: 'blur' })
  assert.equal(page.data.keyboardHeight, 0)
  page.adjustPeople(tap({ delta: 1 }))
  page.adjustPeople(tap({ delta: -1 }))
  assert.equal(page.data.form.people, '1')
  page.change({ people: '100' })
  page.adjustPeople(tap({ delta: 1 }))
  assert.equal(page.data.form.people, '100')
  page.edit({ ...field, detail: { value: '6' } })
  page.change({ budget: '50', budgetType: 'perPerson', date: form.date, startTime: '18:00', endTime: '17:00' })
  page.next()
  assert.match(page.data.error, /结束时间/)
  assert.equal(page.data.totalBudget, '300.00')
  page.change({ endTime: '21:30' })
  page.next()
  assert.equal(page.data.formStep, 3)
  page.change({ requirements: '安静的包间' })
  page.previous()
  page.previous()
  assert.equal(page.data.form.title, form.title)
  page.next()
  await page.flush()
  await page.onShow()
  assert.equal(page.data.formStep, 2)
  assert.equal(page.data.duration, '3 小时 30 分钟')
  page.next()
  assert.equal(page.data.form.requirements, '安静的包间')
  assert.equal(state.db.parties.length, 0)
  await Promise.all([page.submit(), page.submit()])
  assert.equal(state.db.parties.length, 1)
  assert.equal(page.data.formStep, 1)
})

test('首页进度、截止和最近参与与详情同步，改票不重复累计', async t => {
  setup(t)
  const { homeRecords } = require('../services/records')
  const { castVote } = require('../services/polls')
  const id = await saveParty({ ...form, venueIds: ['B01', 'B03'] })
  const { plans } = await getOverview(id)
  for (const plan of plans) await toggleSelection(id, plan.id)
  const pollId = await startPoll(id, { deadlineAt: Date.now() + 3600000, allowChange: true })
  assert.equal((await homeRecords()).voting[0].poll.total, 0)
  await castVote(id, pollId, plans[0].id)
  await castVote(id, pollId, plans[1].id)
  const { voting, recent } = await homeRecords()
  const { poll } = await getOverview(id)
  assert.deepEqual(voting[0].poll, {
    total: 1, expected: 6, progress: poll.progress, deadline: poll.deadline, voted: true
  })
  assert.equal(recent[0].totalBudget, '600.00')
  assert.equal(recent[0].perPerson, '100.00')
  await endPoll(id, pollId)
  assert.equal((await homeRecords()).voting.length, 0)
})

const afternoon = {
  ...form, type: '同学聚会', startTime: '15:00', endTime: '18:30', budgetType: 'perPerson',
  budget: '50', preferences: ['美食', 'KTV', '观光游玩']
}

test('创建页可以展开、换一组和收起，替换项目不重复并保留到草稿', async t => {
  setup(t)
  const page = createPage(t)
  await page.onShow()
  advanceToPreferences(page, { ...afternoon, venueIds: ['O04', 'K01', 'F01'] })
  page.toggleAlternatives(tap({ id: 'O04' }))
  const menu = page.data.choiceMenu
  assert.equal(menu.items.length, 3)
  assert.ok(menu.items.every(v => v.type === '户外' && v.address && v.perPerson))
  assert.ok(page.alternatives.every(v => !['O04', 'K01', 'F01'].includes(v.id)))
  page.nextAlternatives()
  assert.notDeepEqual(page.data.choiceMenu.items, menu.items)
  page.toggleAlternatives(tap({ id: 'O04' }))
  assert.equal(page.data.choiceMenu, null)
  page.toggleAlternatives(tap({ id: 'O04' }))
  page.chooseAlternative(tap({ id: 'O02' }))
  assert.equal(page.data.choiceMenu, null)
  await page.flush()
  assert.deepEqual((await loadForm()).form.venueIds, ['O02', 'K01', 'F01'])
})

test('时间轴更换需确认，按当前方案重排交通和时间，其他方案及原勾选不变', async t => {
  const state = setup(t)
  const id = await saveParty(afternoon)
  const [first, second] = (await getOverview(id)).plans
  for (const p of [first, second]) await toggleSelection(id, p.id)
  const page = createPage(t, '../pages/detail/detail')
  page.onLoad({ partyId: id, planId: first.id })
  await page.onShow()
  const old = structuredClone(state.db)
  let modal
  let toast
  wx.showModal = options => { modal = options }
  wx.showToast = options => { toast = options }
  const step = page.data.plan.activities[0]
  page.toggleAlternatives(tap({ id: step.id }))
  const option = page.data.choiceMenu.items.find(v => v.id === 'O04')
  assert.equal(option.planTotal, '252.00')
  assert.equal(option.finish, '18:05')
  page.chooseAlternative(tap({ id: option.id }))
  assert.match(modal.content, /252/)
  await modal.success({ confirm: false })
  assert.deepEqual(state.db, old)
  page.chooseAlternative(tap({ id: option.id }))
  await modal.success({ confirm: true })
  assert.equal(toast.title, '行程已更新')
  assert.equal(page.data.choiceMenu, null)
  const overview = await getOverview(id)
  const [updated, unchanged] = overview.plans
  assert.equal(updated.id, first.id)
  assert.equal(updated.routeKey, 'O04>K01>F01')
  assert.equal(updated.endTime, option.finish)
  assert.equal(updated.travelMinutes, option.travel)
  assert.equal(updated.total, option.planTotal)
  assert.equal(updated.perPerson, '42.00')
  assert.equal(updated.activities[0].outgoing.meters, 476)
  assert.equal(updated.remainingCents + updated.totalCents, 30000)
  assert.deepEqual(page.data.plan, updated)
  assert.equal(overview.comparison[0].total, updated.total)
  assert.equal(overview.checkedCount, 2)
  assert.deepEqual(unchanged, { ...second, checked: true })
  const preview = readPreview(buildPreview(overview).split('?s=')[1])
  assert.equal(preview.plans[0].activities[0].id, option.id)
  assert.equal(preview.plans[0].total, option.planTotal)
  await assert.rejects(replaceActivity(id, first.id, step.id, option.id, old.parties[0].generation), { code: 'STALE' })
})

test('不能注入无效、超预算、超容量、营业时段不合适或重复项目，写入失败保留原行程', async t => {
  const state = setup(t)
  const id = await saveParty(afternoon)
  const before = await getOverview(id)
  const plan = before.plans[0]
  const original = structuredClone(state.db)
  const replace = venue => replaceActivity(id, plan.id, plan.activities[0].id, venue, before.party.generation)
  // F03 包场超预算，K02 最少 7 人，M02 开门时已到聚会结束时间，V01 与另一套重复。
  for (const venue of ['BAD', 'F03', 'K02', 'M02', 'K01', 'O02', 'V01']) {
    await assert.rejects(replace(venue), { code: 'UNAVAILABLE' })
  }
  const middle = plan.activities[1]
  const options = planAlternatives({ ...before, plan }, middle.id)
  assert.ok(options.length > 0)
  assert.ok(options.every(option => Number(option.planTotal) <= 300 && option.finish <= afternoon.endTime))
  wx.setStorageSync = () => { throw Error('full') }
  await assert.rejects(replace('O04'), { code: 'WRITE_FAILED' })
  assert.deepEqual(state.db, original)
})

test('非发起人、投票中、待确认及锁定后不可替换项目', async t => {
  setup(t)
  const { switchUser } = require('../services/identity')
  const { LOCAL_USER_ID } = require('../config/index')
  const id = await saveParty(afternoon)
  const { plans, party } = await getOverview(id)
  const plan = plans[0]
  const replace = () => replaceActivity(id, plan.id, plan.activities[0].id, 'O04', party.generation)
  await switchUser('mock_2')
  await assert.rejects(replace(), { code: 'OWNER' })
  await switchUser(LOCAL_USER_ID)
  for (const p of plans) await toggleSelection(id, p.id)
  const poll = await startPoll(id, { deadlineAt: Date.now() + 3600000, allowChange: true })
  await assert.rejects(replace(), { code: 'POLL_OPEN' })
  await endPoll(id, poll)
  await assert.rejects(replace(), { code: 'POLL_STATE' })
  await confirmPlan(id, plan.id, poll)
  await assert.rejects(replace(), { code: 'LOCKED' })
  assert.equal((await getOverview(id)).finalPlan.routeKey, plan.routeKey)
})

test('预算和时段只容纳原项目时无备选，不伪造其他场地', async t => {
  setup(t)
  const id = await saveParty({ ...form, people: '30', budget: '1', startTime: '08:00', endTime: '08:40' })
  const data = await getOverview(id)
  const plan = data.plans[0]
  assert.equal(plan.routeKey, 'O01')
  assert.deepEqual(planAlternatives({ ...data, plan }, plan.activities[0].id), [])
})

test('推荐与详情跨页勾选后弹出分享面板，只发所选方案，关闭不改勾选也不创建投票', async t => {
  const state = setup(t)
  const partyId = await saveParty({ ...form, venueIds: ['F01', 'B01', 'K01'] })
  const plans = createPage(t, '../pages/plans/plans')
  plans.onLoad({ partyId })
  await plans.onShow()
  const [a, b, c] = plans.data.plans
  await plans.togglePlan(tap({ id: a.id }))
  assert.equal(plans.data.shareSheet, null)
  const detail = createPage(t, '../pages/detail/detail')
  detail.onLoad({ partyId, planId: c.id })
  await detail.onShow()
  await detail.togglePlan(tap({ id: c.id }))
  assert.equal(state.url, undefined)
  const message = detail.onShareAppMessage({ from: 'button' })
  assert.deepEqual(readPreview(message.path.split('?s=')[1]).plans.map(p => p.label), ['A', 'C'])
  assert.match(message.title, /群里回复/)
  for (const secret of [partyId, form.meetingPoint, form.title, form.requirements, detail.data.viewer.userId]) {
    assert.ok(!JSON.stringify(message).includes(secret))
  }
  detail.previewShare()
  assert.equal(state.url, message.path)
  detail.closeShareSheet()
  assert.equal(detail.data.shareSheet, null)
  assert.equal(detail.onShareAppMessage({ from: 'menu' }).path, '/pages/home/home')
  detail.openShareSheet()
  assert.deepEqual(detail.data.shareSheet.options.map(item => item.label), ['C'])
  await plans.onShow()
  assert.equal(plans.data.checkedCount, 2)
  assert.equal(plans.data.shareSheet, null)
  await plans.togglePlan(tap({ id: b.id }))
  assert.equal(plans.data.shareSheet.options.length, 3)
  plans.closeShareSheet()
  await plans.togglePlan(tap({ id: a.id }))
  assert.equal(plans.data.shareSheet, null)
  plans.shareSelection()
  assert.deepEqual(plans.data.shareSheet.options.map(item => item.label), ['B', 'C'])
  assert.equal(state.db.polls.length, 0)
  assert.equal(state.db.votes.length, 0)
})

test('直接确定取消时不弹分享，锁定成功后仅分享最终行程', async t => {
  setup(t)
  const partyId = await saveParty({ ...form, venueIds: ['B01', 'B03'] })
  const page = createPage(t, '../pages/plans/plans')
  page.onLoad({ partyId })
  await page.onShow()
  let modal
  wx.showModal = options => { modal = options }
  page.decide(tap({ id: page.data.plans[1].id }))
  await modal.success({ confirm: false })
  assert.equal(page.data.shareSheet, null)
  await modal.success({ confirm: true })
  const message = page.onShareAppMessage({ from: 'button' })
  const preview = readPreview(message.path.split('?s=')[1])
  assert.equal(preview.final, true)
  assert.deepEqual(preview.plans.map(item => item.label), ['B'])
  assert.doesNotMatch(message.title, /选哪套/)
})

test('上一轮结束后新勾选的分享卡片不会沿用旧候选，写入失败不弹窗', async t => {
  setup(t)
  const partyId = await saveParty({ ...form, venueIds: ['F01', 'B01', 'K01'] })
  const [a, b, c] = (await getOverview(partyId)).plans
  await toggleSelection(partyId, a.id)
  await toggleSelection(partyId, b.id)
  const pollId = await startPoll(partyId, { deadlineAt: Date.now() + 3600000, allowChange: true })
  await endPoll(partyId, pollId)
  const page = createPage(t, '../pages/plans/plans')
  page.onLoad({ partyId })
  await page.onShow()
  await page.togglePlan(tap({ id: a.id }))
  await page.togglePlan(tap({ id: c.id }))
  assert.deepEqual(page.data.shareSheet.options.map(item => item.label), ['B', 'C'])
  page.closeShareSheet()
  page.openShareSheet()
  assert.deepEqual(page.data.shareSheet.options.map(item => item.label), ['A', 'B'])
  page.closeShareSheet()
  wx.setStorageSync = () => { throw Error('full') }
  let error
  wx.showModal = options => { error = options.content }
  await page.togglePlan(tap({ id: a.id }))
  assert.match(error, /保存失败/)
  assert.equal(page.data.shareSheet, null)
})
