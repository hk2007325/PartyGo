const { loadForm, saveDraft, saveParty } = require('../../services/party')
const { TYPES, PREFERENCES, ENVIRONMENTS, TRANSPORT } = require('../../config/party-options')
const { emptyForm, calculateBudget, calculateDuration, durationLabel, yuan, localDate, validateBasic, validateSchedule } = require('../../utils/party-form')
const { messageOf } = require('../../utils/errors')
const { listCategories, listActivities, selectedActivities, matchActivities, draftAlternatives } = require('../../services/activity-options')
const activityPicker = require('../../utils/activity-picker')
const { takeEntry } = require('../../utils/open-create')
const { syncTabBar } = require('../../utils/refresh')
const { MAX_PEOPLE } = require('../../config/index')

function preview(form) {
  const result = {
    selected: PREFERENCES.map(p => form.preferences.includes(p)),
    perPerson: '', totalBudget: '', budgetError: '', duration: '', timeError: ''
  }
  if (form.people && form.budget) {
    try {
      const money = calculateBudget(form.people, form.budgetType, form.budget)
      result.perPerson = yuan(money.perPersonCents)
      result.totalBudget = yuan(money.budgetCents)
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
    loadError: '', error: '', draftStatus: '', draftError: '',
    formStep: 1, steps: ['基础信息', '人数与预算', '活动偏好'], maxPeople: MAX_PEOPLE,
    focused: '', keyboardHeight: 0, fieldTarget: '',
    choiceMenu: null, step: 'form', categories: [], category: '', activities: [], picked: [], conflicts: []
  },

  onShow() {
    this.visible = true
    syncTabBar(this)
    // Tab 页面常驻。每次回来都重读草稿，避免已删除的内容再次被自动保存。
    const resume = { id: this.draftId ? '' : this.data.editId, draftId: this.draftId, resume: true }
    this.entry = takeEntry() || (this.ready ? resume : {})
    return this.reload()
  },

  async reload() {
    const revision = this.revision = (this.revision || 0) + 1
    const { id = '', type, draftId = '', resume } = this.entry
    // 保存失败时留在原表单供重试。身份已切换时禁止把旧输入带给新用户。
    if (this.dirty && !(await this.flush())) {
      if (revision !== this.revision) return
      if (this.saveErrorCode === 'READ_FAILED' || this.saveErrorCode === 'INVALID_CACHE' || this.saveErrorCode === 'USER') {
        this.setData({ loading: false, loadError: this.data.draftError })
        return
      }
      if (this.saveErrorCode !== 'SESSION' && this.saveErrorCode !== 'DRAFT_MISSING') {
        this.setData({ loading: false, loadError: '' })
        return
      }
      this.dirty = false
      this.ready = false
    }
    if (revision !== this.revision) return
    this.setData({ today: localDate(), focused: '', keyboardHeight: 0, fieldTarget: '',
      loading: true, loadError: '', error: '' })
    try {
      const loaded = await loadForm(id, draftId, resume ? this.userId : '')
      if (revision !== this.revision) return
      const { form, restored, userId, editId, nickname, development } = loaded
      // 只有同一份草稿才恢复步骤。已删除的草稿回到基础信息。
      const same = resume && this.userId === userId && this.draftId === loaded.draftId &&
        this.data.editId === editId && (restored || !this.draftId)
      const step = same ? this.data.step : 'form'
      this.draftId = loaded.draftId
      this.userId = userId
      this.ready = true
      this.setData({
        nickname, development, loading: false, editId, copied: this.draftId.startsWith('copy_'), form, ...preview(form), draftError: '',
        formStep: same ? this.data.formStep : 1, focused: '',
        showPreferences: !!same && this.data.showPreferences, conflicts: [],
        draftStatus: restored ? '已恢复本机草稿' : '填写后自动保存到本机'
      })
      if (type && type !== form.type) this.change({ type })
      this.showStep(step, same ? this.data.category : '')
    } catch (error) {
      if (revision !== this.revision) return
      this.ready = false
      this.setData({ loading: false, loadError: messageOf(error) })
    }
  },

  newParty() {
    this.entry = {}
    this.reload()
  },

  change(fields) {
    if (this.data.busy || !this.ready) return
    const form = { ...this.data.form, ...fields }
    const update = { form }
    // 输入名称、地点和备注不影响预算、时长或偏好，避免每个字都重算并重发预览。
    if (['people', 'budget', 'budgetType', 'startTime', 'endTime', 'preferences'].some(key => key in fields)) {
      Object.assign(update, preview(form))
    }
    if (this.data.choiceMenu) update.choiceMenu = null
    if (this.data.error) update.error = ''
    if (this.data.conflicts.length) update.conflicts = []
    if (!this.dirty) update.draftStatus = '正在保存…'
    if (this.data.step === 'form' && ('people' in fields || 'venueIds' in fields)) {
      update.picked = selectedActivities(form)
    }
    this.setData(update)
    this.editVersion = (this.editVersion || 0) + 1
    this.dirty = true
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 300)
  },

  focusField(event) {
    const field = event.currentTarget.dataset.field
    if (event.type === 'focus') {
      this.setData({ focused: field })
      this.keyboardChange(event)
    } else if (this.data.focused === field) {
      this.setData({ focused: '', keyboardHeight: 0, fieldTarget: '' })
    }
  },

  keyboardChange(event) {
    const { field } = event.currentTarget.dataset
    if (this.data.focused !== field) return
    // 用实际键盘高度替换底栏占位，再滚到列表的直接子节点，避免输入框与操作区相互遮挡。
    const height = Number(event.detail && event.detail.height)
    const keyboardHeight = Number.isFinite(height) ? Math.max(0, height) : 0
    if (keyboardHeight === this.data.keyboardHeight && (!keyboardHeight || this.data.fieldTarget === 'field-' + field)) return
    this.setData({ keyboardHeight, fieldTarget: '' }, () => {
      if (keyboardHeight && this.data.keyboardHeight === keyboardHeight && this.data.focused === field) this.setData({ fieldTarget: 'field-' + field })
    })
  },

  adjustPeople(event) {
    const people = Number(this.data.form.people) || 0
    const delta = Number(event.currentTarget.dataset.delta)
    if ((delta < 0 && people <= 1) || (delta > 0 && people >= MAX_PEOPLE)) return
    const next = Math.max(1, Math.min(MAX_PEOPLE, people + delta))
    this.change({ people: String(next) })
  },

  changeStep(formStep) {
    if (!this.ready || this.data.busy) return
    this.setData({ formStep, focused: '', error: '', conflicts: [] })
    this.showForm()
  },

  previous() {
    if (this.data.formStep > 1) this.changeStep(this.data.formStep - 1)
  },

  next() {
    if (this.data.busy || !this.ready || this.data.formStep >= 3) return
    try {
      if (this.data.formStep === 1) validateBasic(this.data.form)
      else validateSchedule(this.data.form)
      this.changeStep(this.data.formStep + 1)
    } catch (error) {
      this.setData({ error: messageOf(error) })
    }
  },

  edit(event) {
    this.change({ [event.currentTarget.dataset.field]: event.detail.value })
  },

  choose(event) {
    const { field, value } = event.currentTarget.dataset
    this.change({ [field]: value })
  },

  expandPreferences() {
    this.setData({ showPreferences: !this.data.showPreferences })
  },

  togglePreference(event) {
    const value = event.currentTarget.dataset.value
    const current = this.data.form.preferences.filter(p => p !== '不限')
    // “不限”与具体偏好互斥，取消最后一项时自动回到“不限”。
    const next = current.includes(value) ? current.filter(p => p !== value) : current.concat(value)
    this.change({ preferences: value === '不限' || !next.length ? ['不限'] : next })
  },

  showStep(step, category = '') {
    if (this.data.busy || !this.ready) return
    const { form } = this.data
    this.setData({
      step, category, choiceMenu: null, focused: '', keyboardHeight: 0, fieldTarget: '', error: '', conflicts: [],
      categories: step === 'categories' ? listCategories(form.venueIds) : [],
      activities: step === 'items' ? listActivities(category, form) : [],
      picked: step === 'form' ? selectedActivities(form) : []
    })
  },

  showCategories() {
    if (this.data.formStep === 3) this.showStep('categories')
  },

  selectCategory(event) {
    const name = event.currentTarget.dataset.name
    if (this.data.categories.some(c => c.name === name)) this.showStep('items', name)
  },

  showForm() {
    this.showStep('form')
  },

  ...activityPicker(({ form }, id) => draftAlternatives(form, id), function replacePick(id, option) {
    const ids = this.data.form.venueIds
    if (!ids.includes(id) || ids.includes(option.id)) return
    this.change({ venueIds: ids.map(value => value === id ? option.id : value) })
  }),

  toggleActivity(event) {
    const id = event.currentTarget.dataset.id
    const ids = this.data.form.venueIds
    if (!ids.includes(id) && !this.data.activities.some(v => v.id === id)) return
    this.change({ venueIds: ids.includes(id) ? ids.filter(v => v !== id) : ids.concat(id) })
    if (this.data.step === 'items') this.setData({ activities: listActivities(this.data.category, this.data.form) })
  },

  async flush() {
    clearTimeout(this.timer)
    if (!this.dirty) return true
    // onHide、onUnload 和保存重试可能连续触发。同一版输入只写一次。
    if (this.saving) {
      const version = this.savingVersion
      const saved = await this.saving
      return version === this.editVersion ? saved : this.flush()
    }
    this.savingVersion = this.editVersion
    this.saving = this.persistDraft(this.editVersion)
    try {
      return await this.saving
    } finally {
      this.saving = null
    }
  },

  async persistDraft(version) {
    const { form, editId } = this.data
    try {
      this.draftId = await saveDraft(editId, form, this.userId, this.draftId)
      this.saveErrorCode = null
      if (version !== this.editVersion) return false
      this.dirty = false
      if (!this.disposed) this.setData({ draftStatus: '草稿已保存到本机', draftError: '' })
      return true
    } catch (error) {
      this.saveErrorCode = error.code
      if (!this.disposed) this.setData({ draftError: '草稿未保存：' + messageOf(error), draftStatus: '' })
      return false
    }
  },

  onHide() {
    this.visible = false
    this.revision = (this.revision || 0) + 1
    return this.flush()
  },

  onUnload() {
    this.disposed = true
    return this.onHide()
  },

  async submit() {
    if (this.data.busy || !this.ready || this.data.step !== 'form' || this.data.formStep !== 3) return
    this.setData({ busy: true, error: '', choiceMenu: null })
    clearTimeout(this.timer)
    try {
      const match = matchActivities(this.data.form)
      if (match.conflicts.length || match.reason) {
        this.setData({ conflicts: match.conflicts, error: match.conflicts.length ? '请调整条件或移除以下项目后再生成。' : match.reason })
        await this.flush()
        return
      }
      const id = await saveParty(this.data.form, this.data.editId, this.userId, this.draftId)
      this.draftId = ''
      this.dirty = false
      const form = emptyForm()
      this.setData({
        form, ...preview(form), editId: '', copied: false, step: 'form', formStep: 1, categories: [],
        focused: '', keyboardHeight: 0, fieldTarget: '', showPreferences: false,
        picked: [], conflicts: [], draftStatus: '填写后自动保存到本机', draftError: ''
      })
      // 下次回到创建页要重新读取新建草稿，尤其是刚刚完成编辑的情况。
      this.ready = false
      wx.navigateTo({
        url: '/pages/plans/plans?partyId=' + id,
        fail: () => {
          this.ready = true
          this.setData({ error: '已保存，请从「我的」打开方案' })
        }
      })
    } catch (error) {
      // 填写期间可能跨过开始时间，定位到对应步骤让用户修正。
      const formStep = ['PEOPLE', 'BUDGET', 'DATE', 'TIME', 'PAST'].includes(error.code) ? 2 : this.data.formStep
      this.setData({ formStep, error: messageOf(error) })
      await this.flush()
    } finally {
      this.setData({ busy: false })
    }
  }
})
