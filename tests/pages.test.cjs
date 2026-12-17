const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const app = require('../app.json')
const root = path.resolve(__dirname, '..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

// 递归读取页面引用的模板，检查绑定是否真的在当页注册。此检查不模拟 Skyline 排版。
function templates(file) {
  const source = read(file)
  const parts = [source]
  for (const [, src] of source.matchAll(/<(?:include|import)\s+src="([^"]+)"/g)) {
    parts.push(templates(path.join(path.dirname(file), src)))
  }
  return parts.join('\n')
}

test('八页注册、三个底部入口、导航目标和模板事件绑定', t => {
  const pages = new Set(app.pages)
  const tabs = app.tabBar.list.map(tab => tab.pagePath)
  assert.equal(pages.size, 8)
  assert.ok(pages.has('pages/share/share'))
  assert.deepEqual(tabs, ['pages/home/home', 'pages/create/create', 'pages/mine/mine'])
  assert.equal(app.pages[0], tabs[0])
  assert.equal(app.renderer, 'skyline')
  assert.equal(app.componentFramework, 'glass-easel')
  assert.equal(app.window.navigationStyle, 'custom')
  let page
  let component
  let bindings = 0
  let buttons = 0
  let links = 0
  global.Page = def => { page = def }
  global.Component = def => { component = def }
  t.after(() => { delete global.Page; delete global.Component })
  function checkEvents(file, text, target) {
    for (const [, handler] of text.matchAll(/\b(?:bind|catch):?\w+=["']([\w$]+)["']/g)) {
      assert.equal(typeof target[handler], 'function', file + ' 缺少 ' + handler)
      bindings++
    }
    for (const [tag] of text.matchAll(/<button\b(?:[^">]|"[^"]*")*>/g)) {
      assert.match(tag, /\b(?:bind:?tap|catch:?tap|open-type)=/)
      buttons++
    }
  }
  const nav = app.usingComponents['navigation-bar'].slice(1)
  require(path.join(root, nav))
  checkEvents(nav, templates(nav + '.wxml'), component.methods)
  assert.match(templates(nav + '.wxml'), /bindtap="back"[^>]*>\s*<image[^>]+back\.png/)
  for (const file of pages) {
    const markup = templates(file + '.wxml')
    assert.equal(JSON.parse(read(file + '.json')).disableScroll, true)
    read(file + '.wxss')
    assert.match(markup, /<navigation-bar /)
    assert.match(markup, /<scroll-view [^>]*scroll-y[^>]*type="list"/)
    page = null
    require(path.join(root, file))
    assert.equal(typeof page.onShow, 'function')
    checkEvents(file, markup, page)
    for (const [tag, url] of markup.matchAll(/<navigator\b[^>]*?\burl="([^"]+)"[^>]*>/g)) {
      if (url === '{{item.url}}') continue // 记录服务生成的链接另做流程测试
      const target = url.split('?')[0].slice(1)
      assert.ok(pages.has(target), url)
      assert.equal(tag.includes('open-type="switchTab"'), tabs.includes(target), tag)
      if (!tabs.includes(target)) assert.match(url, /[?&]partyId=\{\{[^}]+\}\}/)
      if (target === 'pages/detail/detail') assert.match(url, /&planId=\{\{[^}]+\}\}/)
      links++
    }
  }
  t.diagnostic(bindings + ' 个事件绑定，' + buttons + ' 个按钮，' + links + ' 个静态导航目标（按引用页计）')
})

test('底部入口参数只消费一次，跳转失败不会遗留旧草稿编号', t => {
  const { openCreate, takeEntry } = require('../utils/open-create')
  let request
  let toast
  global.wx = { switchTab(options) { request = options }, showToast({ title }) { toast = title } }
  t.after(() => { delete global.wx })
  for (const entry of [{ type: '生日派对' }, { id: 'party_1' }, { draftId: 'copy_1' }]) {
    openCreate(entry)
    assert.equal(request.url, '/pages/create/create')
    assert.deepEqual(takeEntry(), entry)
    assert.equal(takeEntry(), null)
  }
  openCreate({ draftId: 'copy_2' })
  request.fail()
  assert.ok(toast)
  assert.equal(takeEntry(), null)
})

test('自定义底栏同步三条路由，连点加号和重复选中不再跳转，失败可重试', t => {
  const { syncTabBar } = require('../utils/refresh')
  let component
  let route = app.pages[0]
  let failure
  const requests = []
  global.Component = def => { component = def }
  global.getCurrentPages = () => [{ route }]
  global.wx = {
    switchTab(options) { requests.push(options) },
    showToast({ title }) { failure = title }
  }
  t.after(() => { delete global.Component; delete global.getCurrentPages; delete global.wx })
  require('../custom-tab-bar/index')
  const bar = { ...component.methods, data: { ...component.data }, setData(patch) { Object.assign(this.data, patch) } }
  assert.equal(app.tabBar.custom, true)
  assert.deepEqual(bar.data.tabs.map(tab => tab.path), app.tabBar.list.map(tab => tab.pagePath))
  const markup = read('custom-tab-bar/index.wxml')
  assert.match(markup, /aria-label=/)
  assert.match(markup, /plus\.png/)
  for (const tab of bar.data.tabs) {
    const suffixes = tab.icon === 'plus' ? [''] : ['', '-on']
    for (const suffix of suffixes) assert.ok(fs.existsSync(path.join(root, 'assets/icons/' + tab.icon + suffix + '.png')))
  }
  const click = index => bar.switchPage({ currentTarget: { dataset: { index } } })
  component.lifetimes.attached.call(bar)
  click(0)
  click(1)
  click(1)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/pages/create/create')
  requests[0].fail()
  requests[0].complete()
  assert.ok(failure)
  assert.equal(bar.data.selected, 0)
  click(1)
  requests[1].complete()
  route = app.pages[1]
  component.pageLifetimes.show.call(bar)
  click(1)
  assert.equal(requests.length, 2)
  assert.equal(bar.data.selected, 1)
  let deliver
  syncTabBar({ route: app.pages[2], getTabBar(callback) { deliver = callback } })
  deliver(bar)
  assert.equal(bar.data.selected, 2)
  syncTabBar({ route: app.pages[0], getTabBar: () => bar })
  assert.equal(bar.data.selected, 0)
})

test('显示金额去除尾零，状态筛选用本地箭头，页面与模板没有损坏的 UTF-8 或图标字符', () => {
  const fmt = require('../utils/format.wxs')
  assert.deepEqual(['0.00', '500.00', '99.50', '0.01', '100000.00', ''].map(fmt.money),
    ['0', '500', '99.5', '0.01', '100000', ''])
  const mine = read('pages/mine/mine.wxml')
  assert.match(mine, /statuses\[statusIndex\]\.label/)
  assert.match(mine, /assets\/icons\/down\.png/)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const page of app.pages.concat(['custom-tab-bar/index', 'components/navigation-bar/navigation-bar'])) {
    const markup = templates(page + '.wxml')
    assert.doesNotMatch(markup, /[\u25BE\u25A1\uFFFD\u203A\u2039\u2713\uE000-\uF8FF]/)
    for (const ext of ['wxml', 'wxss', 'js', 'json']) decoder.decode(fs.readFileSync(path.join(root, page + '.' + ext)))
    for (const [, asset] of markup.matchAll(/src="(\/assets\/icons\/[a-z-]+\.png)"/g)) {
      assert.ok(fs.existsSync(path.join(root, asset)), asset)
    }
  }
})

