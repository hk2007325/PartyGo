const storage = require('./storage')
const { createUser } = require('./models')
const { LOCAL_USER_ID, MAX_PEOPLE } = require('../config/index')
const { fail } = require('../utils/errors')

// 未取得环境信息时关闭调试入口。体验版和正式版也不会沿用开发版缓存的模拟身份。
function isDevelopment() {
  try {
    return wx.getAccountInfoSync().miniProgram.envVersion === 'develop'
  } catch (error) {
    return false
  }
}

function currentUser(data) {
  if (isDevelopment() && data.activeUserId !== undefined) {
    const selected = data.users.find(u => u.id === data.activeUserId && u.status === 'active')
    // 丢失的模拟成员不能自动取得默认用户的发起人权限。
    if (!selected) fail('USER', '当前模拟用户记录异常，请检查本机用户缓存')
    return selected
  }
  const local = data.users.find(u => u.id === LOCAL_USER_ID && u.status === 'active')
  if (!local) fail('USER', '本机用户记录缺失')
  return local
}

function profiles(data) {
  const count = Math.min(MAX_PEOPLE, data.parties.reduce((n, p) => Number.isInteger(p.people) ? Math.max(n, p.people) : n, 6))
  const users = data.users.map(({ id, nickname }) => ({ id, nickname }))
  for (let n = 2; n <= count; n++) {
    const id = 'mock_' + n
    if (!users.some(u => u.id === id)) users.push({ id, nickname: '模拟成员 ' + n })
  }
  // 新身份首次写入缓存后仍按编号排列，避免选择器的选项跳位。
  const order = user => user.id === LOCAL_USER_ID ? 1 : Number(user.id.slice(5))
  return users.sort((a, b) => order(a) - order(b))
}

function identityView(data, ownerId) {
  const user = currentUser(data)
  const development = isDevelopment()
  const users = development ? profiles(data) : []
  return {
    userId: user.id, nickname: user.nickname, isOwner: user.id === ownerId, development,
    users: users.map(u => ({ ...u, label: u.nickname + (u.id === ownerId ? '（发起人）' : '') })),
    index: users.findIndex(u => u.id === user.id)
  }
}

// 列表、深链接和复制使用同一套可见性。开发版开放本机发起过投票的记录用于切换身份。
function partyAccess(data, userId) {
  const polls = new Map(data.polls.map(p => [p.id, p]))
  const polled = new Set(data.polls.map(p => p.partyId))
  const votes = new Map()
  for (const vote of data.votes) {
    if (vote.userId !== userId || !['active', 'archived'].includes(vote.status)) continue
    const poll = polls.get(vote.pollId)
    if (vote.pollId && (!poll || poll.partyId !== vote.partyId || !poll.choices.some(c => c.id === vote.planId))) continue
    votes.set(vote.partyId, Math.max(votes.get(vote.partyId) || 0, vote.updatedAt || vote.createdAt || 0))
  }
  const development = isDevelopment()
  const personal = party => party.ownerId === userId || votes.has(party.id)
  const visible = party => personal(party) || (development && polled.has(party.id))
  return { visible, personal, votes, polls }
}

function switchUser(id) {
  return storage.update(data => {
    if (!isDevelopment()) fail('DEV_ONLY', '仅开发版可切换模拟用户')
    const profile = profiles(data).find(u => u.id === id)
    if (!profile) fail('USER', '模拟用户不存在')
    if (!data.users.some(u => u.id === id)) data.users.push(createUser(id, profile.nickname))
    data.activeUserId = id
  })
}

async function session() {
  return identityView(await storage.read())
}

module.exports = { currentUser, identityView, partyAccess, switchUser, session }
