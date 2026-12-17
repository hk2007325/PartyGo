// 在项目根目录运行 node --test tests/generate-plans.test.cjs，无需微信环境或第三方依赖。
const test = require('node:test')
const assert = require('node:assert/strict')
const catalog = require('../mock/activities')
const { generatePlans } = require('../services/generate-plans')
const { emptyForm, validateForm } = require('../utils/party-form')
const { TRANSPORT, ENVIRONMENTS, PREFERENCES } = require('../config/party-options')

const form = {
  ...emptyForm(), type: '同学聚会', title: '期末聚餐', date: '2099-01-01',
  people: '6', budget: '300', startTime: '18:00', endTime: '21:30', preferences: ['美食', '桌游']
}
const base = validateForm(form)
const time = text => Number(text.slice(0, 2)) * 60 + Number(text.slice(3))
const lookup = id => catalog.find(v => v.id === id)
const run = (fields, ids) => generatePlans({ ...base, ...fields }, ids ? { venues: ids.map(lookup) } : {})

// 从原始场地单价、营业时间和人数重算每站，不用推荐器内部的判断函数。
function check(party, result) {
  const { plans, notice } = result
  assert.ok(plans.length <= 3)
  if (plans.length < 3) assert.ok(notice)
  const categories = plans.map(p => p.activities.map(a => a.type).sort().join('|'))
  assert.equal(new Set(categories).size, plans.length)
  for (const plan of plans) {
    assert.ok(plan.feature && plan.reason && plan.title)
    assert.ok(plan.activities.length > 0)
    let cursor = time(party.startTime)
    let activity = 0
    let fares = 0
    let travel = 0
    for (const [index, step] of plan.activities.entries()) {
      const v = lookup(step.venueId)
      assert.ok(v && step.title === v.name && v.address === step.venue)
      assert.equal(v.city, party.city)
      assert.equal(v.district, party.district)
      assert.ok(v.minPeople <= party.people && v.maxPeople >= party.people)
      if (party.environment !== '不限') assert.equal(v.environment, party.environment)
      const cost = v.priceCents * (v.pricing === '人均' ? party.people : 1)
      assert.equal(step.costCents, cost)
      activity += cost
      if (index === 0) assert.equal(step.transfer, null)
      else {
        const t = step.transfer
        if (party.transport !== '不限') assert.equal(t.mode, party.transport)
        assert.equal(time(t.startTime), cursor)
        assert.ok(t.durationMinutes > 0 && t.costCents >= 0 && t.meters > 0)
        cursor += t.durationMinutes
        assert.equal(time(t.endTime), cursor)
        fares += t.costCents
        travel += t.durationMinutes
      }
      assert.ok(step.waitMinutes >= 0)
      cursor += step.waitMinutes
      assert.equal(time(step.startTime), cursor)
      assert.ok(cursor >= time(v.opens))
      cursor += v.durationMinutes
      assert.equal(time(step.endTime), cursor)
      assert.ok(cursor <= time(v.closes) && cursor <= time(party.endTime))
    }
    assert.equal(time(plan.endTime), cursor)
    assert.equal(cursor + plan.freeMinutes, time(party.endTime))
    assert.equal(plan.travelMinutes, travel)
    assert.equal(plan.transportCents, fares)
    assert.equal(plan.activityCents, activity)
    assert.equal(plan.totalCents, activity + fares)
    assert.equal(plan.perPersonCents, Math.round((activity + fares) / party.people))
    assert.equal(plan.remainingCents, party.budgetCents - activity - fares)
    assert.ok(plan.remainingCents >= 0)
  }
}

test('演示库字段齐全、编号唯一、覆盖所有具体偏好', () => {
  assert.ok(catalog.length >= 30)
  assert.equal(new Set(catalog.map(v => v.id)).size, catalog.length)
  for (const v of catalog) {
    assert.ok(v.demo && v.name.includes('演示') && v.address.includes('演示'))
    assert.ok(v.type && v.tags.length && v.city === '深圳市' && v.district === '南山区')
    assert.ok(Number.isFinite(v.longitude) && Number.isFinite(v.latitude))
    assert.ok(['人均', '包场'].includes(v.pricing) && Number.isInteger(v.priceCents) && v.priceCents >= 0)
    assert.ok(v.minPeople > 0 && v.maxPeople >= v.minPeople)
    assert.ok(v.durationMinutes > 0 && time(v.closes) - time(v.opens) >= v.durationMinutes)
  }
  for (const p of PREFERENCES.filter(p => p !== '不限')) assert.ok(catalog.some(v => v.tags.includes(p)))
})

test('常规晚餐生成三个方向，优先饭点和偏好，换批有不同的场地集合', () => {
  const result = run({})
  check(base, result)
  assert.equal(result.plans.length, 3)
  assert.ok(result.plans[0].activities.some(a => a.type === '桌游'))
  assert.ok(result.plans.some(p => p.activities.some(a =>
    a.type === '餐饮' && time(a.startTime) <= time('19:00'))))
  const previousKeys = result.plans.map(p => p.combinationKey)
  const next = generatePlans(base, { previousKeys })
  check(base, next)
  assert.ok(next.plans.some(p => !previousKeys.includes(p.combinationKey)))
})

