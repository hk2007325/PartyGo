const { fail } = require('../utils/errors')

const LABELS = {
  draft: '草稿', planning: '方案已生成', voting: '投票中', pending: '待确认',
  confirmed: '已确定', ended: '已结束', cancelled: '已取消'
}

// 草稿提交时新建 Party。已确定的行程即使取消也保留快照，不能重新定案。
const NEXT = {
  draft: ['planning'],
  planning: ['planning', 'voting', 'confirmed', 'ended', 'cancelled'],
  voting: ['pending', 'ended', 'cancelled'],
  pending: ['planning', 'voting', 'confirmed', 'ended', 'cancelled'],
  confirmed: ['ended', 'cancelled'],
  ended: [],
  cancelled: []
}

function terminal(party) {
  return party.status === 'ended' || party.status === 'cancelled'
}

function transition(party, status, time = Date.now()) {
  if (!NEXT[party.status] || !NEXT[party.status].includes(status)) {
    fail('TRANSITION', '当前聚会状态不允许此操作')
  }
  party.status = status
  party.updatedAt = time
}

// 聚会日期按设备本地时区解析。旧版仅有自由文本时间的记录不猜测结束时刻。
function endTimeOf(party) {
  if (!party.date && !party.endTime) return party.generation || party.startTime ? NaN : null
  if (typeof party.date !== 'string' || typeof party.endTime !== 'string') return NaN
  if (!/^\d{4}-\d{2}-\d{2}$/.test(party.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(party.endTime)) return NaN
  const [year, month, day] = party.date.split('-').map(Number)
  const [hour, minute] = party.endTime.split(':').map(Number)
  const date = new Date(year, month - 1, day, hour, minute)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return NaN
  return date.getTime()
}

function validParty(party) {
  return !!party && typeof party.id === 'string' && !!party.id && typeof party.status === 'string' &&
    Object.prototype.hasOwnProperty.call(NEXT, party.status) && party.status !== 'draft' &&
    typeof party.ownerId === 'string' && !!party.ownerId && typeof party.title === 'string' && !!party.title.trim() &&
    Number.isInteger(party.people) && party.people > 0 && Number.isSafeInteger(party.budgetCents) &&
    party.budgetCents >= 0 && !Number.isNaN(endTimeOf(party)) &&
    (!party.date || (typeof party.startTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(party.startTime) &&
      party.startTime < party.endTime && Array.isArray(party.preferences))) &&
    (!party.preferences || (Array.isArray(party.preferences) && party.preferences.every(p => typeof p === 'string'))) &&
    (!party.createdAt || Number.isFinite(party.createdAt)) && (!party.updatedAt || Number.isFinite(party.updatedAt)) &&
    (!party.location || typeof party.location === 'string') &&
    (!party.shortlistIds || Array.isArray(party.shortlistIds))
}

// 当前轮次必须和聚会状态一致，避免损坏的缓存开放投票、编辑或确认入口。
function matchesPoll(party, poll) {
  if (party.currentPollId && (!poll || poll.partyId !== party.id)) return false
  if (party.status === 'voting') return !!poll && poll.status === 'open' && !party.selectedPlanId
  if (party.status === 'pending') return !!poll && poll.status === 'closed' && !party.selectedPlanId
  if (party.status === 'planning') return !poll && !party.selectedPlanId
  return !poll || poll.status !== 'open'
}

function completeBallot(poll, candidateIds) {
  return !poll || poll.choices.every(choice => candidateIds.has(choice.id))
}

function requireActive(party) {
  if (!validParty(party)) fail('INVALID_PARTY', '聚会数据异常，请返回查看其他记录')
  if (party.status === 'cancelled') fail('CANCELLED', '聚会已取消')
  const end = endTimeOf(party)
  if (party.status === 'ended' || (end !== null && end <= Date.now())) fail('ENDED', '聚会已结束')
}

function requireUnlocked(party) {
  requireActive(party)
  if (party.status === 'confirmed' || party.selectedPlanId) fail('LOCKED', '最终方案已锁定')
}

function requireEditable(party) {
  requireUnlocked(party)
  if (!NEXT[party.status].includes('planning')) fail('POLL_OPEN', '请先结束本轮投票')
}

function stateView(party, poll) {
  const end = endTimeOf(party)
  const deadline = party.status === 'voting' && poll && poll.status === 'open' ? poll.deadlineAt : null
  return {
    statusLabel: LABELS[party.status],
    terminal: terminal(party),
    editable: NEXT[party.status].includes('planning') && !party.selectedPlanId,
    cancellable: NEXT[party.status].includes('cancelled'),
    refreshAt: terminal(party) ? null : (end && deadline ? Math.min(end, deadline) : end || deadline)
  }
}

module.exports = {
  LABELS, transition, terminal, validParty, matchesPoll, completeBallot, endTimeOf, stateView,
  requireActive, requireUnlocked, requireEditable
}
