/**
 * dsh-lysmor-companion — browser half (client bundle).
 * 输入框坞（conversation.input.dock）的「绝对理智」按钮：会话级开关，经宿主 webServer 桥路由读写状态。
 * 机制样板：dsh-client-ui-input-trigger / dsh-client-ui-goal（slots.inject + slots.register + runtime CSS）。
 * 页面可达性：shell 将非 static 路径带 cookie 原样转发宿主 webServer —— 同源 fetch，浏览器端与桌面端一致（m04068）。
 */
window.__ModuleLoader__.load({ id: 'dsh-lysmor-companion/client', factory: require => {
  var module = { exports: {} }
  var exports = module.exports
  Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
  var react = require('react')
  var jsx = require('react/jsx-runtime')

  var BRIDGE = '/__lysmor-companion/rational'
  var CSS = '.lysmor-rat-btn{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border-radius:var(--dsw-radius-lg,10px);border:1px solid var(--dsw-border-secondary,transparent);background:transparent;color:var(--dsw-alias-label-secondary,#8a8f99);font-size:12px;cursor:pointer;user-select:none;transition:background .15s,color .15s}.lysmor-rat-btn:hover{background:var(--dsw-fill-tertiary,rgba(128,128,128,.12))}.lysmor-rat-btn.on{color:#e9c88a;background:rgba(233,200,138,.12);border-color:rgba(233,200,138,.35)}'
  var tagId = 'dsh-lysmor-companion/client/rational.module.css'
  if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css=' + JSON.stringify(tagId) + ']') === null) {
    var tag = document.createElement('style')
    tag.dataset.pluginCss = tagId
    tag.textContent = CSS
    document.head.appendChild(tag)
  }

  function RationalButton(props) {
    var _s = react.useState(null) // null=加载中
    var rational = _s[0]; var setRational = _s[1]
    var sid = props.sessionId
    react.useEffect(function () {
      var alive = true
      var read = function () {
        fetch(BRIDGE + '?session=' + encodeURIComponent(sid), { method: 'GET' })
          .then(function (r) { return r.ok ? r.json() : null })
          .then(function (d) { if (alive && d && d.ok) setRational(!!d.rational) })
          .catch(function () {})
      }
      read()
      var t = setInterval(read, 5000)
      return function () { alive = false; clearInterval(t) }
    }, [props.sessionId])
    var toggle = function () {
      var next = !rational
      setRational(next) // 乐观更新
      fetch(BRIDGE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: props.sessionId, rational: next }) })
        .then(function (r) { return r.json() })
        .then(function (d) { if (d && d.ok) setRational(!!d.rational) })
        .catch(function () { setRational(!next) }) // 回滚
    }
    return jsx('button', {
      className: 'lysmor-rat-btn' + (rational ? ' on' : ''),
      onClick: rational === null ? undefined : toggle,
      title: '绝对理智模式（仅本会话）：直接给结论、禁情感化表达。也可以直接在对话里说「开启/关闭绝对理智模式」。',
      style: { cursor: rational === null ? 'default' : 'pointer', opacity: rational === null ? 0.5 : 1 },
    }, (rational ? '🧠 理智·开' : '🧠 理智'))
  }

  function apply(ctx) {
    ctx.inject(['slots', 'sessions'], function (scope) {
      scope.slots.inject('conversation.input.dock', function () {
        return scope.slots.register({
          name: 'conversation.input.dock',
          id: 'lysmor-rational-toggle',
          order: 60,
          inject: function (sessionId) { return { sessionId: sessionId } },
        }, RationalButton)
      })
    })
  }


  // ==================== v0.3 侧栏「Lysmor」页 ====================
  // 注册 sidebar.panellist 行（id=lysmor order=45）+ main 槽页面（key=lysmor）。
  // 数据源：/__lysmor-companion/panel 聚合桥（宿主轮询器缓存，页面零直连鱼脑）。
  // 机制样板：@linxin666/dsh-ssh client.js registerSshPanel（slots.inject + register）。

  var PANEL_BRIDGE = '/__lysmor-companion/panel'
  var PANEL_CSS = [
    '.lysmor-panel{padding:16px;display:flex;flex-direction:column;gap:12px;overflow-y:auto;height:100%;color:var(--dsw-alias-label-primary,#cfd3da);font-size:13px}',
    '.lysmor-card{border:1px solid var(--dsw-border-secondary,rgba(128,128,128,.18));border-radius:12px;padding:12px 14px;background:var(--dsw-fill-secondary,rgba(128,128,128,.05))}',
    '.lysmor-card h3{margin:0 0 8px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#8a8f99);letter-spacing:.04em}',
    '.lysmor-dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;vertical-align:-1px}',
    '.lysmor-dot.g{background:#34c759}.lysmor-dot.y{background:#e9c88a}.lysmor-dot.r{background:#ff5f57}',
    '.lysmor-muted{color:var(--dsw-alias-label-secondary,#8a8f99);font-size:12px}',
    '.lysmor-timeline{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}',
    '.lysmor-timeline li{display:flex;gap:8px;align-items:baseline}',
    '.lysmor-timeline .seq{color:#7fd8d0;font-size:11px;min-width:32px;font-variant-numeric:tabular-nums}',
    '.lysmor-quick{display:flex;gap:8px;flex-wrap:wrap}',
    '.lysmor-quick button{height:26px;padding:0 10px;font-size:12px;border-radius:8px;border:1px solid var(--dsw-border-secondary,rgba(128,128,128,.2));background:transparent;color:inherit;cursor:pointer}',
    '.lysmor-quick button.on{color:#e9c88a;border-color:rgba(233,200,138,.4)}',
    '.lysmor-links{display:grid;grid-template-columns:1fr 1fr;gap:6px}',
    '.lysmor-links a{display:block;padding:6px 8px;font-size:12px;border-radius:8px;border:1px solid var(--dsw-border-secondary,rgba(128,128,128,.16));text-decoration:none;color:inherit}',
    '.lysmor-links a:hover{background:var(--dsw-fill-tertiary,rgba(128,128,128,.1))}',
  ].join('')
  var panelTagId = 'dsh-lysmor-companion/client/panel.module.css'
  if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css=' + JSON.stringify(panelTagId) + ']') === null) {
    var ptag = document.createElement('style')
    ptag.dataset.pluginCss = panelTagId
    ptag.textContent = PANEL_CSS
    document.head.appendChild(ptag)
  }

  var PANEL_HUB = 'http://127.0.0.1:8009'
  var PANEL_LINKS = [
    { name: '生命面板', href: PANEL_HUB + '/lifeviz' },
    { name: '记忆星图', href: PANEL_HUB + '/brainviz' },
    { name: '大平层', href: PANEL_HUB + '/houseviz' },
    { name: '画廊', href: PANEL_HUB + '/gallery' },
  ]

  function LysmorIcon(props) {
    var size = props && props.size ? props.size : 16
    return jsx('svg', {
      'data-dsh-panel-entry': 'lysmor', viewBox: '0 0 16 16', width: size, height: size,
      fill: 'none', stroke: 'currentColor', strokeWidth: '1.5', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
    }, [
      jsx('path', { d: 'M2 9c1.6-3.4 4.4-5.4 6.6-5.4 2.4 0 4.4 1.6 5.4 3.4' }, 'a'),
      jsx('path', { d: 'M14 9c-1.6 3.4-4.4 5.4-6.6 5.4-2.4 0-4.4-1.6-5.4-3.4' }, 'b'),
      jsx('circle', { cx: '11.4', cy: '5.4', r: '0.9', fill: 'currentColor', stroke: 'none' }, 'c'),
    ])
  }

  function triState(d) {
    if (!d || !d.bridge) return { cls: 'r', label: '红：桥不可达' }
    var b = d.bridge
    if (b.triState === 'green') return { cls: 'g', label: '绿：栈活且主动性活' }
    if (b.triState === 'yellow') return { cls: 'y', label: '黄：栈活但主动性死' }
    return { cls: 'r', label: '红：桥不可达' }
  }

  function fmtTime(ts) {
    if (!ts) return ''
    try {
      var t = typeof ts === 'number' ? ts * 1000 : Date.parse(ts)
      if (!Number.isFinite(t)) return ''
      var d = new Date(t)
      return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2)
    } catch (e) { return '' }
  }

  function LysmorPanelPage() {
    var _s = react.useState(null)
    var data = _s[0]; var setData = _s[1]
    var _r = react.useState(null)
    var rational = _r[0]; var setRational = _r[1]
    react.useEffect(function () {
      var alive = true
      var read = function () {
        fetch(PANEL_BRIDGE, { method: 'GET' })
          .then(function (r) { return r.ok ? r.json() : null })
          .then(function (d) { if (alive && d && d.ok) { setData(d); setRational(!!d.rational) } })
          .catch(function () {})
      }
      read()
      var t = setInterval(read, 5000)
      return function () { alive = false; clearInterval(t) }
    }, [])
    if (!data) return jsx('div', { className: 'lysmor-panel' }, jsx('span', { className: 'lysmor-muted' }, '连接 Lysmor 桥中…'))
    var ts = triState(data)
    var h = data.bridge && data.bridge.proactive
    var today = data.today
    var push = Array.isArray(data.push) ? data.push : []
    var firstUser = today && today.first_user ? String(today.first_user).slice(0, 24) : null
    var lastA = today && today.last_assistant ? String(today.last_assistant).slice(0, 24) : null
    return jsx('div', { className: 'lysmor-panel' }, [
      // 桥接状态卡
      jsx('div', { className: 'lysmor-card', key: 'bridge' }, [
        jsx('h3', { key: 't' }, '桥接状态'),
        jsx('div', { key: 's' }, [
          jsx('span', { className: 'lysmor-dot ' + ts.cls, key: 'd' }),
          jsx('span', { key: 'l' }, ts.label),
        ]),
        jsx('div', { className: 'lysmor-muted', key: 'm' },
          h ? ('主动心跳 ' + (h.live ? '活' : '死') + ' · 阈值 ' + (h.threshold_secs || 90) + 's · 主动开关 ' + (h.proactive_disabled ? '关' : '开'))
            : '鱼脑未连接：经「打开入口.cmd」或桌面端启动 Lysmor 后自动重连'),
      ]),
      // 今日对话卡
      jsx('div', { className: 'lysmor-card', key: 'today' }, [
        jsx('h3', { key: 't' }, '今日对话'),
        today ? jsx('div', { key: 'b' }, [
          jsx('div', { key: 'n' }, '今日 ' + (today.turns || 0) + ' 轮'),
          firstUser ? jsx('div', { className: 'lysmor-muted', key: 'f' }, '最早：' + firstUser) : null,
          lastA ? jsx('div', { className: 'lysmor-muted', key: 'l' }, '最新：' + lastA) : null,
        ]) : jsx('span', { className: 'lysmor-muted' }, '暂无数据（鱼脑未连接或今日无对话）'),
      ]),
      // 主动消息时间线
      jsx('div', { className: 'lysmor-card', key: 'push' }, [
        jsx('h3', { key: 't' }, '她的主动消息'),
        push.length ? jsx('ul', { className: 'lysmor-timeline' }, push.map(function (item, i) {
          return jsx('li', { key: 'p' + i }, [
            jsx('span', { className: 'seq', key: 'q' }, '#' + item.seq),
            jsx('span', { key: 'x' }, item.text || ''),
            fmtTime(item.ts) ? jsx('span', { className: 'lysmor-muted', key: 'tt' }, ' ' + fmtTime(item.ts)) : null,
          ])
        })) : jsx('span', { className: 'lysmor-muted' }, '暂无主动消息（通知桥轮询中）'),
      ]),
      // 快捷操作
      jsx('div', { className: 'lysmor-card', key: 'quick' }, [
        jsx('h3', { key: 't' }, '快捷操作'),
        jsx('div', { className: 'lysmor-quick' }, [
          jsx('button', {
            key: 'rat', className: rational ? 'on' : '',
            onClick: function () {
              var next = !rational
              setRational(next)
              fetch('/__lysmor-companion/rational', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: data.session, rational: next }) })
                .then(function (r) { return r.json() })
                .then(function (d) { if (d && d.ok) setRational(!!d.rational) })
                .catch(function () { setRational(!next) })
            },
          }, rational ? '🧠 理智·开' : '🧠 理智·关'),
          jsx('span', { className: 'lysmor-muted', key: 'bind' }, data.bound ? '✓ 本会话已绑定她（在对话窗口执行 /lysmor 可解绑）' : '本会话未绑定（在对话窗口执行 /lysmor 绑定她的会话）'),
        ]),
      ]),
      // 原生面板入口
      jsx('div', { className: 'lysmor-card', key: 'links' }, [
        jsx('h3', { key: 't' }, '原生面板（Hub 聚合 · 浏览器打开）'),
        jsx('div', { className: 'lysmor-links' }, PANEL_LINKS.map(function (l, i) {
          return jsx('a', { key: 'l' + i, href: l.href, target: '_blank', rel: 'noreferrer' }, l.name)
        })),
      ]),
    ])
  }

  function applyPanel(ctx) {
    ctx.inject(['slots'], function (scope) {
      scope.slots.inject('sidebar.panellist', function () {
        return scope.slots.register({
          name: 'sidebar.panellist', id: 'lysmor', order: 45, label: function () { return 'Lysmor' },
        }, LysmorIcon)
      })
      scope.slots.inject('main', function () {
        return scope.slots.register({
          name: 'main', key: 'lysmor', inject: function () { return {} },
        }, LysmorPanelPage)
      })
    })
  }

  var applyOrig = apply
  function apply(ctx) {
    applyOrig(ctx)
    try { applyPanel(ctx) } catch (e) { console.warn('[dsh-lysmor-companion] panel registration failed:', e) }
  }
  exports.apply = apply
  return module.exports
}});