test('人数上下限、包场整价和预算差一分', () => {
  const fields = { budgetCents: 9600 }
  for (const people of [2, 6]) {
    const result = run({ ...fields, people }, ['K01'])
    assert.equal(result.plans.length, 1)
    assert.equal(result.plans[0].totalCents, 9600)
    assert.ok(result.notice)
  }
  for (const people of [1, 7]) assert.equal(run({ people }, ['K01']).plans.length, 0)
  assert.equal(run({ budgetCents: 9599 }, ['K01']).plans.length, 0)
})

test('等到开门，正好打烊可行，超出一分钟、活动太短均不可行', () => {
  const fields = { startTime: '10:00', endTime: '11:10' }
  const result = run(fields, ['F01'])
  assert.equal(result.plans[0].activities[0].waitMinutes, 30)
  check({ ...base, ...fields }, result)
  assert.equal(run({ ...fields, endTime: '11:09' }, ['F01']).plans.length, 0)
  assert.equal(run({ startTime: '20:20' }, ['F01']).plans.length, 1)
  assert.equal(run({ startTime: '20:21' }, ['F01']).plans.length, 0)
  assert.equal(run({ endTime: '18:39' }, ['F01']).plans.length, 0)
})

test('两站本身能排下，交通费或路程超过余量时必须拆成单站', () => {
  const ids = ['F01', 'B01']
  const fields = { transport: '公交地铁', budgetCents: 19800 }
  const good = run(fields, ids)
  const pair = good.plans.find(p => p.activities.length === 2)
  assert.equal(pair.transportCents, 1800)
  assert.equal(pair.remainingCents, 0)
  check({ ...base, ...fields }, good)
  for (const changes of [{ budgetCents: 19799 }, { endTime: '19:40' }]) {
    const result = run({ ...fields, ...changes }, ids)
    assert.equal(result.plans.length, 2)
    assert.ok(result.plans.every(p => p.activities.length === 1))
    assert.ok(result.notice)
  }
})

test('无覆盖、超容量、闭店和没钱时不虚构场地，并给出对应建议', () => {
  for (const [fields, reason] of [
    [{ district: '福田区' }, /南山区/], [{ people: 100 }, /人数/],
    [{ startTime: '01:00', endTime: '02:00' }, /时间/],
    [{ budgetCents: 100, environment: '室内' }, /预算/]
  ]) {
    const result = run(fields)
    assert.deepEqual(result.plans, [])
    assert.match(result.notice, reason)
  }
  assert.throws(() => run({ endTime: '17:00' }), { code: 'TIME' })
})

test('覆盖 60 组环境、出行方式和人数，逐项核对时间表和费用', () => {
  for (const environment of ENVIRONMENTS) {
    for (const transport of TRANSPORT) {
      for (const people of [1, 5, 15, 36]) {
        const party = { ...base, people, environment, transport, budgetCents: people * 8000 }
        check(party, generatePlans(party))
      }
    }
  }
})

test('缓存流程：写失败不改原方案，换批归档旧票，空结果可再次编辑', async t => {
  const api = require('../services/party')
  const { startPoll, castVote, endPoll } = require('../services/polls')
  let snapshot
  let blocked = false
  global.wx = {
    getStorageInfoSync: () => ({ keys: snapshot ? ['partygo:v1'] : [] }),
    getStorageSync: () => structuredClone(snapshot),
    setStorageSync(key, value) {
      if (blocked) throw Error('storage full')
      snapshot = structuredClone(value)
    }
  }
  t.after(() => { delete global.wx })
  const id = await api.saveParty(form)
  const first = await api.getOverview(id)
  const chosen = first.plans[0]
  const rules = { deadlineAt: Date.now() + 60000, allowChange: true }
  await api.toggleSelection(id, chosen.id)
  await api.toggleSelection(id, first.plans[1].id)
  const poll = await startPoll(id, rules)
  await castVote(id, poll, chosen.id)
  await assert.rejects(api.saveParty({ ...form, title: '改名' }, id), { code: 'POLL_OPEN' })
  assert.ok((await api.getOverview(id)).plans.find(p => p.id === chosen.id).chosen)
  await endPoll(id, poll)
  blocked = true
  await assert.rejects(api.regenerate(id), { code: 'WRITE_FAILED' })
  assert.equal((await api.getOverview(id)).voteCount, 1)
  blocked = false
  await api.regenerate(id)
  const next = await api.getOverview(id)
  assert.ok(next.plans.some(p => !first.plans.some(old => old.combinationKey === p.combinationKey)))
  assert.equal(next.voteCount, 0)
  assert.equal(next.history[0].myPlanId, chosen.id)
  assert.equal(next.history[0].choices[0].route, chosen.route)
  await assert.rejects(castVote(id, poll, chosen.id), { code: 'STALE_POLL' })
  for (const plan of next.plans) if (!plan.checked) await api.toggleSelection(id, plan.id)
  const other = await startPoll(id, rules)
  await castVote(id, other, next.plans[0].id)
  assert.equal((await api.getOverview(id)).voteCount, 1)
  await endPoll(id, other)
  await api.saveParty({ ...form, people: '100' }, id)
  const empty = await api.getOverview(id)
  assert.deepEqual(empty.plans, [])
  assert.ok(empty.party.notice)
  assert.equal(empty.voteCount, 0)
  await api.saveParty(form, id)
  assert.equal((await api.getOverview(id)).plans.length, 3)
  assert.equal((await api.listMine()).length, 1)
})

