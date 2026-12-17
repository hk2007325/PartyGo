// 原生 tabBar 跳转不带查询参数。仅把本次入口传给创建页，消费后立即清空。
let pending = null

function openCreate(options = {}) {
  if (pending) return
  pending = options
  wx.switchTab({
    url: '/pages/create/create',
    fail() {
      if (pending !== options) return
      pending = null
      wx.showToast({ title: '无法打开创建页，请重试', icon: 'none' })
    }
  })
}

function takeEntry() {
  const entry = pending
  pending = null
  return entry
}

module.exports = { openCreate, takeEntry }
