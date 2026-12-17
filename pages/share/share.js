const { readPreview, shareMessage } = require('../../services/share-preview')
const { messageOf } = require('../../utils/errors')

Page({
  data: { plans: [], error: '' },
  onLoad(query) {
    this.snapshot = query && query.s
  },
  onShow() {
    try {
      this.setData({ ...readPreview(this.snapshot), error: '' })
    } catch (error) {
      this.setData({ plans: [], error: messageOf(error) })
    }
  },
  onShareAppMessage() {
    if (!this.data.plans.length) return { title: 'PartyGo', path: '/pages/home/home' }
    return shareMessage(this.snapshot, this.data)
  },
  copyReply(event) {
    const plan = this.data.plans.find(p => p.label === event.currentTarget.dataset.label)
    if (!plan || this.data.final) return
    wx.setClipboardData({
      data: this.data.date + ' 我选方案 ' + plan.label + '（' + plan.activities.map(a => a.name).join(' → ') + '）',
      success: () => wx.showToast({ title: '已复制，请回群粘贴发送', icon: 'none' }),
      fail: () => wx.showToast({ title: '复制失败，请在群里回复方案字母', icon: 'none' })
    })
  }
})
