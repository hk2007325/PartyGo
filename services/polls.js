const storage = require('./storage')
const { createPoll, createVote } = require('./models')
const { currentUser, partyAccess } = require('./identity')
const { closePoll, choiceSnapshot } = require('./poll-state')
const { checkedTotals } = require('./plan-summary')
const { fail } = require('../utils/errors')
const { localDate } = require('../utils/party-form')

const { transition, requireActive, requireEditable, requireUnlocked, validParty, matchesPoll, completeBallot } = require('./party-state')

function findParty(data, id) {
  const party = data.parties.find(p => p.id === id)
  if (!party) fail('NO_PARTY', '本机找不到该聚会，请从我的聚会重新进入')
  if (!validParty(party) || !matchesPoll(party, currentPoll(data, party))) fail('INVALID_PARTY', '该聚会记录异常，请返回查看其他聚会')
  return party
}

function ownedParty(data, id) {
  const party = findParty(data, id)
  if (party.ownerId !== currentUser(data).id) fail('OWNER', '只有聚会发起人可以执行此操作')
  return party
}

function visibleParty(data, id) {
  const party = findParty(data, id)
  if (!partyAccess(data, currentUser(data).id).visible(party)) {
    fail('NO_PARTY', '当前身份无法查看这场聚会，请返回我的聚会')
  }
  return party
}

function candidates(data, id) {
  return data.plans.filter(p => p.partyId === id && p.status === 'candidate')
}

function checkCandidate(data, party, plan) {
  const steps = data.activities.filter(a => a.planId === plan.id).sort((a, b) => a.order - b.order)
  checkedTotals(party, plan, steps)
}

function currentPoll(data, party) {
  if (!party.currentPollId) return null
  const poll = data.polls.find(p => p.partyId === party.id && p.id === party.currentPollId)
  if (!poll) fail('NO_POLL', '本轮投票记录缺失')
  if (!completeBallot(poll, new Set(candidates(data, party.id).map(p => p.id)))) {
    fail('INVALID_PLAN', '本轮候选方案缺失，无法核对投票结果')
  }
  return poll
}

function requireOpenPoll(data, party, pollId) {
  requireUnlocked(party)
  const poll = currentPoll(data, party)
  if (!poll || poll.id !== pollId) fail('STALE_POLL', '投票轮次已变化，请刷新后重试')
  if (party.status !== 'voting' || poll.status !== 'open' || (poll.deadlineAt !== null && Date.now() >= poll.deadlineAt)) {
    fail('CLOSED', '本轮投票已结束')
  }
  return poll
}

