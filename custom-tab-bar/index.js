const tabs = [
  { path: 'pages/home/home', icon: 'home', label: '首页' },
  { path: 'pages/create/create', icon: 'plus', label: '创建聚会' },
  { path: 'pages/mine/mine', icon: 'mine', label: '我的' }
]

Component({
  data: { tabs, selected: 0 },
  lifetimes: {
    attached() { this.sync() }
  },
  pageLifetimes: {
    show() { this.sync() }
  },
  methods: {
    // 以实际页面为准，场景预填、返回和直接打开 tab 都能同步。
    sync(route) {
      const pages = getCurrentPages()
      const current = pages[pages.length - 1]
      const selected = tabs.findIndex(tab => tab.path === (route || (current && current.route)))
      if (selected >= 0 && selected !== this.data.selected) this.setData({ selected })
    },
    switchPage(event) {
      const index = Number(event.currentTarget.dataset.index)
      if (!tabs[index] || index === this.data.selected || this.switching) return
      this.switching = true
      wx.switchTab({
        url: '/' + tabs[index].path,
        fail: () => wx.showToast({ title: '无法切换页面，请重试', icon: 'none' }),
        complete: () => { this.switching = false }
      })
    }
  }
})
