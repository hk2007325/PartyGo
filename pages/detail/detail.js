const partyPage = require('../../utils/party-page')
const activityPicker = require('../../utils/activity-picker')
const { planAlternatives, replaceActivity } = require('../../services/party')

Page(partyPage({
  detail: true,
  methods: activityPicker(planAlternatives, function confirmReplacement(activityId, option) {
    const { party, plan } = this.data
    wx.showModal({
      title: '更换这一站？',
      content: option.name + '（' + option.start + ' - ' + option.end + '）\n全程约 ¥' +
        Number(option.planTotal) + '，人均约 ¥' + Number(option.planPerPerson) + '。转场共 ' +
        option.travel + ' 分钟，' + option.finish + ' 结束。\n只更新这套行程，重新生成时仍按原条件匹配。',
      confirmText: '确认更换',
      confirmColor: '#C94400',
      success: async res => {
        if (!res.confirm) return
        const saved = await this.applyChange(() =>
          replaceActivity(party.id, plan.id, activityId, option.id, party.generation))
        if (saved) wx.showToast({ title: '行程已更新', icon: 'success' })
      }
    })
  })
}))
