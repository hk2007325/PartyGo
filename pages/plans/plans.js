const partyPage = require('../../utils/party-page')
const { regenerate } = require('../../services/party')
const { openCreate } = require('../../utils/open-create')

Page(partyPage({
  methods: {
    toggleConditions() {
      this.setData({ showConditions: !this.data.showConditions })
    },
    toggleVoting() {
      this.setData({ votingSetup: !this.data.votingSetup, scrollTarget: '' })
    },
    openVoting() {
      this.setData({ votingSetup: true, scrollTarget: '' }, () => this.setData({ scrollTarget: 'voting-setup' }))
    },
    regenerate() {
      return this.applyChange(() => regenerate(this.data.party.id))
    },
    editParty() {
      openCreate({ id: this.data.party.id })
    }
  }
}))
