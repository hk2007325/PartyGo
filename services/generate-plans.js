const catalog = require('../mock/activities')
const { TRANSPORT, ENVIRONMENTS } = require('../config/party-options')
const { minutes, calculateDuration } = require('../utils/party-form')
const { fail } = require('../utils/errors')
const { filterVenues, enumerate } = require('./itineraries')
const { distanceMeters } = require('./transport')
const { calculateTotals } = require('./plan-summary')

const STYLES = [
  ['A · 经济实惠型', '优先控制总开支和转场成本'],
  ['B · 娱乐丰富型', '优先组合多类活动和互动项目'],
  ['C · 休闲体验型', '偏向轻松体验，减少奔波']
]
const SOCIAL = ['KTV', '桌游', '剧本杀', '密室', '运动', '轰趴']
const RELAXED = ['休闲', '电影', '展览', '户外']

function clock(value) {
  return ('0' + Math.floor(value / 60)).slice(-2) + ':' + ('0' + value % 60).slice(-2)
}

// 按类别组合分组，每组只留各方向的最佳路线及换一批时的备选，不缓存整个搜索树。
function ranker(party, duration, previousKeys, byVenue = false) {
  const manual = byVenue || !!(party.venueIds && party.venueIds.length)
  const groups = new Map()
  const recent = new Set(previousKeys)
  // 同一路线会因交通方式和等候产生多个变体。只复用本次搜索中与时间、价格无关的部分。
  // 按站点顺序缓存，保留偏好和理由的展示顺序。限制条数，避免保留整个搜索树。
  const routes = new Map()
  function routeInfo(path) {
    let route = path[0].venue.id
    for (let i = 1; i < path.length; i++) route += '>' + path[i].venue.id
    if (routes.has(route)) return routes.get(route)
    const venues = path.map(step => step.venue)
    const types = venues.map(v => v.type).sort()
    const ids = venues.map(v => v.id).sort()
    const key = ids.join('|')
    const matches = new Set()
    let play = 0
    let scene = false
    for (const v of venues) {
      play += v.durationMinutes
      if (v.tags.includes(party.type)) scene = true
      for (const tag of v.matches) matches.add(tag)
    }
    const info = {
      ids, types, key, group: manual ? key : types.join('|'), repeat: recent.has(key),
      matches: Array.from(matches), scene, fill: play / duration,
      social: types.filter(t => SOCIAL.includes(t)).length,
      relaxed: types.some(t => RELAXED.includes(t)),
      direct: venues.length === 3 ? distanceMeters(venues[0], venues[2]) : null
    }
    if (routes.size >= 256) routes.clear()
    routes.set(route, info)
    return info
  }

  function offer(path, total, travel, wait, meters, meal) {
    const { ids, types, key, group, repeat, matches, scene, fill, social, relaxed, direct } = routeInfo(path)
    // 偏好按命中的不同标签计分。总路程、回折、等候都扣分，避免绕远堆项目。
    const base = matches.length * 75 + (meal ? 85 : 0) + (scene ? 9 : 0) -
      travel * 0.65 - wait * 0.3 - Math.max(0, wait - 45) * 0.55 -
      meters / 400 - Math.max(0, meters - (direct === null ? meters : direct)) / 220
    const spend = total / Math.max(1, party.budgetCents)
    const scores = [
      base + fill * 38 + Math.min(2, path.length) * 18 - spend * 78 - total / party.people / 250,
      base + fill * 40 + path.length * 23 + social * 23,
      base + fill * 48 + (relaxed ? 70 : 0) -
        travel * 0.7 - (path.length === 3 ? 40 : 0)
    ]
    if (!groups.has(group)) groups.set(group, [])
    const best = groups.get(group)
    for (let style = 0; style < 3; style++) {
      const slot = style * 2 + Number(repeat)
      if (best[slot] && best[slot].score >= scores[style]) continue
      best[slot] = {
        group, ids, types, key, path: path.slice(), total, travel, meal,
        matches, scene, score: scores[style], repeat
      }
    }
  }

  function select() {
    const selected = []
    for (let style = 0; style < 3; style++) {
      let winner = null
      let highest = -Infinity
      for (const [group, best] of groups) {
        // 同一批始终不重复相同的场地集合。
        if (selected.some(s => s.group === group)) continue
        for (const option of best.slice(style * 2, style * 2 + 2)) {
          if (!option) continue
          let similarity = 0
          for (const chosen of selected) {
            const common = option.ids.filter(id => chosen.ids.includes(id)).length
            const sameTypes = option.types.filter(t => chosen.types.includes(t)).length
            similarity = Math.max(similarity, common * 25 + sameTypes * 9)
          }
          const score = option.score - similarity - (option.repeat ? 55 : 0)
          if (score > highest) {
            highest = score
            winner = option
          }
        }
      }
      if (!winner) break
      selected.push(winner)
    }
    // 若降权后仍全是旧组合，优先替换损失最小的一套。确无新组合时由调用方提示。
    if (selected.every(s => s.repeat)) {
      let swap = null
      selected.forEach((old, index) => {
        for (const [group, best] of groups) {
          const fresh = best[index * 2]
          if (!fresh || selected.some(s => s !== old && s.group === group)) continue
          const loss = old.score - fresh.score
          if (!swap || loss < swap.loss) swap = { index, fresh, loss }
        }
      })
      if (swap) selected[swap.index] = swap.fresh
    }
    return selected
  }
  // 单站替换不使用换批降权，每个不同场地保留原方案方向下评分最高的完整行程。
  function alternatives(style) {
    return Array.from(groups.values(), best => best[style * 2])
  }
  return { offer, select, alternatives }
}

