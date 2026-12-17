const storage = require('./storage')
const { currentUser, partyAccess, identityView } = require('./identity')
const { ownedParty, findParty } = require('./polls')
const { requireEditable, stateView, validParty } = require('./party-state')
const { emptyForm, yuan } = require('../utils/party-form')
const { LOCAL_USER_ID } = require('../config/index')
const { fail } = require('../utils/errors')

function defaultKey(id, userId) {
  return id || (userId === LOCAL_USER_ID ? 'new' : 'new_' + userId)
}

function formFromParty(party) {
  const form = emptyForm()
  for (const key of Object.keys(form)) {
    if (typeof party[key] === typeof form[key]) form[key] = party[key]
  }
  form.people = String(party.people)
  form.budget = yuan(party.budgetType === 'perPerson' ? party.perPersonCents : party.budgetCents)
  if (party.city) {
    form.region = [party.province, party.city, party.district]
  } else {
    form.meetingPoint = party.location || ''
    form.requirements = [party.timeText, party.preference].filter(Boolean).join('；')
  }
  return form
}

function validForm(form) {
  const initial = emptyForm()
  return !!form && Array.isArray(form.preferences) && form.preferences.every(v => typeof v === 'string') &&
    Array.isArray(form.venueIds) && form.venueIds.every(id => typeof id === 'string') &&
    Array.isArray(form.region) && form.region.length === 3 && form.region.every(v => typeof v === 'string') &&
    Object.keys(initial).every(key => typeof initial[key] === typeof form[key])
}

// 兼容旧版直接以 new、新建用户键或聚会 ID 保存的表单。按归属判断，不信任页面传来的键。
function personalDraft(data, key, userId) {
  if (!data.drafts || !Object.prototype.hasOwnProperty.call(data.drafts, key)) return null
  const raw = data.drafts[key]
  const source = data.parties.find(p => p.id === key)
  if (source ? source.ownerId !== userId : key !== defaultKey('', userId) &&
      !(key.startsWith('copy_') && raw && raw.ownerId === userId)) return null
  if (raw && raw.ownerId && raw.ownerId !== userId) return null
  const saved = raw && raw.form ? raw.form : raw
  // v0.1.0 草稿没有选场地的字段，读取时兼容，不改写原始缓存。
  const form = saved && { venueIds: [], ...saved }
  // 原聚会已锁定时，编辑草稿仍可用来新建，但不能写回原聚会。
  const editId = source && validParty(source) && stateView(source).editable ? source.id : ''
  return {
    key, editId, source: !!source, form, valid: validForm(form),
    updatedAt: raw && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
  }
}

function checkDraft(data, key, userId) {
  const draft = personalDraft(data, key, userId)
  if (!draft) fail('DRAFT_MISSING', '草稿已删除或不属于当前用户，请重新打开')
  if (!draft.valid) fail('DRAFT', '草稿格式异常，可在「我的聚会」中删除该草稿')
  return draft
}

function formForUser(data, userId, id, draftId) {
  const key = draftId || defaultKey(id, userId)
  const party = id && ownedParty(data, id)
  if (party) requireEditable(party)
  if (draftId || Object.prototype.hasOwnProperty.call(data.drafts || {}, key)) {
    const draft = checkDraft(data, key, userId)
    return { form: draft.form, restored: true, userId, editId: draft.editId, draftId: key }
  }
  return { form: party ? formFromParty(party) : emptyForm(), restored: false, userId, editId: id, draftId: '' }
}

async function loadForm(id = '', draftId = '', resumeUserId = '') {
  // 身份与草稿共用同一次读取，返回常驻 tab 时不能沿用上一位用户的编辑入口。
  const data = await storage.read()
  const { userId, nickname, development } = identityView(data)
  const resume = resumeUserId && resumeUserId === userId
  if (resumeUserId && !resume) id = draftId = ''
  let loaded
  try {
    loaded = formForUser(data, userId, id, draftId)
  } catch (error) {
    if (!resume || !['DRAFT_MISSING', 'ENDED', 'CANCELLED', 'LOCKED', 'POLL_OPEN'].includes(error.code)) throw error
    loaded = formForUser(data, userId, '', '')
  }
  return { ...loaded, nickname, development }
}

function writableKey(data, id, actor, draftId) {
  const userId = currentUser(data).id
  if (actor && actor !== userId) fail('SESSION', '身份已切换，请重新打开创建页')
  if (id) requireEditable(ownedParty(data, id))
  const key = draftId || defaultKey(id, userId)
  if (draftId || Object.prototype.hasOwnProperty.call(data.drafts || {}, key)) {
    const draft = checkDraft(data, key, userId)
    if (draft.editId !== id) fail('DRAFT_CHANGED', '聚会状态已改变，请从我的聚会重新打开草稿')
  }
  return key
}

function saveDraft(id, form, actor, draftId = '') {
  return storage.update(data => {
    const key = writableKey(data, id, actor, draftId)
    if (!validForm(form)) fail('DRAFT', '草稿格式异常，未覆盖已保存的内容')
    if (!data.drafts) data.drafts = {}
    data.drafts[key] = { ownerId: currentUser(data).id, form, updatedAt: Date.now() }
    return key
  })
}

function removeDraft(key, updatedAt) {
  return storage.update(data => {
    const draft = personalDraft(data, key, currentUser(data).id)
    if (!draft || draft.updatedAt !== updatedAt) fail('DRAFT_CHANGED', '草稿已变更或不存在，请刷新后重试')
    delete data.drafts[key]
  })
}

function copyParty(id) {
  return storage.update(data => {
    const party = findParty(data, id)
    const ownerId = currentUser(data).id
    if (!partyAccess(data, ownerId).personal(party)) {
      fail('OWNER', '只能复制自己发起或参与的聚会')
    }
    // 仅复制表单字段，日期重新选择，投票、锁定状态和行程全部留在原记录中。
    const form = formFromParty(party)
    form.date = ''
    if (!validForm(form)) fail('INVALID_PARTY', '原聚会信息不完整，无法复制')
    const key = 'copy_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12)
    if (!data.drafts) data.drafts = {}
    if (data.drafts[key]) fail('ID', '草稿编号重复，请重试')
    data.drafts[key] = { ownerId, form, updatedAt: Date.now() }
    return key
  })
}

module.exports = { loadForm, saveDraft, writableKey, personalDraft, removeDraft, copyParty }
