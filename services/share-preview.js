const catalog = require('../mock/activities')
const { estimateTrips } = require('./transport')
const { calculateTotals } = require('./plan-summary')
const { minutes, yuan, localDate } = require('../utils/party-form')
const { fail } = require('../utils/errors')
const { MAX_PEOPLE } = require('../config/index')

// v1 分享只传演示场地、时段、人数和费用核对值。不要传本机 ID、用户输入或投票记录。
const modes = ['', '步行', '公交地铁', '打车', '自驾']
const venues = new Map(catalog.map(v => [v.id, v]))
const invalid = () => fail('SHARE_INVALID', '分享内容不完整或演示场地已更新，请让发起人重新分享')
const clock = n => ('0' + Math.floor(n / 60)).slice(-2) + ':' + ('0' + n % 60).slice(-2)

function shareMessage(snapshot, { plans, date, final }) {
  const labels = plans.map(plan => plan.label).join('、')
  const prompt = final ? '聚会行程已确定' : plans.length > 1
    ? labels + ' 选哪套？请在群里回复' : '看看方案 ' + labels + '，群里说说你的想法'
  // 显式指定封面，防止微信截取弹窗背后的私人备注、集合地点或投票状态。
  return { title: date + ' · ' + prompt, path: '/pages/share/share?s=' + snapshot, imageUrl: '/assets/icons/explore.png' }
}

function prepareShare({ party, plans, finalPlan, ballotPlans, poll }, { single, selectedOnly } = {}) {
  if (!party || party.terminal || !party.date) fail('SHARE_STATE', '当前聚会无法分享')
  const selected = plans.filter(p => p.checked)
  // 上一轮结束后可以重新勾选。自动弹窗只发送这次勾选的方案，常规入口仍可分享上一轮。
  if (selectedOnly && (selected.length < 2 || finalPlan || (poll && poll.open))) {
    fail('SHARE_SELECTION', '请重新勾选至少两套方案')
  }
  const list = selectedOnly ? selected : single ? [single] : finalPlan ? [finalPlan] :
    poll ? ballotPlans : selected.length ? selected : plans
  const kind = finalPlan && (!single || single.final) ? 'final' : 'options'
  const routes = list.map(plan => {
    const label = plan.title.charAt(0)
    const steps = plan.activities.map(a => [a.venueId, minutes(a.startTime),
      a.transfer ? modes.indexOf(a.transfer.mode) : 0].join('_'))
    return [label, plan.totalCents, ...steps].join('-')
  })
  const snapshot = ['v1', party.date, party.people, kind, ...routes].join('.')
  const preview = readPreview(snapshot)
  return {
    message: shareMessage(snapshot, preview),
    final: preview.final,
    date: preview.date,
    people: preview.people,
    options: preview.plans.map(({ label, perPerson, activities }) => ({
      label, perPerson, route: activities.map(a => a.name.replace(/^【演示】/, '')).join(' / ')
    }))
  }
}

function buildPreview(overview, single) {
  return prepareShare(overview, { single }).message.path
}

// 收件人没有发起人的缓存。只从公开演示库还原行程，外部参数绝不写入聚会或投票数据。
function readPreview(snapshot) {
  if (typeof snapshot !== 'string' || snapshot.length > 512 || !/^[A-Za-z0-9._-]+$/.test(snapshot)) invalid()
  const [version, date, count, kind, ...routes] = snapshot.split('.')
  if (version !== 'v1' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[1-9]\d{0,2}$/.test(count) ||
      !['options', 'final'].includes(kind) || !routes.length || routes.length > (kind === 'final' ? 1 : 3)) invalid()
  const [y, m, d] = date.split('-').map(Number)
  const people = Number(count)
  if (localDate(new Date(y, m - 1, d)) !== date || people > MAX_PEOPLE) invalid()
  const labels = new Set()
  const plans = routes.map(route => {
    const [label, expected, ...steps] = route.split('-')
    if (!/^[ABC]$/.test(label) || labels.has(label) || !steps.length || steps.length > 3) invalid()
    labels.add(label)
    // 行程内场地 ID 也是视图的列表键，外部链接不能重复使用同一站。
    const seen = new Set()
    let last
    let finish = 0
    const activities = steps.map(step => {
      if (!/^[A-Z]\d{2}_\d{1,4}_[0-4]$/.test(step)) invalid()
      const [id, start, code] = step.split('_')
      if (seen.has(id)) invalid()
      seen.add(id)
      const venue = venues.get(id)
      const begin = Number(start)
      const mode = modes[code]
      if (!venue || people < venue.minPeople || people > venue.maxPeople || !!last !== !!mode) invalid()
      const transfer = last ? estimateTrips(last, venue, { people, transport: mode })[0] : null
      if (begin < minutes(venue.opens) || begin < finish + (transfer ? transfer.durationMinutes : 0)) invalid()
      finish = begin + venue.durationMinutes
      if (finish > minutes(venue.closes)) invalid()
      last = venue
      const costCents = venue.priceCents * (venue.pricing === '人均' ? people : 1)
      return { id, name: venue.name, address: venue.address, type: venue.type,
        time: clock(begin) + '–' + clock(finish), durationMinutes: venue.durationMinutes,
        costCents, total: yuan(costCents), transfer: transfer && { ...transfer, total: yuan(transfer.costCents) } }
    })
    const totals = calculateTotals({ people, budgetCents: Number(expected) }, activities)
    if (String(totals.totalCents) !== expected) invalid()
    return { label, activities, total: yuan(totals.totalCents), perPerson: yuan(totals.perPersonCents) }
  })
  return { date, people, plans, final: kind === 'final' }
}

module.exports = { buildPreview, readPreview, prepareShare, shareMessage }
