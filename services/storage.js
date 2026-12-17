const { STORAGE_KEY } = require('../config/index')
const { fail } = require('../utils/errors')
const { createUser } = require('./models')
const { settlePolls } = require('./poll-state')

function validPoll(poll) {
  if (!['open', 'closed', 'locked'].includes(poll.status) || typeof poll.allowChange !== 'boolean' ||
      !Number.isInteger(poll.expected) || poll.expected < 1 || !Array.isArray(poll.choices) ||
      poll.choices.length < (poll.legacy === true && poll.status !== 'open' ? 1 : 2) ||
      !poll.choices.every(c => c && typeof c.id === 'string' && c.id) ||
      new Set(poll.choices.map(c => c.id)).size !== poll.choices.length) return false
  // 只有旧版迁移轮次可以没有截止时间，不能将损坏的新轮次当成永久开放。
  return poll.deadlineAt === null ? poll.legacy === true :
    Number.isSafeInteger(poll.deadlineAt) && Number.isFinite(new Date(poll.deadlineAt).getTime())
}

function readSnapshot() {
  let data
  try {
    // 只有键不存在时才初始化。读取异常或损坏的数据不能当作首次使用。
    if (!wx.getStorageInfoSync().keys.includes(STORAGE_KEY)) {
      return { users: [createUser()], parties: [], plans: [], activities: [], votes: [], polls: [], partyStateVersion: 2 }
    }
    data = wx.getStorageSync(STORAGE_KEY)
  } catch (error) {
    fail('READ_FAILED', '无法读取本机数据，请重试')
  }

  const collections = ['users', 'parties', 'plans', 'activities', 'votes']
  if (data && data.polls !== undefined) collections.push('polls')
  if (!data || (data.drafts !== undefined && (!data.drafts ||
      typeof data.drafts !== 'object' || Array.isArray(data.drafts))) ||
      !collections.every(key => Array.isArray(data[key]) &&
      data[key].every(item => item && typeof item.id === 'string' && item.id) &&
      new Set(data[key].map(item => item.id)).size === data[key].length) || !data.users.length) {
    fail('INVALID_CACHE', '本机数据格式异常，请检查缓存')
  }
  if ((!data.polls && data.parties.some(p => p.currentPollId)) ||
      (data.polls || []).some(p => !validPoll(p))) {
    fail('INVALID_CACHE', '投票缓存异常，已保留原记录，请检查缓存后重试')
  }
  if (settlePolls(data, Date.now())) writeSnapshot(data)
  return data
}

async function read() {
  return readSnapshot()
}

function writeSnapshot(data) {
  try {
    wx.setStorageSync(STORAGE_KEY, data)
  } catch (error) {
    fail('WRITE_FAILED', '保存失败，请检查本机存储空间后重试')
  }
}

// 单次同步读改写，避免聚会已保存、方案却未保存。对外返回 Promise，便于接入异步数据源。
async function update(change) {
  const data = readSnapshot()
  const result = change(data)
  writeSnapshot(data)
  return result
}

module.exports = { read, update }
