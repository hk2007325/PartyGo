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

test('七页注册、三个底部入口、导航目标和模板事件绑定', t => {
  const pages = new Set(app.pages)
  const tabs = app.tabBar.list.map(tab => tab.pagePath)
  assert.equal(pages.size, 7)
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