test('更多操作按权限列出，取消聚会和删除草稿分别二次确认，保留不会写入', t => {
  let page, menu, modal
  global.Page = def => { page = def }
  global.wx = { showActionSheet(options) { menu = options }, showModal(options) { modal = options } }
  t.after(() => { delete global.wx; delete global.Page })
  delete require.cache[require.resolve('../pages/mine/mine')]
  require('../pages/mine/mine')
  page.items = [
    { id: 'owner', title: '生日聚会', direct: true, canCancel: true, canCopy: true },
    { id: 'draft:new', draftKey: 'new', title: '草稿' },
    { id: 'other', title: '朋友聚会', canCopy: true }
  ]
  const more = id => page.more({ currentTarget: { dataset: { id } } })
  page.perform = () => assert.fail('未确认时不能写入')
  more('owner')
  assert.deepEqual(menu.itemList, ['聚会记录', '复制新建', '取消聚会'])
  menu.success({ tapIndex: 2 })
  assert.equal(modal.confirmText, '取消聚会')
  modal.success({ confirm: false })
  more('draft:new')
  assert.deepEqual(menu.itemList, ['删除草稿'])
  menu.success({ tapIndex: 0 })
  assert.equal(modal.confirmText, '删除草稿')
  modal.success({ confirm: false })
  more('other')
  assert.deepEqual(menu.itemList, ['复制新建'])
})
