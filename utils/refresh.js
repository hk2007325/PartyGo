const { messageOf } = require('./errors')

// 前台在最近的投票截止或聚会结束时刷新。长定时器分段，后台恢复由 onShow 重新读取。
function scheduleRefresh(page, refreshAt) {
  clearTimeout(page.deadlineTimer)
  if (!page.visible || !refreshAt) return
  const delay = Math.min(2147483000, Math.max(1, refreshAt - Date.now() + 10))
  page.deadlineTimer = setTimeout(() => page.reload(), delay)
}

function visibility() {
  return {
    onShow() {
      this.visible = true
      return this.reload()
    },
    onHide() {
      this.visible = false
      clearTimeout(this.deadlineTimer)
    },
    onUnload() {
      this.onHide()
    }
  }
}

// 同一时刻只展示最后一次读取的结果，切换身份后不能让旧请求覆盖新列表。
function recordPage(read, present) {
  return {
    ...visibility(),
    async reload() {
      scheduleRefresh(this)
      const revision = this.revision = (this.revision || 0) + 1
      this.setData({ loading: true, error: '' })
      try {
        const records = await read()
        if (revision !== this.revision) return
        if (present) present.call(this, records)
        else this.setData(records)
        scheduleRefresh(this, records.refreshAt)
      } catch (error) {
        if (revision === this.revision) this.setData({ error: messageOf(error) })
      } finally {
        if (revision === this.revision) this.setData({ loading: false })
      }
    }
  }
}

module.exports = { scheduleRefresh, visibility, recordPage }
