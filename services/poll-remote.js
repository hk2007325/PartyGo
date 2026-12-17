const { fail } = require('../utils/errors')

// 预留云端适配层。接入后由云端校验微信身份、服务器时间和每人每轮唯一性。
async function createShare(partyId, pollId) {
  fail('SHARE_OFFLINE', '暂未接入微信分享，仅支持本机模拟投票')
}

async function syncPoll(partyId, pollId) {
  fail('SYNC_OFFLINE', '暂未接入云端同步，无法跨设备收发投票')
}

module.exports = { createShare, syncPoll }
