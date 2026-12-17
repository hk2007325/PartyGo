const { loadForm, saveDraft, saveParty } = require('../../services/party')
const { TYPES, PREFERENCES, ENVIRONMENTS, TRANSPORT } = require('../../config/party-options')
const { emptyForm, calculateBudget, calculateDuration, durationLabel, yuan, localDate } = require('../../utils/party-form')
const { messageOf } = require('../../utils/errors')
const { session } = require('../../services/identity')
const { takeEntry } = require('../../utils/open-create')

function preview(form) {
  const result = {
    selected: PREFERENCES.map(p => form.preferences.includes(p)),
    budgetText: '', budgetError: '', duration: '', timeError: ''
  }
  if (form.people && form.budget) {
    try {
      const money = calculateBudget(form.people, form.budgetType, form.budget)
      result.budgetText = '人均约 ¥' + yuan(money.perPersonCents) + ' · 总预算 ¥' + yuan(money.budgetCents)
    } catch (error) {
      result.budgetError = messageOf(error)
    }
  }
  if (form.startTime && form.endTime) {
    try {
      result.duration = durationLabel(calculateDuration(form.startTime, form.endTime))
    } catch (error) {
      result.timeError = messageOf(error)
    }
  }
  return result
}

Page({
  data: {
    types: TYPES, preferences: PREFERENCES, environments: ENVIRONMENTS, transport: TRANSPORT,
    form: emptyForm(), today: '', editId: '', busy: false, loading: true,
    loadError: '', error: '', draftStatus: '', draftError: ''
  },

  onShow() {
    // Tab 页面常驻。每次回来都重读草稿，避免已删除的内容再次被自动保存。
    const resume = { id: this.draftId ? '' : this.data.editId, draftId: this.draftId, resume: true }
    this.entry = takeEntry() || (this.ready ? resume : {})
    return this.reload()
  },

  async reload() {
    // 首次加载和缓存读取失败后的重试都要核对身份。
    this.setData({ today: localDate() })
    try {
      const viewer = await session()
      if (this.userId && this.userId !== viewer.userId) {
        clearTimeout(this.timer)
        this.ready = false
        this.dirty = false
        if (this.entry.resume) this.entry = {}
        this.setData({ form: emptyForm(), editId: '' })
      }
      this.setData({ nickname: viewer.nickname, development: viewer.development })
    } catch (error) {
      this.setData({ loading: false, loadError: messageOf(error) })
      this.ready = false
      return
    }
    if (this.dirty && !(await this.flush())) return
    const { id = '', type, draftId = '', resume } = this.entry
    this.setData({ loading: true, loadError: '', error: '' })
    try {
      let loaded
      try {
        loaded = await loadForm(id, draftId)
      } catch (error) {
        if (!resume || !['DRAFT_MISSING', 'ENDED', 'CANCELLED', 'LOCKED', 'POLL_OPEN'].includes(error.code)) throw error
        loaded = await loadForm()
      }
      const { form, restored, userId, editId } = loaded
      this.draftId = loaded.draftId
      this.userId = userId
      this.ready = true
      this.setData({
        editId, copied: this.draftId.startsWith('copy_'), form, ...preview(form), draftError: '',
        draftStatus: restored ? '已恢复本机草稿' : '填写后自动保存到本机'
      })
      if (type && type !== form.type) this.change({ type })
    } catch (error) {
      this.ready = false
      this.setData({ loadError: messageOf(error) })
    } finally {
      this.setData({ loading: false })
    }
  },

  newParty() {
    this.entry = {}
    this.reload()
  },

  change(fields) {
    if (this.data.busy || !this.ready) return
    const form = { ...this.data.form, ...fields }
    this.setData({ form, ...preview(form), error: '', draftStatus: '正在保存…' })
    this.dirty = true
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 300)
  },

  edit(event) {
    this.change({ [event.currentTarget.dataset.field]: event.detail.value })
  },

  choose(event) {
    const { field, value } = event.currentTarget.dataset
    this.change({ [field]: value })
  },

  togglePreference(event) {
    const value = event.currentTarget.dataset.value
    const current = this.data.form.preferences.filter(p => p !== '不限')
    // “不限”与具体偏好互斥，取消最后一项时自动回到“不限”。
    const next = current.includes(value) ? current.filter(p => p !== value) : current.concat(value)
    this.change({ preferences: value === '不限' || !next.length ? ['不限'] : next })
  },

  async flush() {
    clearTimeout(this.timer)
    if (!this.dirty) return true
    const { form, editId } = this.data
    try {
      this.draftId = await saveDraft(editId, form, this.userId, this.draftId)
      this.dirty = false
      this.setData({ draftStatus: '草稿已保存到本机', draftError: '' })
      return true
    } catch (error) {
      this.setData({ draftError: '草稿未保存：' + messageOf(error), draftStatus: '' })
      return false
    }
  },

  onHide() {
    this.flush()
  },

  onUnload() {
    this.flush()
  },

  async submit() {
    if (this.data.busy || !this.ready) return
    this.setData({ busy: true, error: '' })
    clearTimeout(this.timer)
    try {
      const id = await saveParty(this.data.form, this.data.editId, this.userId, this.draftId)
      this.draftId = ''
      this.dirty = false
      const form = emptyForm()
      this.setData({
        form, ...preview(form), editId: '', copied: false, draftStatus: '填写后自动保存到本机', draftError: ''
      })
      // 下次回到创建页要重新读取新建草稿，尤其是刚刚完成编辑的情况。
      this.ready = false
      wx.navigateTo({
        url: '/pages/plans/plans?partyId=' + id,
        fail: () => {
          this.ready = true
          this.setData({ error: '已保存，请从「我的聚会」打开方案' })
        }
      })
    } catch (error) {
      this.setData({ error: messageOf(error) })
      await this.flush()
    } finally {
      this.setData({ busy: false })
    }
  }
})
