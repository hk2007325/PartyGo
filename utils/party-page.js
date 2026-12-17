const { getOverview, toggleSelection } = require('../services/party')
const { confirmPlan } = require('../services/polls')
const { prepareShare } = require('../services/share-preview')
const { visibility, scheduleRefresh } = require('./refresh')
const { localDate } = require('./party-form')
const { controls, defaults } = require('./poll-controls')
const { fail, messageOf } = require('./errors')

// 二级页只传 ID。返回页面时重新读取，改票后不展示旧结果。
function partyPage(options = {}) {
  return {
    data: { shareSheet: null, party: null, plans: [], ballotPlans: [], error: '', busy: false },
    onLoad(query = {}) {
      this.query = query
      this.invitePoll = options.vote ? query.invite : null
      this.setData({ ...defaults(), queryFromVote: query.from === 'poll' })
    },
    ...visibility(),
    async reload() {
      scheduleRefresh(this)
      const revision = this.revision = (this.revision || 0) + 1
      this.setData({ today: localDate(), error: '', shareSheet: null })
      try {
        const overview = await getOverview(this.query.partyId)
        if (revision !== this.revision) return
        if (options.detail) {
          const plan = overview.plans.find(p => p.id === this.query.planId)
          if (!plan) fail('NO_PLAN', '该方案不存在，请返回重新选择')
          overview.plan = plan
          overview.choiceMenu = null
        }
        overview.runoff = !!(options.result && overview.poll && overview.poll.tied)
        this.setData(overview)
        scheduleRefresh(this, overview.party.refreshAt)
        // 只在发起成功后首次进入对应轮次时提示。返回页面、切身份和截止刷新均不重弹。
        const invite = this.invitePoll
        this.invitePoll = null
        if (invite && overview.viewer.isOwner && overview.poll && overview.poll.open &&
            overview.poll.id === invite) this.openShareSheet()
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
    async togglePlan(event) {
      const id = event.currentTarget.dataset.id
      const saved = await this.applyChange(() => toggleSelection(this.data.party.id, id))
      if (saved && this.data.checkedCount >= 2 && this.data.plans.some(p => p.id === id && p.checked)) {
        this.openShareSheet('selected')
      }
      return saved
    },
    openShareSheet(scope) {
      if (this.data.busy || this.data.error || !this.data.party || !this.data.party.date) return
      try {
        const selectedOnly = scope === 'selected'
        const single = options.detail && !selectedOnly ? this.data.plan : null
        const shareSheet = prepareShare(this.data, { selectedOnly, single })
        this.setData({ shareSheet })
      } catch (error) {
        wx.showModal({ title: '无法分享', content: messageOf(error), showCancel: false })
      }
    },
    shareSelection() {
      this.openShareSheet('selected')
    },
    closeShareSheet() {
      this.setData({ shareSheet: null })
    },
    onShareAppMessage(event) {
      const sheet = this.data.shareSheet
      if (sheet && event && event.from === 'button') return sheet.message
      // 非弹窗入口不分享含本机记录 ID 的页面路径或截图。
      return { title: 'PartyGo · 这次聚会，去哪儿？', path: '/pages/home/home', imageUrl: '/assets/icons/explore.png' }
    },
    previewShare() {
      if (this.data.busy) return
      try {
        const sheet = this.data.shareSheet || prepareShare(this.data, { single: options.detail ? this.data.plan : null })
        const url = sheet.message.path
        wx.navigateTo({ url, fail: () => wx.showToast({ title: '无法打开分享预览，请重试', icon: 'none' }) })
      } catch (error) {
        wx.showModal({ title: '无法分享', content: messageOf(error), showCancel: false })
      }
    },
    decide(event) {
      const plan = this.data.plans.find(p => p.id === event.currentTarget.dataset.id)
      if (!plan || this.data.busy) return
      const partyId = this.data.party.id
      const pollId = this.data.poll ? this.data.poll.id : null
      wx.showModal({
        title: '确定这套方案？',
        content: plan.title + '，总计 ¥' + Number(plan.total) + '。确认后锁定结果，不能再改票、换批或更换方案。',
        confirmText: '确定方案',
        success: async res => {
          if (!res.confirm) return
          const saved = await this.applyChange(() => confirmPlan(partyId, plan.id, pollId))
          if (saved && this.data.finalPlan) this.openShareSheet()
        }
      })
    },
    ...controls,
    ...options.methods
  }
}

module.exports = partyPage