function buildPlan(option, style, party, start, end) {
  let cursor = start
  const activities = option.path.map(({ venue, trip, begin, arrival, finish }, index) => {
    const transfer = trip ? { ...trip, startTime: clock(cursor), endTime: clock(arrival) } : null
    cursor = finish
    return {
      order: index + 1, venueId: venue.id, title: venue.name, venue: venue.address,
      venueName: venue.name, tags: venue.tags.slice(),
      type: venue.type, pricing: venue.pricing, unitCents: venue.priceCents, costCents: venue.cost,
      startTime: clock(begin), endTime: clock(finish), arrivalTime: clock(arrival), durationMinutes: venue.durationMinutes,
      opens: venue.opens, closes: venue.closes, waitMinutes: begin - arrival, transfer
    }
  })
  const reasons = []
  if (option.matches.length) reasons.push('符合偏好：' + option.matches.join('、'))
  if (option.meal) reasons.push('饭点安排了用餐')
  if (option.scene) reasons.push('有适合' + party.type + '的场地')
  reasons.push(activities.length === 1 ? '单场地，无需转场' :
    activities.length + ' 类活动，转场共 ' + option.travel + ' 分钟')
  return {
    title: STYLES[style][0], feature: STYLES[style][1], reason: reasons.join('；'),
    combinationKey: option.key, routeKey: activities.map(a => a.venueId).join('>'),
    startTime: party.startTime, endTime: clock(cursor), freeMinutes: end - cursor,
    ...calculateTotals(party, activities), activities
  }
}

