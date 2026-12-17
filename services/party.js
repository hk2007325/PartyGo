const storage = require('./storage')
const { describePlan } = require('./plan-summary')
const { createParty, createPlan, createActivity } = require('./models')
const { generatePlans } = require('./generate-plans')
const { currentUser, identityView } = require('./identity')
const { visibleParty, ownedParty, candidates, pollView } = require('./polls')
const { transition, requireEditable, stateView } = require('./party-state')
const { loadForm, saveDraft, writableKey } = require('./drafts')
const { listMine } = require('./records')
const { fail } = require('../utils/errors')
const { validateForm, durationLabel, yuan } = require('../utils/party-form')

function editableParty(data, id) {
  const party = ownedParty(data, id)
  requireEditable(party)
  return party
}

function toggleSelection(id, planId) {
  return storage.update(data => {
    const party = editableParty(data, id)
    const ids = candidates(data, id).map(plan => plan.id)
    if (!ids.includes(planId)) fail('INVALID_PLAN', '方案已更新，请重新选择')
    const selection = new Set(party.shortlistIds || [])
    if (selection.has(planId)) selection.delete(planId)
    else selection.add(planId)
    party.shortlistIds = ids.filter(key => selection.has(key))
    party.updatedAt = Date.now()
  })
}

// 已结束的投票由轮次快照保留，不把旧票带到重新生成的方案中。
function storeRecommendations(data, party, result) {
  requireEditable(party)
  const old = candidates(data, party.id)
  const retained = new Set()
  const next = []
  const steps = []
  for (const { activities, ...fields } of result.plans) {
    const same = old.find(p => p.routeKey && p.routeKey === fields.routeKey)
    const plan = same ? { ...same, ...fields, updatedAt: Date.now() } : createPlan(party.id, fields)
    retained.add(plan.id)
    next.push(plan)
    for (const activity of activities) steps.push(createActivity(plan.id, activity))
  }

  const replaced = new Set(old.map(plan => plan.id))
  for (const plan of old) {
    if (retained.has(plan.id) || !data.votes.some(v => v.planId === plan.id)) continue
    plan.status = 'archived'
    plan.updatedAt = Date.now()
    replaced.delete(plan.id)
  }
  data.plans = data.plans.filter(p => !replaced.has(p.id)).concat(next)
  data.activities = data.activities.filter(a => !replaced.has(a.planId)).concat(steps)
  // 换批只保留仍然存在的 ID，不能按列表位置把勾选转移给新路线。
  party.shortlistIds = (party.shortlistIds || []).filter(id => retained.has(id))
  party.currentPollId = null
  transition(party, 'planning')
  party.notice = result.notice
  party.generation = (party.generation || 0) + 1
}

async function saveParty(input, id = '', actor, draftId = '') {
  const fields = validateForm(input)
  const snapshot = await storage.read()
  const userId = currentUser(snapshot).id
  if (actor && actor !== userId) fail('SESSION', '身份已切换，请重新打开创建页')
  const original = id ? editableParty(snapshot, id) : null
  const proposed = original ? { ...original, ...fields } : createParty(userId, fields)
  const result = await generatePlans(proposed)
  return storage.update(data => {
    if (userId !== currentUser(data).id) fail('SESSION', '身份已切换，请重新打开创建页')
    const key = writableKey(data, id, userId, draftId)
    let party = proposed
    if (original) {
      party = editableParty(data, id)
      if (party.generation !== original.generation) fail('STALE', '聚会已更新，请重新打开后修改')
      Object.assign(party, fields)
    } else {
      if (data.parties.some(p => p.id === party.id)) fail('ID', '编号冲突，请重新提交')
      data.parties.unshift(party)
    }
    storeRecommendations(data, party, result)
    if (data.drafts) delete data.drafts[key]
    return party.id
  })
}

async function regenerate(partyId) {
  const snapshot = await storage.read()
  const party = editableParty(snapshot, partyId)
  if (!party.date) fail('LEGACY', '请先修改聚会信息，补齐地区和时间')
  const previousKeys = candidates(snapshot, partyId).map(p => p.combinationKey)
  const result = await generatePlans(party, { previousKeys })
  // 仅调整顺序、方向或编号不算新组合。找不到替代时保持原票数和行程。
  if (result.plans.length === previousKeys.length &&
      result.plans.every(p => previousKeys.includes(p.combinationKey))) {
    return '没有其他符合条件的组合，已保留当前结果。可调整时段或预算。'
  }
  return storage.update(data => {
    const current = editableParty(data, partyId)
    if (party.generation !== current.generation) fail('STALE', '方案已经更新，请返回重新查看')
    storeRecommendations(data, current, result)
    return '已重新生成方案'
  })
}

function summary(party) {
  const result = { ...party, budget: yuan(party.budgetCents) }
  if (party.date) {
    result.timeText = party.date + ' ' + party.startTime + '–' + party.endTime +
      ' · ' + durationLabel(party.durationMinutes)
    result.preference = party.preferences.join('、')
    result.perPerson = yuan(party.perPersonCents)
  }
  return result
}

async function getOverview(partyId) {
  const data = await storage.read()
  const party = visibleParty(data, partyId)
  const viewer = identityView(data, party.ownerId)
  const { poll, history } = pollView(data, party, viewer.userId)
  const legacyChoice = data.votes.filter(v => v.partyId === partyId && !v.pollId &&
    v.userId === viewer.userId && v.status === 'archived').pop()
  const previousChoice = legacyChoice ? legacyChoice.route || data.activities
    .filter(a => a.planId === legacyChoice.planId).sort((a, b) => a.order - b.order)
    .map(a => a.title).join(' → ') : ''
  const state = stateView(party, data.polls.find(p => p.id === party.currentPollId))
  const canEdit = viewer.isOwner && state.editable
  const selected = party.shortlistIds || []
  const plans = candidates(data, partyId).map(plan => {
    const choice = poll && poll.choices.find(c => c.id === plan.id)
    const steps = data.activities.filter(a => a.planId === plan.id).sort((a, b) => a.order - b.order)
    return {
      ...describePlan(party, plan, steps),
      checked: selected.includes(plan.id),
      inBallot: !!choice, final: party.selectedPlanId === plan.id,
      canConfirm: canEdit && (!poll || !!choice),
      count: choice ? choice.count : 0, percent: choice ? choice.percent : 0,
      leading: !!poll && poll.leaders.includes(plan.id),
      chosen: !!poll && poll.myPlanId === plan.id
    }
  })
  const checked = plans.filter(p => p.checked)
  const comparison = (checked.length >= 2 ? checked : plans).map(p => ({
    id: p.id, title: p.title, total: p.total, perPerson: p.perPerson, remaining: p.remaining,
    count: p.activities.length, travel: p.travelMinutes, play: p.playMinutes,
    duration: p.totalMinutes, match: p.match, matchedNames: p.matchedNames
  }))
  return {
    party: { ...summary(party), ...state }, plans, viewer, canEdit, poll, history, previousChoice,
    voteCount: poll ? poll.total : 0, ballotPlans: plans.filter(p => p.inBallot),
    comparison, checkedCount: checked.length,
    finalPlan: plans.find(p => p.final) || null
  }
}

module.exports = { saveParty, regenerate, loadForm, saveDraft, listMine, getOverview, toggleSelection }
