// 南山小范围的平面近似，直线距离乘模拟绕行系数。下列时间和价格都不是实时路况或报价。
function distanceMeters(from, to) {
  const dx = (from.longitude - to.longitude) * 103000
  const dy = (from.latitude - to.latitude) * 111000
  return Math.ceil(Math.sqrt(dx * dx + dy * dy) * 1.25)
}

function estimateTrips(from, to, party) {
  const meters = distanceMeters(from, to)
  const cars = Math.ceil(party.people / 4)
  const rates = {
    '步行': [75, 0, 0],
    '公交地铁': [330, 8, 300 * party.people],
    '打车': [430, 5, cars * (1200 + Math.ceil(Math.max(0, meters - 3000) / 1000) * 250)],
    '自驾': [400, 8, cars * (500 + Math.ceil(meters / 1000) * 100)]
  }
  function estimate(mode) {
    const [speed, overhead, costCents] = rates[mode]
    return {
      mode, meters, costCents, durationMinutes: overhead + Math.max(1, Math.ceil(meters / speed))
    }
  }
  if (party.transport !== '不限') return [estimate(party.transport)]

  // 不限时同时考虑省时和省钱的走法，排除既不快也不便宜的选项。
  const trips = Object.keys(rates).map(estimate).sort((a, b) =>
    a.costCents - b.costCents || a.durationMinutes - b.durationMinutes)
  return trips.filter((trip, index) => trips.slice(0, index).every(t => t.durationMinutes > trip.durationMinutes))
}

module.exports = { distanceMeters, estimateTrips }