test('只有一个可用场地时不靠换编号重新生成', () => {
  const original = run({}, ['B01'])
  const next = generatePlans(base, {
    venues: [lookup('B01')], previousKeys: original.plans.map(p => p.combinationKey)
  })
  assert.deepEqual(next, original)
})

test('同样的三站能顺路走完时，不选择来回折返的顺序', () => {
  const result = run({
    startTime: '14:00', endTime: '17:25', transport: '步行', preferences: ['KTV', '桌游', '休闲娱乐']
  }, ['B01', 'K01', 'L03'])
  const full = result.plans.find(plan => plan.activities.length === 3)
  assert.ok(full)
  // 棋盘桌在两个场地中间，绕过它再折回需要更长路程。
  assert.equal(full.activities[1].venueId, 'B01')
})

const scenarios = [
  ['A', 15, 100, '14:00', '22:00', ['美食', 'KTV', '桌游']],
  ['B', 2, 300, '10:00', '21:00', ['休闲娱乐', '电影', '美食']],
  ['C', 30, 30, '14:00', '17:00', ['户外运动']],
  ['D', 20, 10, '14:00', '22:00', ['KTV', '轰趴', '密室逃脱', '剧本杀']]
]

for (const [title, people, price, startTime, endTime, preferences] of scenarios) {
  test('场景 ' + title + ' · 原始单价、营业时间、交通、偏好与预算', t => {
    const party = validateForm({
      ...form, title, type: '朋友聚会', people: String(people), startTime, endTime,
      budgetType: 'perPerson', budget: String(price), preferences
    })
    const result = generatePlans(party)
    assert.equal(party.budgetCents, people * price * 100)
    check(party, result)
    const { plans, notice } = result
    t.diagnostic(plans.map(p => p.routeKey + ' ¥' + p.totalCents / 100 + ' ' + p.totalMinutes + '分钟').join('，') + ' ' + notice)
    const hits = (p, tag) => p.activities.some(a => lookup(a.venueId).tags.includes(tag))
    for (const plan of plans) {
      assert.equal(plan.totalMinutes, time(plan.endTime) - time(startTime))
      assert.equal(plan.foodCents + plan.entertainmentCents + plan.otherCents + plan.transportCents, plan.totalCents)
      for (const { transfer } of plan.activities.slice(1)) {
        const { mode, meters, costCents } = transfer
        const cars = Math.ceil(people / 4)
        const expected = {
          '步行': 0, '公交地铁': 300 * people,
          '打车': cars * (1200 + Math.ceil(Math.max(0, meters - 3000) / 1000) * 250),
          '自驾': cars * (500 + Math.ceil(meters / 1000) * 100)
        }
        assert.equal(costCents, expected[mode])
      }
    }
    assert.equal(plans.length, 3)
    if (title === 'A') {
      assert.ok(plans.some(p => hits(p, '美食') && hits(p, 'KTV')))
      assert.ok(plans.every(p => !hits(p, '桌游')))
      assert.match(notice, /桌游.*(容纳|人数)/)
    } else if (title === 'B') {
      assert.ok(plans.some(p => preferences.every(tag => hits(p, tag))))
    } else if (title === 'C') {
      assert.ok(plans.every(p => hits(p, '户外运动')))
      const outdoor = { ...party, environment: '室外' }
      const restricted = generatePlans(outdoor)
      assert.ok(restricted.plans.length)
      check(outdoor, restricted)
    } else {
      assert.ok(plans.every(p => preferences.every(tag => !hits(p, tag))))
      assert.ok(preferences.every(tag => notice.includes(tag)))
      assert.match(notice, /备选|替代/)
      // 表单偏好是软约束。另用现有测试入口把真实演示库限定在指定活动，验证硬约束无解。
      const venues = catalog.filter(v => preferences.some(tag => v.tags.includes(tag)))
      assert.ok(venues.some(v => v.maxPeople >= people))
      const strict = generatePlans(party, { venues })
      assert.deepEqual(strict.plans, [])
      assert.match(strict.notice, /预算/)
    }
  })
}
