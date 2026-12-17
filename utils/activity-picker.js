const { messageOf } = require('./errors')

const PAGE_SIZE = 3

// 创建页与时间轴共用同一个展开菜单。只把当页三个候选发往视图层。
function activityPicker(load, select) {
  return {
    toggleAlternatives(event) {
      if (this.data.busy) return
      const id = event.currentTarget.dataset.id
      if (this.data.choiceMenu && this.data.choiceMenu.id === id) {
        this.setData({ choiceMenu: null })
        return
      }
      try {
        this.alternatives = load(this.data, id)
        this.showOptions(id, 0)
      } catch (error) {
        this.setData({ choiceMenu: null })
        wx.showToast({ title: messageOf(error), icon: 'none' })
      }
    },
    showOptions(id, offset) {
      const count = this.alternatives.length
      const items = this.alternatives.slice(offset, offset + PAGE_SIZE)
      this.setData({ choiceMenu: { id, items, offset, count } })
    },
    nextAlternatives() {
      const menu = this.data.choiceMenu
      if (this.data.busy || !menu) return
      const offset = menu.offset + PAGE_SIZE
      this.showOptions(menu.id, offset < menu.count ? offset : 0)
    },
    chooseAlternative(event) {
      const menu = this.data.choiceMenu
      if (this.data.busy || !menu) return
      const option = menu.items.find(item => item.id === event.currentTarget.dataset.id)
      if (option) return select.call(this, menu.id, option)
    }
  }
}

module.exports = activityPicker
