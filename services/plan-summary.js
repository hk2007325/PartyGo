const { durationLabel, yuan, minutes } = require('../utils/party-form')
const { fail } = require('../utils/errors')
const catalog = require('../mock/activities')

// 老缓存没有保存标签，按场地编号补齐。新行程使用生成时的标签快照。
const venues = new Map(catalog.map(v => [v.id, v]))
const names = {
  '餐饮': '聚餐', 'KTV': '唱歌', '桌游': '桌游体验', '密室': '密室逃脱',
  '电影': '观影', '户外': '户外游玩', '运动': '运动体验', '休闲': '休闲体验',
  '剧本杀': '剧本推理', '轰趴': '主题派对', '展览': '参观展览'
}

function perPerson(cents, people) {
  return Math.round(cents / people)
}

// 统一以每站的全员费用和抵达该站的交通费为准。先按分相加，最后均摊，避免逐站舍入误差。
function calculateTotals(party, activities) {
  let foodCents = 0
  let entertainmentCents = 0
  let otherCents = 0
  let transportCents = 0
  let travelMinutes = 0
  let playMinutes = 0
  let waitMinutes = 0
  for (const step of activities) {
    if (step.type === '餐饮') foodCents += step.costCents
    else if (names[step.type]) entertainmentCents += step.costCents
    else otherCents += step.costCents
    if (step.transfer) {
      transportCents += step.transfer.costCents
      travelMinutes += step.transfer.durationMinutes
    }
    playMinutes += step.durationMinutes
    waitMinutes += step.waitMinutes || 0
  }
  const activityCents = foodCents + entertainmentCents + otherCents
  const totalCents = activityCents + transportCents
  return {
    foodCents, entertainmentCents, otherCents, transportCents, activityCents, totalCents,
    perPersonCents: perPerson(totalCents, party.people), remainingCents: party.budgetCents - totalCents,
    travelMinutes, playMinutes, waitMinutes, totalMinutes: playMinutes + travelMinutes + waitMinutes
  }
}

// 不再用今天的模拟场地价格重新定价。用生成时的路线和金额快照核对持久化的站点。
function checkedTotals(party, plan, steps) {
  const invalid = () => fail('INVALID_PLAN', '行程或费用记录不完整，无法核对原方案，请返回查看其他聚会')
  if (!steps.length || steps.some(step => !Number.isSafeInteger(step.costCents) || step.costCents < 0 ||
      !Number.isInteger(step.durationMinutes) || step.durationMinutes <= 0 ||
      (step.transfer && (!Number.isSafeInteger(step.transfer.costCents) || step.transfer.costCents < 0 ||
        !Number.isInteger(step.transfer.durationMinutes) || step.transfer.durationMinutes < 0)))) invalid()
  const totals = calculateTotals(party, steps)
  // 无结构化行程的旧版仅检查必需字段。
  if (!party.generation) return totals
  if (steps.map(a => a.venueId).join('>') !== plan.routeKey ||
      totals.totalCents !== plan.totalCents || totals.totalCents > party.budgetCents ||
      totals.totalMinutes !== plan.totalMinutes || totals.transportCents !== plan.transportCents) invalid()
  let cursor = minutes(party.startTime)
  steps.forEach((step, index) => {
    const trip = step.transfer
    if (step.order !== index + 1 || !!trip !== (index > 0) ||
        !Number.isInteger(step.waitMinutes) || step.waitMinutes < 0 ||
        step.costCents !== step.unitCents * (step.pricing === '人均' ? party.people : 1)) invalid()
    if (trip) {
      if (minutes(trip.startTime) !== cursor) invalid()
      cursor += trip.durationMinutes
      if (minutes(trip.endTime) !== cursor) invalid()
    }
    if (minutes(step.arrivalTime) !== cursor) invalid()
    cursor += step.waitMinutes
    if (minutes(step.startTime) !== cursor || cursor < minutes(step.opens)) invalid()
    cursor += step.durationMinutes
    if (minutes(step.endTime) !== cursor || cursor > minutes(step.closes)) invalid()
  })
  const end = minutes(party.endTime)
  if (cursor !== minutes(plan.endTime) || cursor > end || plan.freeMinutes !== end - cursor) invalid()
  return totals
}

function describePlan(party, plan, steps) {
  const totals = checkedTotals(party, plan, steps)
  const tags = new Set()
  const activities = steps.map((step, index) => {
    const venue = venues.get(step.venueId)
    for (const tag of step.tags || (venue && venue.tags) || []) tags.add(tag)
    // 缓存中的 transfer 是本站入程，时间轴按上一站的出程展示，仅计费一次。
    const next = steps[index + 1]
    const transfer = next && next.transfer
    return {
      ...step,
      activityName: step.activityName || names[step.type] || step.title,
      venueName: step.venueName || (step.venueId ? step.title : step.venue),
      address: step.venueId ? step.venue : '',
      cost: yuan(step.costCents), perPerson: yuan(perPerson(step.costCents, party.people)),
      outgoing: transfer ? { ...transfer, cost: yuan(transfer.costCents), to: next.venueName || next.title } : null
    }
  })
  const preferences = (party.preferences || []).filter(p => p !== '不限')
  const hits = preferences.filter(p => tags.has(p))
  const match = !preferences.length ? '不限' : !tags.size ? '暂无数据' : hits.length + '/' + preferences.length
  return {
    ...plan, ...totals, activities, match, matchedNames: hits.join('、'),
    total: yuan(totals.totalCents), perPerson: yuan(totals.perPersonCents),
    remaining: yuan(totals.remainingCents), transportCost: yuan(totals.transportCents),
    activityCost: yuan(totals.activityCents), duration: durationLabel(totals.totalMinutes),
    route: activities.map(a => a.title).join(' → '),
    combination: activities.map(a => a.activityName).join(' → '),
    costs: [
      { label: '餐饮费用', value: yuan(totals.foodCents) },
      { label: '娱乐费用', value: yuan(totals.entertainmentCents) },
      { label: '交通费用', value: yuan(totals.transportCents) },
      { label: '其他费用', value: yuan(totals.otherCents) }
    ]
  }
}

module.exports = { calculateTotals, checkedTotals, describePlan }
