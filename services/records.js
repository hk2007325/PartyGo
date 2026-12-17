const storage = require('./storage')
const { identityView, partyAccess } = require('./identity')
const { LABELS, stateView, validParty, matchesPoll, completeBallot } = require('./party-state')
const { personalDraft } = require('./drafts')
const { tally } = require('./polls')
const { yuan, calculateBudget } = require('../utils/party-form')

const categories = [
  { key: 'created', label: '我发起的' },
  { key: 'joined', label: '我参与的' },
  { key: 'all', label: '全部聚会' }
]
const statuses = [{ key: 'all', label: '全部状态' }].concat(
  Object.keys(LABELS).map(key => ({ key, label: LABELS[key] }))
)

// 草稿允许尚未填完。只展示能从有效输入算出的预算，不把空值当作零元。
function draftInfo(form) {
  if (!form) return {}
  let budget = {}
  try {
    budget = calculateBudget(form.people, form.budgetType, form.budget)
  } catch (error) {
    if (error.code !== 'PEOPLE' && error.code !== 'BUDGET') throw error
  }
  return {
    time: [form.date, [form.startTime, form.endTime].filter(Boolean).join(' - ')].filter(Boolean).join(' '),
    location: form.region.slice(1).join(''), people: form.people,
    perPerson: budget.perPersonCents ? yuan(budget.perPersonCents) : '',
    totalBudget: budget.budgetCents ? yuan(budget.budgetCents) : ''
  }
}

function draftRecord(draft) {
  const f = draft.valid ? draft.form : null
  const title = f ? f.title.trim() || '未命名聚会' : '草稿数据异常'
  const description = f ? [f.type, f.region.slice(1).join(''), f.people && f.people + ' 人', f.date]
    .filter(Boolean).join(' · ') : '无法读取表单，原数据仍保存在本机。'
  return {
    id: 'draft:' + draft.key, draftKey: draft.key, mine: true, joined: false,
    status: 'draft', statusLabel: LABELS.draft, title, description, invalid: !f,
    role: draft.editId ? '修改已有聚会' : draft.source ? '原聚会已锁定，继续将另存为新聚会' :
      draft.key.startsWith('copy_') ? '历史副本' : '新建聚会',
    ...draftInfo(f), updatedAt: draft.updatedAt
  }
}

function record(party, poll, viewer, votedAt, hasPlan, hasFinal) {
  const state = stateView(party, poll)
  const mine = party.ownerId === viewer.userId
  const joined = votedAt !== undefined
  const voting = party.status === 'voting' && poll && poll.status === 'open'
  const role = mine ? '我发起的' : joined ? '我参与的' : voting ? '本机可参与' : '本机模拟记录'
  const time = party.date ? party.date + ' ' + party.startTime + '–' + party.endTime : party.timeText || '时间待补充'
  let action = '查看记录'
  let url = '/pages/plans/plans?partyId=' + party.id
  if (voting) {
    action = '进入投票'
    url = '/pages/vote/vote?partyId=' + party.id
  } else if (hasFinal) {
    action = '查看最终行程'
    url = '/pages/detail/detail?partyId=' + party.id + '&planId=' + party.selectedPlanId
  } else if (party.status === 'pending') {
    action = '查看投票结果'
    url = '/pages/result/result?partyId=' + party.id
  } else if (party.status === 'planning') {
    action = hasPlan ? '查看方案' : mine ? '调整聚会条件' : '查看记录'
  }
  return {
    id: party.id, title: party.title, status: party.status, statusLabel: state.statusLabel,
    location: party.location, people: party.people, totalBudget: yuan(party.budgetCents),
    perPerson: yuan(Math.round(party.budgetCents / party.people)),
    role, mine, joined, time, description: [party.location, party.people + ' 人', '预算 ¥' + yuan(party.budgetCents)]
      .filter(Boolean).join(' · '),
    action, url, direct: !url.startsWith('/pages/plans/'), canCancel: mine && state.cancellable, canCopy: mine || joined,
    votedAt: votedAt || 0, updatedAt: Math.max(party.updatedAt || party.createdAt || 0, votedAt || 0),
    refreshAt: state.refreshAt,
    warning: (party.status === 'confirmed' || party.selectedPlanId) && !hasFinal ? '原方案信息不完整，可查看聚会记录。' :
      !hasPlan ? '暂无可用方案' : ''
  }
}

async function readRecords() {
  const data = await storage.read()
  const viewer = identityView(data)
  const { polls, votes, visible } = partyAccess(data, viewer.userId)
  // 列表只展示开放轮次。按轮次归集一次，避免每张卡片反复扫描所有选票和历史轮次。
  const votesByPoll = new Map()
  for (const poll of data.polls) {
    if (poll.status === 'open') votesByPoll.set(poll.id, [])
  }
  if (votesByPoll.size) {
    for (const vote of data.votes) {
      const votes = votesByPoll.get(vote.pollId)
      if (votes) votes.push(vote)
    }
  }
  const planIds = new Map()
  const items = []
  let skipped = 0
  let refreshAt = null
  for (const plan of data.plans) {
    if (plan.status !== 'candidate') continue
    if (!planIds.has(plan.partyId)) planIds.set(plan.partyId, new Set())
    planIds.get(plan.partyId).add(plan.id)
  }
  for (const party of data.parties) {
    const poll = polls.get(party.currentPollId)
    const ids = planIds.get(party.id) || new Set()
    if (!validParty(party) || !matchesPoll(party, poll) || !completeBallot(poll, ids)) {
      skipped++
      continue
    }
    const votedAt = votes.get(party.id)
    if (!visible(party)) continue
    const item = record(party, poll, viewer, votedAt, ids.size > 0, ids.has(party.selectedPlanId))
    // 首页和投票详情使用同一份去重、改票后的统计，不写入聚会模型。
    if (item.status === 'voting') {
      const { total, expected, progress, deadline, myChoice } = tally(votesByPoll.get(poll.id), poll, viewer.userId)
      item.poll = { total, expected, progress, deadline, voted: !!myChoice }
    }
    items.push(item)
    if (item.refreshAt && (!refreshAt || item.refreshAt < refreshAt)) refreshAt = item.refreshAt
  }
  for (const key of Object.keys(data.drafts || {})) {
    const draft = personalDraft(data, key, viewer.userId)
    if (draft) items.push(draftRecord(draft))
  }
  items.sort((a, b) => b.updatedAt - a.updatedAt)
  return { viewer, items, refreshAt, warning: skipped ? '有 ' + skipped + ' 条聚会数据异常，已保留原记录并暂时跳过。' : '' }
}

function filterRecords(items, category, status) {
  return items.filter(item => (category === 'all' || (category === 'created' ? item.mine : item.joined)) &&
    (status === 'all' || status === item.status))
}

async function listMine() {
  return (await readRecords()).items
}

async function homeRecords() {
  const { items, refreshAt, warning } = await readRecords()
  const voting = items.filter(item => item.status === 'voting')
  const recent = items.filter(item => item.joined).sort((a, b) => b.votedAt - a.votedAt).slice(0, 3)
  return { voting, recent, refreshAt, warning }
}

module.exports = { categories, statuses, readRecords, filterRecords, listMine, homeRecords }
