// 某些运行环境没有拆分后的系统接口，或在启动时暂时返回空值。
function readInfo(name) {
  try {
    return typeof wx[name] === 'function' ? wx[name]() || {} : {}
  } catch (error) {
    return {}
  }
}

Component({
  options: {
    multipleSlots: true // 在组件定义时的选项中启用多slot支持
  },
  /**
   * 组件的属性列表
   */
  properties: {
    brand: Boolean,
    extClass: {
      type: String,
      value: ''
    },
    title: {
      type: String,
      value: ''
    },
    background: {
      type: String,
      value: ''
    },
    color: {
      type: String,
      value: ''
    },
    back: {
      type: Boolean,
      value: true
    },
    loading: {
      type: Boolean,
      value: false
    },
    homeButton: {
      type: Boolean,
      value: false,
    },
    animated: {
      // 显示隐藏的时候opacity动画效果
      type: Boolean,
      value: true
    },
    show: {
      // 显示隐藏导航，隐藏的时候navigation-bar的高度占位还在
      type: Boolean,
      value: true,
      observer: '_showChange'
    },
    // back为true的时候，返回的页面深度
    delta: {
      type: Number,
      value: 1
    },
  },
  /**
   * 组件的初始数据
   */
  data: {
    displayStyle: ''
  },
  lifetimes: {
    attached() {
      const rect = readInfo('getMenuButtonBoundingClientRect')
      const device = readInfo('getDeviceInfo')
      const win = readInfo('getWindowInfo')
      const legacy = device.platform && win.windowWidth && (win.safeArea || win.statusBarHeight)
        ? {} : readInfo('getSystemInfoSync')
      const platform = device.platform || legacy.platform
      const width = win.windowWidth || legacy.windowWidth
      const area = win.safeArea || legacy.safeArea
      const top = Math.max(0, ...[area && area.top, win.statusBarHeight, legacy.statusBarHeight].filter(Number.isFinite))
      // 胶囊坐标无效时仍为左右两边预留等宽区域，避免整个标题被挤出屏幕。
      const inset = Number.isFinite(width) && Number.isFinite(rect.left) && rect.left > width / 2 && rect.left < width
        ? (width - rect.left) + 'px' : '192rpx'
      this.setData({
        ios: platform !== 'android',
        innerPaddingRight: 'padding-right: ' + inset,
        leftWidth: 'width: ' + inset,
        safeAreaTop: top ? `height: calc(var(--height) + ${top}px); padding-top: ${top}px` : ''
      })
    },
  },
  /**
   * 组件的方法列表
   */
  methods: {
    _showChange(show) {
      const animated = this.data.animated
      let displayStyle = ''
      if (animated) {
        displayStyle = `opacity: ${show ? '1' : '0'
          };transition:opacity 0.18s;`
      } else {
        displayStyle = `display: ${show ? '' : 'none'}`
      }
      this.setData({
        displayStyle
      })
    },
    home() {
      wx.switchTab({ url: '/pages/home/home' })
    },
    back() {
      const data = this.data
      if (data.delta && getCurrentPages().length <= data.delta) {
        this.home()
      } else if (data.delta) {
        wx.navigateBack({
          delta: data.delta
        })
      }
      this.triggerEvent('back', { delta: data.delta }, {})
    }
  },
})
