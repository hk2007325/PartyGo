const venues = require('../mock/activities')
const { filterVenues } = require('./itineraries')
const { validateForm, minutes, yuan } = require('../utils/party-form')
const { MAX_PEOPLE } = require('../config/index')

const groups = [
  ['休闲娱乐', ['休闲', '桌游', '剧本杀', '密室']],
  ['运动健身', ['运动']],
  ['美食聚餐', ['餐饮']],
  ['唱歌派对', ['KTV', '轰趴']],
  ['电影展览', ['电影', '展览']],
  ['户外游玩', ['户外']]
]

// 第一步只传大类，进入具体分类后才取项目。未填写人数时，包场价不做均摊。
function listCategories(ids) {
  return groups.map(([name, types]) => ({
    name, count: venues.filter(v => types.includes(v.type) && ids.includes(v.id)).length
  }))
}

function activityView(v, form) {
  const people = Number(form.people)
  const known = Number.isInteger(people) && people > 0 && people <= MAX_PEOPLE
  const cost = v.pricing === '包场' ? v.priceCents : people * v.priceCents
  return {
    id: v.id, name: v.name, type: v.type, address: v.address, environment: v.environment,
    minutes: v.durationMinutes, opens: v.opens, closes: v.closes,
    minPeople: v.minPeople, maxPeople: v.maxPeople, pricing: v.pricing,
    price: yuan(v.priceCents), selected: form.venueIds.includes(v.id),
    perPerson: known ? yuan(Math.round(cost / people)) : '', total: known ? yuan(cost) : ''
  }
}

function listActivities(name, form) {
  const group = groups.find(([key]) => key === name)
  return group ? venues.filter(v => group[1].includes(v.type)).map(v => activityView(v, form)) : []
}

function selectedActivities(form) {
  return form.venueIds.map(id => {
    const venue = venues.find(v => v.id === id)
    return venue ? activityView(venue, form) : { id, name: '已失效的活动' }
  })
}

// 先只匹配单个活动，点击生成后再把交通、等候、营业时间一起纳入组合计算。
function matchActivities(form) {
  const party = validateForm(form)
  const result = filterVenues(venues, party, minutes(party.startTime), minutes(party.endTime))
  const options = (result.venues || []).map(v => ({
    ...activityView(v, form), preferred: !!v.matches.length
  })).sort((a, b) => Number(b.preferred) - Number(a.preferred) || Number(a.total) - Number(b.total))
  const categories = groups.map(([name, types]) => ({
    name, items: options.filter(v => types.includes(v.type))
  })).filter(group => group.items.length)
  const selected = options.filter(v => party.venueIds.includes(v.id)).map(v => v.id)
  // 条件后填，发现冲突时保留原选择，交给用户决定修改条件或移除项目。
  const conflicts = party.venueIds.filter(id => !selected.includes(id)).map(id => {
    const v = venues.find(item => item.id === id)
    if (!v) return { id, name: '已失效的活动', reason: '请重新选择' }
    const { reason } = filterVenues([v], party, minutes(party.startTime), minutes(party.endTime))
    return { id, name: v.name, reason }
  })
  return {
    categories, selected, conflicts, reason: result.reason || ''
  }
}

// 草稿还没有固定的行程顺序，先按单站约束筛选，生成方案时再核对全程。
function draftAlternatives(form, id) {
  if (!form.venueIds.includes(id)) return []
  const current = venues.find(v => v.id === id)
  const choices = matchActivities(form).categories.reduce((all, group) => all.concat(group.items), [])
  const same = item => current && item.type === current.type
  return choices.filter(item => !item.selected)
    .sort((a, b) => Number(!!same(b)) - Number(!!same(a)) ||
      Number(b.preferred) - Number(a.preferred) || Number(a.total) - Number(b.total))
}

module.exports = { listCategories, listActivities, selectedActivities, matchActivities, draftAlternatives }
