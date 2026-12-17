const { transition, terminal, endTimeOf, validParty } = require('./party-state')

// 标题会在不同批次重复使用，保留当时的场地顺序，防止历史结果随换批变化。
function choiceSnapshot(data, plan) {
  const route = data.activities.filter(a => a.planId === plan.id)
    .sort((a, b) => a.order - b.order).map(a => a.title).join(' → ')
  return { id: plan.id, title: plan.title, route }
}

// 将旧缓存中已有的投票范围和有效票归入第一轮，不给历史投票编造截止时间。
function migratePolls(data) {
  data.polls = []
  for (const party of data.parties) {
    if (!validParty(party) || (party.ballotIds && !Array.isArray(party.ballotIds))) continue
    const votes = data.votes.filter(v => v.partyId === party.id && v.status === 'active')
    const choices = data.plans.filter(p => p.partyId === party.id && p.status === 'candidate' &&
      (party.ballotIds ? party.ballotIds.includes(p.id) : votes.length > 0))
      .map(p => choiceSnapshot(data, p))
    delete party.ballotIds
    party.currentPollId = null
    if (!choices.length) {
      if (!terminal(party) && !party.selectedPlanId) party.status = 'planning'
      continue
    }
    const locked = !!party.selectedPlanId
    const status = locked ? 'locked' : terminal(party) || choices.length < 2 ? 'closed' : 'open'
    const id = 'legacy_' + party.id
    data.polls.push({
      id, partyId: party.id, ownerId: party.ownerId, round: 1, choices,
      expected: party.people, deadlineAt: null, allowChange: true, status,
      createdAt: party.createdAt, updatedAt: party.updatedAt, legacy: true,
      closedAt: status === 'open' ? null : party.updatedAt,
      selectedPlanId: party.selectedPlanId || null
    })
    for (const vote of votes) vote.pollId = id
    party.currentPollId = id
    if (!terminal(party)) party.status = locked ? 'confirmed' : status === 'open' ? 'voting' : 'pending'
  }
}

function closePoll(party, poll, time, reason) {
  if (!terminal(party)) {
    const next = reason === 'cancelled' ? 'cancelled' : reason === 'partyEnded' ? 'ended' : 'pending'
    transition(party, next, time)
  }
  poll.status = 'closed'
  poll.closedAt = time
  poll.closeReason = reason
  poll.updatedAt = time
}

// 本机没有后台定时任务。每次读写前结算已过期的轮次，重启后也不能继续投票。
function settlePolls(data, now) {
  let changed = false
  if (data.polls === undefined) {
    migratePolls(data)
    changed = true
  }
  const polls = new Map(data.polls.map(p => [p.id, p]))
  for (const party of data.parties) {
    if (!validParty(party)) continue
    const poll = polls.get(party.currentPollId)
    if (poll && poll.partyId !== party.id) continue
    // 旧版本的 ended 仅指一轮投票已结束。迁移只执行一次，避免重启时恢复真正的终态。
    if (!data.partyStateVersion && party.status === 'ended' && poll && poll.status === 'closed' &&
        !party.endedAt && !party.selectedPlanId && !['partyEnded', 'cancelled'].includes(poll.closeReason)) {
      party.status = 'pending'
    }
    const end = endTimeOf(party)
    if (terminal(party)) {
      if (poll && poll.status === 'open') {
        closePoll(party, poll, party.updatedAt || now, party.status === 'ended' ? 'partyEnded' : 'cancelled')
        changed = true
      }
      continue
    }
    if (party.status === 'voting' && poll && poll.status === 'open' &&
        poll.deadlineAt !== null && poll.deadlineAt <= now && (!end || poll.deadlineAt < end)) {
      closePoll(party, poll, poll.deadlineAt, 'deadline')
      changed = true
    }
    if (end !== null && end <= now) {
      if (poll && poll.status === 'open') closePoll(party, poll, end, 'partyEnded')
      else transition(party, 'ended', end)
      party.endedAt = end
      changed = true
    }
  }
  if (!data.partyStateVersion) {
    data.partyStateVersion = 2
    changed = true
  }
  return changed
}

module.exports = { settlePolls, closePoll, choiceSnapshot }
