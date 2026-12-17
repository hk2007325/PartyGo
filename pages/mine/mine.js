const { categories, statuses, readRecords, filterRecords } = require('../../services/records')
const { removeDraft, copyParty } = require('../../services/drafts')
const { cancelParty } = require('../../services/polls')
const { changeUser, toggleDebug } = require('../../utils/poll-controls')
const { openCreate } = require('../../utils/open-create')
const { recordPage } = require('../../utils/refresh')
const { messageOf } = require('../../utils/errors')

Page({
  changeUser, toggleDebug,
  data: {
    categories, statuses, category: 'all', statusIndex: 0, parties: [],
    loading: true, busy: false, error: '', warning: ''
  },

  ...recordPage(readRecords, function showRecords({ viewer, items, warning }) {
    this.items = items
    this.setData({ viewer, warning, hasRecords: !!items.length })
    this.filter()
  }),

  filter(category = this.data.category, statusIndex = this.data.statusIndex) {
    const parties = filterRecords(this.items || [], category, statuses[statusIndex].key)
    this.setData({ category, statusIndex, parties })
  },
  chooseCategory(event) {
    this.filter(event.currentTarget.dataset.key)
  },
  selectStatus(event) {
    this.filter(this.data.category, Number(event.detail.value))
  },
  resetFilters() {
    this.filter('all', 0)
  },
  create() {
    openCreate()
  },
  resume(event) {
    openCreate({ draftId: event.currentTarget.dataset.key })
  },
  async perform(change, success) {
    if (this.data.busy || this.data.error) return
    this.setData({ busy: true })
    try {
      const result = await change()
      await this.reload()
      success(result)
    } catch (error) {
      await this.reload()
      wx.showModal({ title: '操作未完成', content: messageOf(error), showCancel: false })
    } finally {
      this.setData({ busy: false })
    }
  },
  copy(event) {
    const id = event.currentTarget.dataset.id
    return this.perform(() => copyParty(id), draftId => openCreate({ draftId }))
  },
  more(event) {
    const item = this.items.find(row => row.id === event.currentTarget.dataset.id)
    if (!item || this.data.busy) return
    const actions = []
    if (item.direct) actions.push(['聚会记录', () => wx.navigateTo({ url: '/pages/plans/plans?partyId=' + item.id })])
    if (item.canCopy) actions.push(['复制新建', () => this.copy(event)])
    if (item.draftKey || item.canCancel) {
      actions.push([item.draftKey ? '删除草稿' : '取消聚会', () => this.confirmRemoval(event)])
    }
    if (actions.length) wx.showActionSheet({
      itemList: actions.map(action => action[0]),
      success: ({ tapIndex }) => actions[tapIndex][1]()
    })
  },
  confirmRemoval(event) {
    const item = this.items.find(row => row.id === event.currentTarget.dataset.id)
    if (!item || this.data.busy || (!item.draftKey && !item.canCancel)) return
    const draft = !!item.draftKey
    wx.showModal({
      title: draft ? '删除这份草稿？' : '取消这场聚会？',
      content: '「' + item.title + '」' + (draft ? '的未提交内容将永久删除，已创建的聚会不受影响。' :
        '将停止投票并保留历史记录。取消后无法恢复。'),
      confirmText: draft ? '删除草稿' : '取消聚会',
      cancelText: '保留',
      confirmColor: '#E5484D',
      success: res => {
        if (!res.confirm) return
        this.perform(() => draft ? removeDraft(item.draftKey, item.updatedAt) : cancelParty(item.id),
          () => wx.showToast({ title: draft ? '草稿已删除' : '聚会已取消', icon: 'success' }))
      }
    })
  }
})