// 接受已校验的 Party。返回纯业务对象，由聚会服务分配记录 ID 并持久化。
function generatePlans(party, { previousKeys = [], venues = catalog } = {}) {
  if (!Number.isInteger(party.people) || party.people <= 0 ||
      !Number.isSafeInteger(party.budgetCents) || party.budgetCents < 0 ||
      !Array.isArray(party.preferences) || !ENVIRONMENTS.includes(party.environment) ||
      !TRANSPORT.includes(party.transport)) {
    fail('PARTY_FIELDS', '请先补全人数、预算、偏好和出行信息')
  }
  const duration = calculateDuration(party.startTime, party.endTime)
  const start = minutes(party.startTime)
  const end = minutes(party.endTime)
  const chosen = party.venueIds || []
  if (!Array.isArray(chosen)) fail('VENUES', '请重新选择具体活动')
  if (chosen.length) venues = venues.filter(v => chosen.includes(v.id))
  const filtered = filterVenues(venues, party, start, end)
  if (chosen.length && (filtered.reason || filtered.venues.length !== chosen.length)) {
    fail('VENUES', '所选场地已不符合聚会条件，请返回重新挑选活动')
  }
  if (filtered.reason) return { plans: [], notice: filtered.reason }
  const ranking = ranker(party, duration, previousKeys)
  const mealTime = enumerate(filtered.venues, party, start, end, ranking.offer)
  const selected = ranking.select()
  const plans = selected.map((option, style) => buildPlan(option, style, party, start, end))
  const notices = []
  if (chosen.length) {
    const skipped = venues.filter(v => !selected.some(s => s.ids.includes(v.id)))
    if (skipped.length) notices.push('本批没有安排' + skipped.map(v => v.name).join('、') + '，可重新生成或减少候选活动。')
    if (plans.length < 3) notices.push('按已选活动可生成 ' + plans.length + ' 套方案。想要更多选择，可以返回多挑几个场地。')
  } else if (plans.length < 3) {
    notices.push('当前时段、人数和预算下只有 ' + filtered.venues.length + ' 个可用场地，计入转场后仅有 ' +
      plans.length + ' 种不同类别组合。可延长时段、提高预算或放宽环境限制。')
  }
  if (mealTime && !selected.some(s => s.meal)) notices.push('饭点未排入用餐，请另留用餐时间。')
  const preferences = party.preferences.filter(p => p !== '不限')
  const missed = preferences.filter(p => !selected.some(s => s.matches.includes(p)))
  if (missed.length && chosen.length) {
    notices.push('本批按手选活动生成，未覆盖偏好中的' + missed.join('、') + '。')
  } else if (missed.length) {
    // 偏好允许回退。用与推荐相同的筛选条件说明原因，避免把人数限制误报成预算不足。
    if (missed.length === preferences.length) notices.push('没有匹配所选偏好的方案，以下仅为其他活动备选。')
    const reasons = new Map()
    for (const tag of missed) {
      const choices = venues.filter(v => v.tags.includes(tag) && v.city === party.city && v.district === party.district)
      const reason = choices.length ? filterVenues(choices, party, start, end).reason ||
        '本批未选入，可尝试重新生成。' : '本区没有对应的演示场地。'
      if (!reasons.has(reason)) reasons.set(reason, [])
      reasons.get(reason).push(tag)
    }
    for (const [reason, tags] of reasons) notices.push(tags.join('、') + '未覆盖，' + reason)
  }
  return { plans, notice: notices.join(' ') }
}

function replacementPlans(party, plan, steps, index, otherPlans) {
  const style = STYLES.findIndex(([title]) => title === plan.title)
  if (style < 0 || !steps[index] || steps.length > 3) fail('INVALID_PLAN', '请先重新生成方案')
  const start = minutes(party.startTime)
  const end = minutes(party.endTime)
  // 手动更换只作用于当前行程，原创建表单和其他方案保持不变。
  const { venues } = filterVenues(catalog, party, start, end)
  if (!venues) return []
  const route = steps.map((step, i) => i === index ? null : step.venueId)
  const excluded = new Set(otherPlans.map(p => p.combinationKey))
  const ranking = ranker(party, end - start, [], true)
  enumerate(venues, party, start, end, (path, ...metrics) => {
    if (path.length !== route.length || path[index].venue.id === steps[index].venueId) return
    ranking.offer(path, ...metrics)
  }, route)

  const sameType = option => option.path[index].venue.type === steps[index].type
  return ranking.alternatives(style)
    .filter(option => !excluded.has(option.key))
    .sort((a, b) => Number(sameType(b)) - Number(sameType(a)) || b.score - a.score)
    .map(option => buildPlan(option, style, party, start, end))
}

module.exports = { generatePlans, replacementPlans }
