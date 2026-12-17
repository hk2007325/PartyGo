const partyPage = require('../../utils/party-page')
const { castVote } = require('../../services/polls')

Page(partyPage({
  vote: true,
  methods: {
    async choose(event) {
      const { party, poll } = this.data
      const planId = event.currentTarget.dataset.id
      if (!poll || !poll.canVote) return
      const saved = await this.applyChange(() => castVote(party.id, poll.id, planId))
      if (!saved) return
      wx.redirectTo({
        url: '/pages/result/result?partyId=' + party.id,
        fail: () => wx.showToast({ title: '投票已保存', icon: 'success' })
      })
    }
  }
}))
