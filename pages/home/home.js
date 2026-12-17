const { TYPES } = require('../../config/party-options')
const { openCreate } = require('../../utils/open-create')
const { homeRecords } = require('../../services/records')
const { recordPage } = require('../../utils/refresh')

const scenes = [
  ['同学聚会', 'school'], ['朋友聚会', 'friends'], ['生日派对', 'cake'],
  ['社团团建', 'club'], ['情侣约会', 'date'], ['更多场景', 'more']
].map(([name, icon]) => ({ name, icon }))

Page({
  ...recordPage(homeRecords),
  data: { scenes, loading: true, error: '', voting: [], recent: [] },
  start(event) {
    const type = event.currentTarget.dataset.type
    if (!type || TYPES.includes(type)) return openCreate({ type: type || '' })
    const others = TYPES.filter(name => !scenes.some(scene => scene.name === name))
    wx.showActionSheet({
      itemList: others,
      success: ({ tapIndex }) => openCreate({ type: others[tapIndex] })
    })
  }
})
