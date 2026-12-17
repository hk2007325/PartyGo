const { MAX_PEOPLE, MAX_BUDGET_YUAN } = require('../config/index')
const { TYPES, PREFERENCES, ENVIRONMENTS, TRANSPORT } = require('../config/party-options')
const { fail } = require('./errors')

function emptyForm() {
  return {
    title: '', type: '', region: ['广东省', '深圳市', '南山区'], meetingPoint: '',
    people: '', budgetType: 'total', budget: '', date: '', startTime: '', endTime: '',
    preferences: ['不限'], venueIds: [], environment: '不限', transport: '不限', requirements: ''
  }
}

function yuan(cents) {
  return (cents / 100).toFixed(2)
}

function calculateBudget(people, budgetType, amount) {
  if (!['string', 'number'].includes(typeof people) ||
      !/^[1-9]\d*$/.test(people) || Number(people) > MAX_PEOPLE) {
    fail('PEOPLE', '人数须为 1 至 ' + MAX_PEOPLE + ' 的整数')
  }
  if (!['string', 'number'].includes(typeof amount) ||
      !['total', 'perPerson'].includes(budgetType) || !/^\d+(\.\d{1,2})?$/.test(amount)) {
    fail('BUDGET', '请输入预算金额，最多两位小数')
  }
  // 直接把元和角分转成整数，避免浮点乘法误差。均摊时仅对展示值取整。
  const [whole, fraction = ''] = String(amount).split('.')
  const amountCents = Number(whole) * 100 + Number((fraction + '00').slice(0, 2))
  const budgetCents = budgetType === 'total' ? amountCents : amountCents * Number(people)
  if (amountCents < 1 || budgetCents < 100 || budgetCents > MAX_BUDGET_YUAN * 100) {
    fail('BUDGET', '总预算须在 1 至 ' + MAX_BUDGET_YUAN + ' 元之间')
  }
  return { budgetCents, perPersonCents: Math.round(budgetCents / Number(people)) }
}

function minutes(time) {
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail('TIME', '请选择开始和结束时间')
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
}

function calculateDuration(start, end) {
  const duration = minutes(end) - minutes(start)
  if (duration <= 0) fail('TIME', '结束时间须晚于开始时间，暂不支持跨天')
  return duration
}

function durationLabel(value) {
  const hours = Math.floor(value / 60)
  const rest = value % 60
  return [hours && hours + ' 小时', rest && rest + ' 分钟'].filter(Boolean).join(' ')
}

// 使用设备本地日期，避免 UTC 转换导致凌晨日期少一天。
function localDate(now = new Date()) {
  const pad = n => ('0' + n).slice(-2)
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate())
}

// 分步表单和最终提交复用同一组校验，切换步骤不修改表单。
function validateBasic(form) {
  if (!form || typeof form.title !== 'string') fail('TITLE', '请填写聚会名称')
  const title = form.title.trim()
  if (!title) fail('TITLE', '请填写聚会名称')
  if (Array.from(title).length > 30) fail('TITLE', '聚会名称不能超过 30 个字')
  if (typeof form.meetingPoint !== 'string' || Array.from(form.meetingPoint).length > 80 ||
      typeof form.requirements !== 'string' || Array.from(form.requirements).length > 300) {
    fail('TEXT', '请检查集合地点和特殊需求，分别限 80 字和 300 字')
  }
  if (!TYPES.includes(form.type)) fail('TYPE', '请选择聚会类型')
  if (!Array.isArray(form.region) || form.region.length !== 3 ||
      !form.region.every(part => typeof part === 'string' && part.trim())) {
    fail('REGION', '请选择城市及行政区')
  }
  return title
}

function validateSchedule(form, now = new Date()) {
  const budget = calculateBudget(form.people, form.budgetType, form.budget)
  if (typeof form.date !== 'string') fail('DATE', '请选择有效日期')
  const [year, month, day] = form.date.split('-').map(Number)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date) ||
      localDate(new Date(year, month - 1, day)) !== form.date || form.date < localDate(now)) {
    fail('DATE', '请选择今天或以后的有效日期')
  }
  const durationMinutes = calculateDuration(form.startTime, form.endTime)
  if (form.date === localDate(now) && minutes(form.startTime) <= now.getHours() * 60 + now.getMinutes()) {
    fail('PAST', '今天的开始时间须晚于当前时间')
  }
  return { budget, durationMinutes }
}

function validateForm(form, now = new Date()) {
  const title = validateBasic(form)
  const [province, city, district] = form.region
  const { budget, durationMinutes } = validateSchedule(form, now)
  const preferences = form.preferences
  const venueIds = form.venueIds === undefined ? [] : form.venueIds
  if (!Array.isArray(venueIds) || !venueIds.every(id => typeof id === 'string' && id) ||
      new Set(venueIds).size !== venueIds.length) fail('VENUES', '请选择有效的活动')
  if (!Array.isArray(preferences) || !preferences.length || new Set(preferences).size !== preferences.length ||
      !preferences.every(p => PREFERENCES.includes(p)) ||
      (preferences.includes('不限') && preferences.length > 1) ||
      !ENVIRONMENTS.includes(form.environment) || !TRANSPORT.includes(form.transport)) {
    fail('OPTIONS', '请检查活动偏好、环境和交通方式')
  }
  return {
    title, type: form.type, province, city, district, location: city + district,
    meetingPoint: form.meetingPoint.trim(), people: Number(form.people),
    budgetType: form.budgetType, ...budget, date: form.date, startTime: form.startTime,
    endTime: form.endTime, durationMinutes, preferences: preferences.slice(), venueIds: venueIds.slice(),
    environment: form.environment, transport: form.transport, requirements: form.requirements.trim()
  }
}

module.exports = { emptyForm, yuan, calculateBudget, minutes, calculateDuration, durationLabel, localDate, validateBasic, validateSchedule, validateForm }
