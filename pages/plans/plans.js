const partyPage = require('../../utils/party-page')
const { regenerate } = require('../../services/party')
const { openCreate } = require('../../utils/open-create')

Page(partyPage({
  methods: {
    regenerate() {
      return this.applyChange(() => regenerate(this.data.party.id))
    },
    editParty() {
      openCreate({ id: this.data.party.id })
    }
  }
}))
