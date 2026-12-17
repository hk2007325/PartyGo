const { TYPES } = require('../../config/party-options')
const { openCreate } = require('../../utils/open-create')
const { homeRecords } = require('../../services/records')
const { recordPage } = require('../../utils/refresh')

Page({
  ...recordPage(homeRecords),
  data: { types: TYPES, loading: true, error: '', voting: [], recent: [] },
  start(event) {
    openCreate({ type: event.currentTarget.dataset.type || '' })
  }
})