function formatTime(time) {
  const date = new Date(time)
  const pad = number => ('0' + number).slice(-2)
  return localDate(date) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

function percent(count, total) {
  return total ? Math.round(1000 * count / total) / 10 : 0
}

// 统计与改票共用同一条有效记录。若更新时间相同，以缓存中靠后的记录为准。
function latestVotes(votes, poll) {
  const byUser = new Map()
  const ids = new Set(poll.choices.map(c => c.id))
  for (const v of votes) {
    if (v.pollId !== poll.id || v.partyId !== poll.partyId || v.status !== 'active' || !ids.has(v.planId)) continue
    if (typeof v.userId !== 'string' || !v.userId) continue
    const previous = byUser.get(v.userId)
    if (!previous || (v.updatedAt || 0) >= (previous.updatedAt || 0)) byUser.set(v.userId, v)
  }
  return byUser
}

function tally(votes, poll, viewerId) {
  const byUser = latestVotes(votes, poll)
  const counts = new Map()
  for (const v of byUser.values()) counts.set(v.planId, (counts.get(v.planId) || 0) + 1)
  const total = byUser.size
  const choices = poll.choices.map(c => {
    const count = counts.get(c.id) || 0
    return { ...c, count, percent: percent(count, total) }
  })
  const best = Math.max(0, ...choices.map(c => c.count))
  // 零票时没有领先者，也不构成平票。
  const leaders = best ? choices.filter(c => c.count === best) : []
  const mine = byUser.get(viewerId)
  const choice = choices.find(c => mine && c.id === mine.planId)
  const open = poll.status === 'open' && (poll.deadlineAt === null || poll.deadlineAt > Date.now())
  return {
    id: poll.id, round: poll.round, choices, total, expected: poll.expected,
    progress: percent(total, poll.expected), open, locked: poll.status === 'locked',
    statusText: poll.status === 'locked' ? '结果已锁定' : open ? '投票中' :
      poll.closeReason === 'cancelled' ? '聚会已取消' : poll.closeReason === 'partyEnded' ? '聚会已结束' :
      poll.closeReason === 'deadline' ? '已到截止时间' : poll.closeReason === 'early' ? '已提前结束' : '已结束',
    deadline: poll.deadlineAt ? formatTime(poll.deadlineAt) : '旧版未设置',
    deadlineAt: poll.deadlineAt, allowChange: poll.allowChange,
    closedTime: poll.closedAt ? formatTime(poll.closedAt) : '',
    tied: leaders.length > 1, leaders: leaders.map(c => c.id),
    leaderNames: leaders.map(c => c.title).join('、'),
    myPlanId: choice ? choice.id : '', myChoice: choice ? choice.title : '',
    canVote: open && (!choice || poll.allowChange)
  }
}

function pollView(data, party, viewerId) {
  const current = currentPoll(data, party)
  const history = data.polls.filter(p => p.partyId === party.id && p !== current)
    .reverse().map(p => tally(data.votes, p, viewerId))
  return { poll: current ? tally(data.votes, current, viewerId) : null, history }
}

function startPoll(id, { deadlineAt, allowChange, runoffOf } = {}) {
  return storage.update(data => {
    const party = ownedParty(data, id)
    requireEditable(party)
    if (!Number.isSafeInteger(deadlineAt) || deadlineAt <= Date.now() || !Number.isFinite(new Date(deadlineAt).getTime())) {
      fail('DEADLINE', '请设置晚于当前时间的截止日期和时间')
    }
    if (typeof allowChange !== 'boolean') fail('RULE', '请选择是否允许改票')
    let selected = party.shortlistIds || []
    if (runoffOf) {
      const previous = currentPoll(data, party)
      if (!previous || previous.id !== runoffOf || previous.status !== 'closed') {
        fail('STALE_POLL', '上一轮投票已变化，请重新查看')
      }
      selected = tally(data.votes, previous, party.ownerId).leaders
      if (selected.length < 2) fail('NO_TIE', '只有最高票平票时才能发起加投')
    }
    const choices = candidates(data, id).filter(p => selected.includes(p.id)).map(plan => {
      checkCandidate(data, party, plan)
      return choiceSnapshot(data, plan)
    })
    if (choices.length < 2 || choices.length !== selected.length) {
      fail('BALLOT_SIZE', '请勾选至少两个不同的有效方案')
    }
    // 快照保留每轮标题和范围，换批后仍可查看以往结果。
    const round = data.polls.filter(p => p.partyId === id).length + 1
    const poll = createPoll(party, round, choices, deadlineAt, allowChange)
    poll.runoffOf = runoffOf || null
    data.polls.push(poll)
    party.currentPollId = poll.id
    party.shortlistIds = choices.map(c => c.id)
    transition(party, 'voting')
    return poll.id
  })
}

function castVote(id, pollId, planId) {
  return storage.update(data => {
    const party = visibleParty(data, id)
    const poll = requireOpenPoll(data, party, pollId)
    const plan = candidates(data, id).find(p => p.id === planId)
    if (!poll.choices.some(c => c.id === planId) || !plan) {
      fail('INVALID_VOTE', '该方案不在本轮投票范围')
    }
    checkCandidate(data, party, plan)
    // 身份由当前会话提供，不接受页面传来的投票人。改票更新原记录，重复提交同一选项幂等。
    const userId = currentUser(data).id
    const existing = latestVotes(data.votes, poll).get(userId)
    // 旧缓存可能已有重复票。成功提交时保留历史行，只让被统计的这一条继续生效。
    for (const vote of data.votes) {
      if (vote !== existing && vote.partyId === id && vote.pollId === pollId &&
          vote.userId === userId && vote.status === 'active') vote.status = 'archived'
    }
    if (!existing) data.votes.push(createVote(poll, planId, userId))
    else if (existing.planId !== planId) {
      if (!poll.allowChange) fail('NO_CHANGE', '本轮不允许修改投票')
      existing.planId = planId
      existing.updatedAt = Date.now()
    }
    poll.updatedAt = Date.now()
  })
}

function endPoll(id, pollId) {
  return storage.update(data => {
    const party = ownedParty(data, id)
    const poll = requireOpenPoll(data, party, pollId)
    closePoll(party, poll, Date.now(), 'early')
  })
}

function confirmPlan(id, planId, pollId = null) {
  return storage.update(data => {
    const party = ownedParty(data, id)
    requireEditable(party)
    const poll = currentPoll(data, party)
    if ((poll ? poll.id : null) !== pollId) fail('STALE_POLL', '投票轮次已变化，请重新确认')
    const plan = candidates(data, id).find(p => p.id === planId)
    if (!plan || (poll && !poll.choices.some(c => c.id === planId))) {
      fail('INVALID_PLAN', '请从当前候选范围内选择最终方案')
    }
    checkCandidate(data, party, plan)
    if (poll) {
      poll.status = 'locked'
      poll.selectedPlanId = planId
      poll.updatedAt = Date.now()
    }
    transition(party, 'confirmed')
    party.selectedPlanId = planId
  })
}

function cancelParty(id) {
  return storage.update(data => {
    const party = ownedParty(data, id)
    requireActive(party)
    const poll = currentPoll(data, party)
    const now = Date.now()
    if (poll && poll.status === 'open') closePoll(party, poll, now, 'cancelled')
    else transition(party, 'cancelled', now)
    party.cancelledAt = now
  })
}

module.exports = {
  findParty, ownedParty, visibleParty, candidates, pollView, tally, cancelParty,
  startPoll, castVote, endPoll, confirmPlan
}
