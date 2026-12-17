const { transition } = require('./party-state')
const { LOCAL_USER_ID } = require('../config/index')

// 本机记录使用类型前缀、毫秒时间和随机后缀。所有金额存整数分，时间戳为毫秒。
function record(type, status) {
  const now = Date.now()
  return {
    id: type + '_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 12),
    createdAt: now,
    updatedAt: now,
    status
  }
}

function createUser(id = LOCAL_USER_ID, nickname = '本机用户') {
  return { ...record('user', 'active'), id, nickname }
}

function createParty(ownerId, fields) {
  // fields 仅接受 validateForm 白名单中的业务字段。
  const party = { ...fields, ...record('party', 'draft'), ownerId, selectedPlanId: null, currentPollId: null }
  transition(party, 'planning')
  return party
}

function createPlan(partyId, fields) {
  return { ...fields, ...record('plan', 'candidate'), partyId }
}

function createActivity(planId, fields) {
  return { ...fields, ...record('activity', 'scheduled'), planId }
}

function createPoll(party, round, choices, deadlineAt, allowChange) {
  return {
    ...record('poll', 'open'), partyId: party.id, ownerId: party.ownerId,
    round, choices, expected: party.people, deadlineAt, allowChange, closedAt: null
  }
}

function createVote(poll, planId, userId) {
  return { ...record('vote', 'active'), partyId: poll.partyId, pollId: poll.id, planId, userId }
}

module.exports = { createUser, createParty, createPlan, createActivity, createPoll, createVote }
