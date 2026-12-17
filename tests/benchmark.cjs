// node tests/benchmark.cjs。只测本机 Node 逻辑，不连微信，不将机器速度作为通过条件。
const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')
const { createHash } = require('node:crypto')
const { generatePlans } = require('../services/generate-plans')
const { readRecords } = require('../services/records')
const { emptyForm, validateForm } = require('../utils/party-form')
const { LOCAL_USER_ID, STORAGE_KEY } = require('../config/index')

const party = validateForm({
  ...emptyForm(), title: 'B', type: '朋友聚会', people: '2', budgetType: 'perPerson', budget: '300',
  startTime: '10:00', endTime: '21:00', date: '2099-01-01', preferences: ['休闲娱乐', '电影', '美食']
})

// 列表仅用这些字段。每场两轮、每轮两人各投一票，分开测全历史和包含开放轮次的情况。
function fixture(size, open) {
  const db = { users: [LOCAL_USER_ID, 'mock_2'].map(id => ({ id, status: 'active' })),
    parties: [], plans: [], activities: [], polls: [], votes: [], partyStateVersion: 2 }
  for (let i = 0; i < size; i++) {
    const id = 'p' + i
    const voting = i < open
    const choices = ['A', 'B'].map(title => ({ title, id: title + i }))
    db.parties.push({ ...party, id, ownerId: LOCAL_USER_ID, currentPollId: 'r2' + id,
      status: voting ? 'voting' : 'cancelled', updatedAt: i + 1 })
    db.plans.push(...choices.map(c => ({ ...c, partyId: id, status: 'candidate' })))
    for (const round of [1, 2]) {
      const pollId = 'r' + round + id
      db.polls.push({ id: pollId, partyId: id, choices, round, expected: 2,
        status: voting && round === 2 ? 'open' : 'closed', deadlineAt: new Date(2098, 1, 1).getTime(), allowChange: true })
      db.users.forEach(({ id: userId }, n) => db.votes.push({ id: pollId + userId, partyId: id, pollId,
        userId, planId: choices[n].id, status: 'active', updatedAt: i + 1 }))
    }
  }
  return db
}

async function measure(label, run) {
  const first = await run()
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)
  const expected = hash(first)
  const samples = []
  for (let n = 0; n < 7; n++) {
    const start = performance.now()
    const result = await run()
    samples.push(performance.now() - start)
    assert.equal(hash(result), expected)
  }
  const median = samples.slice().sort((a, b) => a - b)[3]
  console.log(label, 'median(ms)', median.toFixed(2), 'hash', expected, samples.map(t => t.toFixed(2)).join(','))
  return first
}

async function main() {
  const first = await measure('B', () => generatePlans(party))
  const previousKeys = first.plans.map(p => p.combinationKey)
  await measure('B-next', () => generatePlans(party, { previousKeys }))
  for (const open of [0, 200]) {
    const db = fixture(400, open)
    global.wx = {
      getStorageInfoSync: () => ({ keys: [STORAGE_KEY] }),
      getStorageSync: () => structuredClone(db)
    }
    const result = await measure('records-400-open-' + open, readRecords)
    assert.equal(result.items.length, 400)
    assert.equal(result.items.filter(i => i.poll && i.poll.total === 2).length, open)
  }
}

main().finally(() => { delete global.wx })
