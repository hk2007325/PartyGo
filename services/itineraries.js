const { minutes } = require('../utils/party-form')
const { estimateTrips } = require('./transport')

const MEALS = [[690, 810], [1050, 1170]] // 11:30–13:30、17:30–19:30
const overlap = (a, b, c, d) => Math.min(b, d) - Math.max(a, c)

function filterVenues(catalog, party, start, end) {
  let venues = catalog.filter(v => v.city === party.city && v.district === party.district)
  if (!venues.length) return { reason: '该区域没有演示场地，请改选深圳市南山区。' }
  venues = venues.filter(v => party.people >= v.minPeople && party.people <= v.maxPeople)
  if (!venues.length) return { reason: '没有场地能容纳当前人数，请调整人数或分组。' }
  venues = venues.filter(v => party.environment === '不限' || v.environment === party.environment)
  if (!venues.length) return { reason: '当前人数没有符合环境要求的场地，请将环境改为不限。' }
  venues = venues.map(v => ({
    ...v, open: minutes(v.opens), close: minutes(v.closes),
    cost: v.priceCents * (v.pricing === '人均' ? party.people : 1),
    matches: party.preferences.filter(p => p !== '不限' && v.tags.includes(p))
  })).filter(v => Math.max(start, v.open) + v.durationMinutes <= Math.min(end, v.close))
  if (!venues.length) return { reason: '营业时间内放不下完整活动，请延长时段或改到白天。' }
  venues = venues.filter(v => v.cost <= party.budgetCents)
  if (!venues.length) return { reason: '可用场地的费用都超过总预算，请提高预算或放宽环境要求。' }
  return { venues }
}

// 最多三站，不重复同类活动。每个前缀本身也是一套可选行程，短时段可以只安排一站。
function enumerate(venues, party, start, end, offer, fixedRoute = null) {
  // 换项目时只有目标站是空位，其他站固定场地和顺序，交通与营业时间仍按整条路线计算。
  const slots = fixedRoute && fixedRoute.map(id => id ? venues.filter(v => v.id === id) : venues)
  const limitStops = slots ? slots.length : 3
  const meals = MEALS.filter(([a, b]) => overlap(start, end, a, b) >= 30)
  const routes = new Map()
  const path = []
  function visit(lastEnd, total, travel, wait, meters, meal) {
    const last = path[path.length - 1]
    for (const venue of slots ? slots[path.length] : venues) {
      if (total + venue.cost > party.budgetCents || path.some(s => s.venue.type === venue.type)) continue
      let ways = [null]
      if (last) {
        const key = last.venue.id + ':' + venue.id
        if (!routes.has(key)) routes.set(key, estimateTrips(last.venue, venue, party))
        ways = routes.get(key)
      }

      for (const trip of ways) {
        const cost = total + venue.cost + (trip ? trip.costCents : 0)
        if (cost > party.budgetCents) continue
        const transit = trip ? trip.durationMinutes : 0
        const arrival = lastEnd + transit
        const earliest = Math.max(venue.open, arrival)
        const limit = Math.min(end, venue.close)
        if (earliest + venue.durationMinutes > limit) continue

        // 保留最早可行的开始时间，并尝试将餐饮推到饭点，所有等候时间都计入行程。
        const dining = venue.type === '餐饮'
        const starts = [earliest]
        if (dining) {
          for (const [from] of meals) {
            if (from > earliest && from + venue.durationMinutes <= limit) starts.push(from)
          }
        }
        for (const begin of starts) {
          const finish = begin + venue.durationMinutes
          const hasMeal = meal || (dining && meals.some(([a, b]) => overlap(begin, finish, a, b) >= 30))
          const waiting = wait + begin - arrival
          const distance = meters + (trip ? trip.meters : 0)
          path.push({ venue, trip, arrival, begin, finish })
          offer(path, cost, travel + transit, waiting, distance, hasMeal)
          if (path.length < limitStops && finish < end) {
            visit(finish, cost, travel + transit, waiting, distance, hasMeal)
          }
          path.pop()
        }
      }
    }
  }
  visit(start, 0, 0, 0, 0, false)
  return meals.length > 0
}

module.exports = { filterVenues, enumerate }
