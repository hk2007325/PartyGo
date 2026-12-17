const { startPoll, endPoll } = require('../services/polls')
const { switchUser } = require('../services/identity')
const { localDate } = require('./party-form')
const { fail, messageOf } = require('./errors')

function defaults() {
  const date = new Date(Date.now() + 60 * 60 * 1000)
  const pad = n => ('0' + n).slice(-2)
  return {
    deadlineDate: localDate(date),
    deadlineTime: pad(date.getHours()) + ':' + pad(date.getMinutes()),
    allowChange: true
  }
}

function deadline(date, time) {
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  const value = new Date(year, month - 1, day, hour, minute)
  if (localDate(value) !== date || value.getHours() !== hour || value.getMinutes() !== minute) {
    fail('DEADLINE', '请选择有效的截止日期和时间')
  }
  return value.getTime()
}

async function changeUser(event) {
  if (this.data.busy) return
  const user = this.data.viewer.users[Number(event.detail.value)]
  if (!user) return
  this.setData({ busy: true })
  try {
    await switchUser(user.id)
    this.setData({ feedback: '', ...defaults() })
    await this.reload()
  } catch (error) {
    wx.showModal({ title: '切换失败', content: messageOf(error), showCancel: false })
  } finally {
    this.setData({ busy: false })
  }
}

function toggleDebug() {
  this.setData({ debugOpen: !this.data.debugOpen })
}

const controls = {
  toggleDebug,
  changeUser,
  setRule(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value })
  },
  async launch() {
    const { party, poll, deadlineDate, deadlineTime, allowChange, runoff } = this.data
    const runoffOf = runoff ? poll.id : null
    const success = await this.applyChange(async () => {
      await startPoll(party.id, {
        deadlineAt: deadline(deadlineDate, deadlineTime), allowChange, runoffOf
      })
    })
    if (!success) return
    this.setData({ votingSetup: false })
    const target = {
      url: '/pages/vote/vote?partyId=' + party.id + '&invite=' + this.data.poll.id,
      fail: () => {
        wx.showToast({ title: '本机投票已创建', icon: 'none' })
        this.openShareSheet()
      }
    }
    if (runoffOf) wx.redirectTo(target)
    else wx.navigateTo(target)
  },
  closeVoting() {
    const { poll, party } = this.data
    wx.showModal({
      title: '提前结束本轮投票？',
      content: '结束后任何人都不能再投票或改票。最终方案由你确认。',
      confirmText: '结束投票',
      success: res => {
        if (res.confirm) this.applyChange(() => endPoll(party.id, poll.id))
      }
    })
  }
}

module.exports = { controls, defaults, changeUser, toggleDebug }
