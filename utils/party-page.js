const { getOverview, toggleSelection } = require('../services/party')
const { confirmPlan } = require('../services/polls')
const { visibility, scheduleRefresh } = require('./refresh')
const { localDate } = require('./party-form')
const { controls, defaults } = require('./poll-controls')
const { fail, messageOf } = require('./errors')

// 二级页只传 ID。返回页面时重新读取，改票后不展示旧结果。
function partyPage(options = {}) {
  return {
    data: { party: null, plans: [], ballotPlans: [], error: '', busy: false },
    onLoad(query) {
      this.query = query
      this.setData({ ...defaults(), queryFromVote: query.from === 'poll' })
    },
    ...visibility(),
    async reload() {
      this.setData({ today: localDate() })
      scheduleRefresh(this)
      const revision = this.revision = (this.revision || 0) + 1
      this.setData({ error: '' })
      try {
        const overview = await getOverview(this.query.partyId)
        if (revision !== this.revision) return
        if (options.detail) {
          const plan = overview.plans.find(p => p.id === this.query.planId)
          if (!plan) fail('NO_PLAN', '该方案不存在，请返回重新选择')
          overview.plan = plan
        }
        overview.runoff = !!(options.result && overview.poll && overview.poll.tied)
        this.setData(overview)
        scheduleRefresh(this, overview.party.refreshAt)
      } catch (error) {
        if (revision === this.revision) this.setData({ error: messageOf(error), party: null })
      }
    },
    async applyChange(change) {
      if (this.data.busy) return false
      this.setData({ busy: true, feedback: '' })
      try {
        const feedback = await change()
        await this.reload()
        if (feedback) this.setData({ feedback })
        return !this.data.error
      } catch (error) {
        await this.reload()
        wx.showModal({ title: '操作未完成', content: messageOf(error), showCancel: false })
        return false
      } finally {
        this.setData({ busy: false })
      }
    },
    togglePlan(event) {
      const id = event.currentTarget.dataset.id
      return this.applyChange(() => toggleSelection(this.data.party.id, id))
    },
    decide(event) {
      const plan = this.data.plans.find(p => p.id === event.currentTarget.dataset.id)
      if (!plan || this.data.busy) return
      const partyId = this.data.party.id
      const pollId = this.data.poll ? this.data.poll.id : null
      wx.showModal({
        title: '确定这套方案？',
        content: plan.title + '，总计 ¥' + plan.total + '。确认后锁定结果，不能再改票、换批或更换方案。',
        confirmText: '确定方案',
        success: res => {
          if (res.confirm) this.applyChange(() => confirmPlan(partyId, plan.id, pollId))
        }
      })
    },
    ...controls,
    ...options.methods
  }
}

module.exports = partyPage
