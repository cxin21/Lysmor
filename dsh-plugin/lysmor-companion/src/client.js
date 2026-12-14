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

  exports.apply = apply
  return module.exports
}});