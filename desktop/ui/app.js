/* ==========================================================================
   Lysmor Desktop — UI controller
   - single-page app: login → consent → checks → deepseek → components →
     welcome → placeholder shell; settings reachable from topbar/sidebar
   - talks only to the local aiohttp server on 127.0.0.1
   - never stores the local token or API key in localStorage / sessionStorage
   ========================================================================== */
(function () {
  'use strict';

  var API_HEADER = 'X-Lysmor-Token';
  var DEFAULT_BASE = 'https://api.deepseek.com';
  var DEFAULT_LINKS = {
    deepseek_keys: 'https://platform.deepseek.com/api_keys',
    watt: 'https://steampp.net/',
    license: 'https://www.gnu.org/licenses/agpl-3.0.html'
  };
  var SCREEN_STEP = { login: 1, consent: 2, fish: 3, checks: 4, deepseek: 5, components: 6, welcome: 7 };
  var HUB_URL = 'http://127.0.0.1:9440/';
  var WEBCHAT_BASE = 'http://127.0.0.1:8788';
  var MODULES = {
    chat: {
      kicker: 'CHAT', title: '聊天',
      desc: '聊天对话会在下一阶段接入本地聊天服务；当前只显示真实的本机服务状态。'
    },
    video: {
      kicker: 'VIDEO', title: '视频',
      desc: '视频通话、摄像头画面与角色形象会在下一阶段接入本地视频服务；当前只读取真实视频状态。'
    },
    life: {
      kicker: 'LIFE', title: '生命',
      desc: '她的生命体征只读展示；不提供修改、喂养或重置入口。'
    },
    house: {
      kicker: 'HOUSE', title: '大平层',
      desc: '可漫游的居住空间与家具布局会在下一阶段接入本机房间服务；当前只显示真实只读数据。'
    },
    gallery: {
      kicker: 'GALLERY', title: '画廊',
      desc: '来自本机画廊服务的真实画作；只读查看，不提供生成或删除入口。'
    },
    services: {
      kicker: 'SERVICES', title: '服务',
      desc: '本机服务端口的只读状态；不启动、不重启、不修改任何服务。'
    }
  };
  var ERROR_MAP = {
    network: '无法连接本机服务，请确认 Lysmor 正在运行。',
    timeout: '本机服务响应超时，请稍后重试。',
    invalid_local_token: '本地会话令牌无效。请关闭窗口后从 Lysmor 应用重新打开。',
    login_required: '登录状态已失效，请重新登录。',
    consent_required: '请先阅读并同意版权与免责声明。',
    checks_not_ready: '必需项尚未全部通过，请先完成环境检查。',
    local_service_unavailable: '本机服务未运行或暂时无法访问，请确认对应服务已启动后重试。',
    unknown_module: '该模块接口不存在，请确认桌面端版本。',
    invalid_credentials: '账号或密码不正确。',
    wrong_password: '账号或密码不正确。',
    user_not_found: '账号或密码不正确。',
    username_taken: '该用户名已存在，换一个试试。',
    user_exists: '该用户名已存在，换一个试试。',
    invalid_username: '用户名格式不正确。',
    weak_password: '密码不符合要求。',
    password_too_short: '密码太短。',
    unknown_link: '官方链接不可用。',
    auto_login_required: '启动设置格式不正确，请刷新后重试。',
    invalid_origin: '本地请求来源校验失败，请重试。',
    internal_error: '本地服务发生错误，请稍后重试。'
  };

  var state = {
    token: '',
    data: null,
    user: null,
    config: {},
    links: {},
    checks: { ready: false, allRequiredOk: false, items: [] },
    live: {},
    chat: { messages: [], sending: false, assistantEl: null, pendingImage: '', pushSeq: 0 },
    hubActive: false,
    screen: 'boot',
    module: 'chat',
    dsFrom: 'checks',
    compFrom: 'checks',
    settings: {
      available: false,
      loading: false,
      loaded: false,
      username: '',
      autoLogin: true,
      dataDir: '',
      version: ''
    }
  };

  var LIVE_KEYS = ['life', 'gallery', 'video', 'services', 'status'];
  var LIVE_PATH = {
    life: '/api/live/life',
    gallery: '/api/live/gallery',
    video: '/api/live/video',
    services: '/api/services',
    status: '/api/live/status'
  };
  var LIVE_TTL = { life: 15000, gallery: 20000, video: 10000, services: 12000, status: 15000 };
  var MODULE_DATA = {
    chat: ['services'],
    video: ['video'],
    life: ['life'],
    house: ['status'],
    gallery: ['gallery'],
    services: ['services']
  };
  var REFRESH_BUTTONS = {
    chat: ['btnChatRefresh'],
    video: ['btnVideoRefresh'],
    life: ['btnLifeRefresh'],
    house: ['btnHouseRefresh'],
    gallery: ['btnGalleryRefresh'],
    services: ['btnServicesRefresh']
  };
  var SKELETON_DELAY = 300;

  function newLiveEntry() {
    return {
      status: 'idle',
      data: null,
      error: '',
      at: 0,
      loading: false,
      seq: 0,
      skeletonShown: false,
      timer: 0
    };
  }

  LIVE_KEYS.forEach(function (key) { state.live[key] = newLiveEntry(); });

  function resetLiveCache() {
    LIVE_KEYS.forEach(function (key) {
      var entry = state.live[key];
      if (entry) clearSkeletonTimer(entry);
      state.live[key] = newLiveEntry();
    });
  }

  var els = {};
  var fatalHandler = null;
  var modalState = null;
  var previousFocus = null;
  var componentsBusy = false;
  var settingsBusy = false;

  function $(id) { return document.getElementById(id); }

  function readToken() {
    try {
      return new URLSearchParams(window.location.search).get('t') || '';
    } catch (err) {
      return '';
    }
  }

  function initEls() {
    els.boot = $('boot');
    els.bootText = $('bootText');
    els.fatal = $('fatal');
    els.fatalTitle = $('fatalTitle');
    els.fatalText = $('fatalText');
    els.btnRetry = $('btnRetry');
    els.steps = $('steps');
    els.viewport = $('viewport');

    els.authForm = $('authForm');
    els.username = $('username');
    els.password = $('password');
    els.togglePw = $('togglePw');
    els.btnLogin = $('btnLogin');
    els.btnRegister = $('btnRegister');
    els.authAlert = $('authAlert');
    els.authHint = $('authHint');
    els.accountHint = $('accountHint');

    els.consentAlert = $('consentAlert');
    els.btnAgree = $('btnAgree');
    els.btnRefuse = $('btnRefuse');

    els.checksSummary = $('checksSummary');
    els.checksBar = $('checksBar');
    els.requiredList = $('requiredList');
    els.optionalList = $('optionalList');
    els.optionalGroup = $('optionalGroup');
    els.checksAlert = $('checksAlert');
    els.checksNote = $('checksNote');
    els.btnRecheck = $('btnRecheck');
    els.btnChecksNext = $('btnChecksNext');

    els.dsBase = $('dsBase');
    els.dsKey = $('dsKey');
    els.toggleDsKey = $('toggleDsKey');
    els.dsKeyHint = $('dsKeyHint');
    els.dsStatus = $('dsStatus');
    els.dsStatusText = $('dsStatusText');
    els.dsAlert = $('dsAlert');
    els.btnDsBack = $('btnDsBack');
    els.btnDsSave = $('btnDsSave');
    els.btnGetKey = $('btnGetKey');

    els.wattLinkText = $('wattLinkText');
    els.btnWattOpen = $('btnWattOpen');
    els.btnWattCopy = $('btnWattCopy');
    els.btnComponentsBack = $('btnComponentsBack');
    els.btnComponentsDone = $('btnComponentsDone');
    els.btnComponentsSkip = $('btnComponentsSkip');

    els.welcomeUser = $('welcomeUser');
    els.welcomeChecks = $('welcomeChecks');
    els.btnEnter = $('btnEnter');

    els.sideNav = $('sideNav');
    els.sideUser = $('sideUser');
    els.userAvatar = $('userAvatar');
    els.moduleKicker = $('moduleKicker');
    els.moduleTitle = $('moduleTitle');
    els.wsHead = $('wsHead');
    els.wsBody = $('wsBody');
    els.wsStage = $('wsStage');
    els.hubFrame = $('hubFrame');
    els.btnHubDesktop = $('btnHubDesktop');
    els.enterTransition = $('enterTransition');
    els.wsStatus = $('wsStatus');
    els.wsStatusText = $('wsStatusText');

    els.lifeChip = $('lifeChip');
    els.lifeState = $('lifeState');
    els.lifeValues = $('lifeValues');
    els.lifeTexts = $('lifeTexts');
    els.btnLifeRefresh = $('btnLifeRefresh');

    els.galleryMeta = $('galleryMeta');
    els.galleryState = $('galleryState');
    els.galleryGrid = $('galleryGrid');
    els.btnGalleryRefresh = $('btnGalleryRefresh');

    els.videoChip = $('videoChip');
    els.videoState = $('videoState');
    els.videoBody = $('videoBody');
    els.videoStatusLine = $('videoStatusLine');
    els.videoActivity = $('videoActivity');
    els.videoOn = $('videoOn');
    els.videoPlay = $('videoPlay');
    els.videoClients = $('videoClients');
    els.videoInput = $('videoInput');
    els.btnVideoRefresh = $('btnVideoRefresh');
    els.videoFrame = $('videoFrame');

    els.servicesSummary = $('servicesSummary');
    els.servicesState = $('servicesState');
    els.serviceList = $('serviceList');
    els.btnServicesRefresh = $('btnServicesRefresh');

    els.chatBackendChip = $('chatBackendChip');
    els.chatBackendList = $('chatBackendList');
    els.chatBackendState = $('chatBackendState');
    els.chatServiceList = $('chatServiceList');
    els.chatServiceState = $('chatServiceState');
    els.btnChatRefresh = $('btnChatRefresh');
    els.chatForm = $('chatForm');
    els.chatInput = $('chatInput');
    els.btnChatSend = $('btnChatSend');
    els.chatImageInput = $('chatImageInput');
    els.btnChatImage = $('btnChatImage');
    els.chatLog = $('chatLog');
    els.chatEmpty = $('chatEmpty');

    els.houseMemory = $('houseMemory');
    els.houseArt = $('houseArt');
    els.houseNow = $('houseNow');
    els.houseState = $('houseState');
    els.houseServiceList = $('houseServiceList');
    els.btnHouseRefresh = $('btnHouseRefresh');
    els.houseFrame = $('houseFrame');

    els.btnTopSettings = $('btnTopSettings');
    els.btnSideSettings = $('btnSideSettings');
    els.settingsAlert = $('settingsAlert');
    els.settingsUsername = $('settingsUsername');
    els.settingsDataDir = $('settingsDataDir');
    els.settingsVersion = $('settingsVersion');
    els.settingsVersionChip = $('settingsVersionChip');
    els.autoLoginToggle = $('autoLoginToggle');
    els.autoLoginHint = $('autoLoginHint');
    els.autoLoginState = $('autoLoginState');
    els.pwForm = $('pwForm');
    els.oldPassword = $('oldPassword');
    els.newPassword = $('newPassword');
    els.confirmPassword = $('confirmPassword');
    els.pwAlert = $('pwAlert');
    els.btnChangePassword = $('btnChangePassword');
    els.btnSettingsDeepseek = $('btnSettingsDeepseek');
    els.btnSettingsWatt = $('btnSettingsWatt');
    els.deepseekStatusChip = $('deepseekStatusChip');
    els.btnSettingsBack = $('btnSettingsBack');
    els.btnExportEnc = $('btnExportEnc');
    els.syncExportStatus = $('syncExportStatus');
    els.btnSettingsLogout = $('btnSettingsLogout');

    els.modal = $('modal');
    els.modalKicker = $('modalKicker');
    els.modalTitle = $('modalTitle');
    els.modalBody = $('modalBody');
    els.modalCancel = $('modalCancel');
    els.modalConfirm = $('modalConfirm');
    els.toasts = $('toasts');
  }

  /* ------------------------------------------------------------------ *
   * Local API
   * ------------------------------------------------------------------ */

  async function api(path, options) {
    options = options || {};
    var method = options.method || 'GET';
    var timeout = options.timeout || 20000;
    var controller = new AbortController();
    var timer = window.setTimeout(function () { controller.abort(); }, timeout);
    var headers = {
      'Accept': 'application/json',
      'X-Requested-With': 'LysmorDesktop'
    };
    if (state.token) headers[API_HEADER] = state.token;
    var init = {
      method: method,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: headers,
      signal: controller.signal
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    try {
      var response = await fetch(path, init);
      var data = {};
      try { data = await response.json(); } catch (err) { data = {}; }
      if (response.status === 403 && data && data.error === 'invalid_local_token') {
        showFatal({
          title: '本地会话已失效',
          message: '本地会话令牌无效或已过期。请关闭窗口后从 Lysmor 应用重新打开。',
          retry: false
        });
      }
      return {
        ok: response.ok && data.ok !== false,
        status: response.status,
        data: data || {}
      };
    } catch (err) {
      var aborted = err && err.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        data: { ok: false, error: aborted ? 'timeout' : 'network' }
      };
    } finally {
      window.clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------------------ *
   * Small UI helpers
   * ------------------------------------------------------------------ */

  function iconSvg(name) {
    return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  function showAlert(element, message, variant) {
    if (!element) return;
    element.classList.remove('is-ok', 'is-warn', 'is-info');
    if (variant) element.classList.add(variant);
    var text = element.querySelector('.alert-text');
    if (text) text.textContent = String(message || '');
    element.hidden = false;
  }

  function clearAlert(element) {
    if (!element) return;
    element.hidden = true;
    element.classList.remove('is-ok', 'is-warn', 'is-info');
    var text = element.querySelector('.alert-text');
    if (text) text.textContent = '';
  }

  function setLoading(button, loading) {
    if (!button) return;
    button.classList.toggle('is-loading', !!loading);
    if (loading) {
      button.setAttribute('aria-busy', 'true');
      if (!button.dataset.wasDisabled) button.dataset.wasDisabled = button.disabled ? '1' : '0';
      button.disabled = true;
    } else {
      button.removeAttribute('aria-busy');
      button.disabled = button.dataset.wasDisabled === '1';
      button.dataset.wasDisabled = '';
    }
  }

  function toast(message, kind, duration) {
    if (!els.toasts) return;
    kind = kind || 'info';
    var node = document.createElement('div');
    node.className = 'toast' + (kind !== 'info' ? ' is-' + kind : '');
    node.innerHTML = iconSvg(kind === 'ok' ? 'check' : kind === 'bad' ? 'x' : kind === 'warn' ? 'warn' : 'info');
    var text = document.createElement('p');
    text.textContent = String(message || '');
    node.appendChild(text);
    els.toasts.appendChild(node);
    while (els.toasts.children.length > 3) {
      els.toasts.removeChild(els.toasts.firstElementChild);
    }
    window.setTimeout(function () {
      node.classList.add('is-out');
      window.setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 320);
    }, duration || 3600);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      /* fall through */
    }
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var copied = false;
    try { copied = document.execCommand('copy'); } catch (err) { copied = false; }
    document.body.removeChild(area);
    return copied;
  }

  function friendlyError(data, fallback) {
    if (data && typeof data.error === 'string' && ERROR_MAP[data.error]) {
      return ERROR_MAP[data.error];
    }
    if (data) {
      var detail = data.detail || data.message;
      if (typeof detail === 'string' && detail.trim()) return detail.trim();
      var raw = data.error || data.code;
      if (typeof raw === 'string' && raw.trim() && /[\u4e00-\u9fa5]/.test(raw)) return raw.trim();
    }
    return fallback || '操作失败，请重试。';
  }

  function friendlyTestDetail(raw) {
    if (!raw) return '请检查 API Key、API Base 与网络连接。';
    var text = String(raw).trim();
    var low = text.toLowerCase();
    if (/unauthorized|invalid.*(key|token)|authentication|401/.test(low)) {
      return 'API Key 无效或已过期（' + text + '）。';
    }
    if (/timeout|timed out|超时/.test(low)) {
      return '请求超时，请检查网络后重试（' + text + '）。';
    }
    if (/connect|network|dns|ssl|refused|unreachable/.test(low)) {
      return '无法连接 DeepSeek 接口（' + text + '）。';
    }
    return text.length > 180 ? text.slice(0, 180) + '…' : text;
  }

  function displayName() {
    var user = state.user || {};
    return String(user.username || user.name || '你');
  }

  function avatarLetter() {
    var name = displayName().trim();
    return (name.charAt(0) || 'L').toUpperCase();
  }

  /* ------------------------------------------------------------------ *
   * Boot / fatal
   * ------------------------------------------------------------------ */

  function showBoot(message) {
    if (!els.boot) return;
    els.bootText.textContent = message || '正在连接本地服务…';
    els.boot.classList.remove('is-out');
    els.boot.hidden = false;
  }

  function hideBoot() {
    if (!els.boot || els.boot.hidden) return;
    els.boot.classList.add('is-out');
    window.setTimeout(function () { els.boot.hidden = true; }, 380);
  }

  function showFatal(options) {
    options = options || {};
    els.fatalTitle.textContent = options.title || '无法连接本地服务';
    els.fatalText.textContent = options.message || '请关闭窗口后从 Lysmor 应用重新打开。';
    els.btnRetry.textContent = options.retryLabel || '重试';
    els.btnRetry.hidden = options.retry === false;
    fatalHandler = typeof options.onRetry === 'function' ? options.onRetry : null;
    els.fatal.hidden = false;
    hideBoot();
  }

  function hideFatal() {
    els.fatal.hidden = true;
  }

  function showRefusedExit() {
    showFatal({
      title: '拒绝已记录',
      message: '你的拒绝决定已保存在本机。应用将退出；如果窗口没有自动关闭，请手动关闭它。',
      retryLabel: '关闭窗口',
      onRetry: tryCloseWindow
    });
    window.setTimeout(tryCloseWindow, 900);
  }

  function tryCloseWindow() {
    try {
      if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.close === 'function') {
        window.pywebview.api.close();
        return;
      }
    } catch (err) { /* ignore */ }
    try { window.close(); } catch (err) { /* ignore */ }
  }

  async function boot() {
    hideFatal();
    showBoot('正在连接本地服务…');
    if (!state.token) {
      showFatal({
        title: '无法连接本地服务',
        message: '本地会话令牌缺失。请关闭此窗口，然后从 Lysmor 应用重新打开。',
        retry: false
      });
      return;
    }
    var res = await api('/api/state', { timeout: 12000 });
    if (!res.ok) {
      if (res.status === 403) {
        showFatal({
          title: '本地会话已失效',
          message: '本地会话令牌无效或已过期。请关闭窗口后从 Lysmor 应用重新打开。',
          retry: false
        });
        return;
      }
      showFatal({
        title: '无法连接本地服务',
        message: friendlyError(res.data, '本地服务没有响应。请确认 Lysmor 正在运行。'),
        retryLabel: '重试',
        onRetry: boot
      });
      return;
    }
    await applyState(res.data);
    hideBoot();
  }

  async function applyState(data) {
    state.data = data || {};
    state.user = data.user || null;
    state.config = data.config || {};
    state.links = Object.assign({}, DEFAULT_LINKS, data.links || {});
    state.hubUrl = data.hub_url || HUB_URL;
    state.checks = normalizeChecks(data.checks);

    if (!data.authenticated) {
      state.user = null;
      updateLoginHints(data);
      showScreen('login');
      return;
    }

    if (data.needs_consent) {
      showScreen('consent');
      return;
    }

    if (data.onboarding && !data.onboarding.initialized && !data.onboarding.skipped) {
      showFishScreen();
      return;
    }

    showBoot('正在检查本机环境…');
    if (!state.checks.ready) {
      var checked = await refreshChecks({ silent: true });
      hideBoot();
      if (!checked.ok) {
        showScreen('checks');
        renderChecks();
        showAlert(els.checksAlert, friendlyError(checked.data, '环境检查失败，请点击「重新检查」。'), 'is-warn');
        return;
      }
    } else {
      hideBoot();
    }

    if (state.checks.ready) {
      showWelcomeScreen();
    } else {
      showScreen('checks');
      renderChecks();
    }
  }

  /* ------------------------------------------------------------------ *
   * Screen routing
   * ------------------------------------------------------------------ */

  function showScreen(name) {
    if (!name) return;
    state.screen = name;
    document.body.setAttribute('data-screen', name);
    var sections = document.querySelectorAll('.screen');
    Array.prototype.forEach.call(sections, function (section) {
      var active = section.getAttribute('data-screen') === name;
      section.hidden = !active;
      section.classList.remove('is-in');
    });
    var current = document.querySelector('.screen[data-screen="' + name + '"]');
    if (!current) return;
    updateSteps(name);
    syncAccountChrome();
    if (els.viewport) els.viewport.scrollTop = 0;
    void current.offsetWidth;
    current.classList.add('is-in');

    if (name === 'login') {
      window.setTimeout(function () {
        if (state.screen === 'login' && els.username && !els.username.value) els.username.focus();
      }, 280);
      document.title = 'Lysmor · 登录';
    } else if (name === 'welcome') {
      window.setTimeout(function () {
        if (state.screen === 'welcome' && els.btnEnter) els.btnEnter.focus();
      }, 600);
      document.title = 'Lysmor';
    } else if (name === 'main') {
      document.title = 'Lysmor · ' + MODULES[state.module].title;
    } else if (name === 'settings') {
      document.title = 'Lysmor · 设置';
    } else {
      document.title = 'Lysmor';
    }
  }

  function syncAccountChrome() {
    if (els.btnTopSettings) els.btnTopSettings.hidden = !state.user;
  }

  function updateSteps(name) {
    var step = SCREEN_STEP[name] || 0;
    if (!els.steps) return;
    var items = els.steps.querySelectorAll('.step');
    Array.prototype.forEach.call(items, function (item, index) {
      var number = index + 1;
      item.classList.toggle('is-current', number === step);
      item.classList.toggle('is-done', number < step);
      if (number === step) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
  }

  function navigate(name) {
    if (name === 'deepseek') { openDeepSeekScreen(); return; }
    if (name === 'components') { openComponentsScreen(); return; }
    if (name === 'checks') { showScreen('checks'); renderChecks(); return; }
    if (SCREEN_STEP[name] || name === 'main') { showScreen(name); return; }
    showScreen('checks');
  }

  /* ------------------------------------------------------------------ *
   * Login / register
   * ------------------------------------------------------------------ */

  function updateLoginHints(data) {
    if (data && data.has_account === false) {
      els.authHint.textContent = '这台电脑还没有本机账号，先注册一个。';
      els.accountHint.hidden = false;
      els.accountHint.textContent = '首次使用？填写账号和密码，点击「注册」创建本机账号。';
    } else if (data && data.has_account) {
      els.authHint.textContent = '检测到本机已有账号，可直接登录。';
      els.accountHint.hidden = false;
      els.accountHint.textContent = '忘记密码无法找回；请使用注册时设置的密码。';
    } else {
      els.authHint.textContent = '账号只保存在这台电脑。';
      els.accountHint.hidden = true;
    }
  }

  async function submitAuth(mode) {
    clearAlert(els.authAlert);
    var username = (els.username.value || '').trim();
    var password = els.password.value || '';

    if (!username) {
      showAlert(els.authAlert, '请输入本机账号名。');
      els.username.focus();
      return;
    }
    if (username.length > 64) {
      showAlert(els.authAlert, '账号名不能超过 64 个字符。');
      els.username.focus();
      return;
    }
    if (/[\u0000-\u001f\u007f]/.test(username)) {
      showAlert(els.authAlert, '账号名包含不允许的控制字符。');
      els.username.focus();
      return;
    }
    if (!password) {
      showAlert(els.authAlert, '请输入密码。');
      els.password.focus();
      return;
    }
    if (mode === 'register' && password.length < 8) {
      showAlert(els.authAlert, '为了安全，注册密码请至少 8 位。');
      els.password.focus();
      return;
    }

    var button = mode === 'register' ? els.btnRegister : els.btnLogin;
    var other = mode === 'register' ? els.btnLogin : els.btnRegister;
    setLoading(button, true);
    other.disabled = true;
    clearAlert(els.authAlert);

    var res = await api('/api/auth/' + mode, {
      method: 'POST',
      body: { username: username, password: password },
      timeout: 20000
    });

    setLoading(button, false);
    other.disabled = false;

    if (!res.ok) {
      showAlert(els.authAlert, friendlyError(res.data, mode === 'register' ? '注册失败，请重试。' : '登录失败，请重试。'));
      els.password.select();
      return;
    }

    els.password.value = '';
    var user = res.data.user || null;
    if (user) state.user = user;
    if (res.data && res.data.warning) toast(String(res.data.warning), 'warn', 6000);
    toast(mode === 'register' ? '本机账号已创建。' : '已登录本机账号。', 'ok');
    await routeAfterAuth();
  }

  async function routeAfterAuth() {
    var res = await api('/api/state', { timeout: 12000 });
    if (!res.ok) {
      showFatal({
        title: '无法读取本机状态',
        message: friendlyError(res.data, '本地服务没有响应，请重试。'),
        retryLabel: '重试',
        onRetry: boot
      });
      return;
    }
    var data = res.data;
    state.data = data;
    state.user = data.user || state.user;
    state.config = data.config || {};
    state.links = Object.assign({}, DEFAULT_LINKS, data.links || {});
    state.hubUrl = data.hub_url || HUB_URL;
    state.checks = normalizeChecks(data.checks);
    resetSettingsCache();

    if (data.needs_consent) {
      showScreen('consent');
      return;
    }

    if (data.onboarding && !data.onboarding.initialized && !data.onboarding.skipped) {
      showFishScreen();
      return;
    }

    showScreen('checks');
    renderChecks();
    var checked = await refreshChecks({ silent: true });
    renderChecks();
    if (!checked.ok) {
      showAlert(els.checksAlert, friendlyError(checked.data, '自动检查未完成，请点击「重新检查」。'), 'is-warn');
      return;
    }
    if (state.checks.ready) showWelcomeScreen();
  }

  /* ------------------------------------------------------------------ *
   * Fish onboarding
   * ------------------------------------------------------------------ */

  function fishEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  }

  function showFishScreen() {
    if (!els.fishPanel) {
      els.fishPanel = $('fishPanel');
    }
    if (els.fishPanel) els.fishPanel.hidden = true;
    showScreen('fish');
  }

  async function fishSkipOnboarding() {
    var res = await api('/api/onboarding/skip', { method:'POST', body:{} });
    if (!res.ok) { showAlert($('fishAlert'), '跳过失败，请重试。'); return; }
    toast('已跳过初始化，之后可以在设置里再导入。', 'warn', 6000);
    showScreen('checks'); renderChecks(); refreshChecks({ silent:true }).then(renderChecks);
  }

  function fishFreshPanel() {
    var panel = $('fishPanel');
    panel.hidden = false;
    panel.innerHTML = ''
      + '<div style="display:grid;gap:10px;max-width:620px">'
      + '<label>鱼鱼名字<input class="input" id="fishName" placeholder="例如：小鱼"></label>'
      + '<label>人设词<textarea class="input" id="fishPersona" rows="4" placeholder="她是什么样的；不要只写标签，写具体习惯/经历/关系"></textarea></label>'
      + '<label>和你的关系<input class="input" id="fishRelation" placeholder="例如：家人 / 陪伴伙伴"></label>'
      + '<label>她怎么称呼你<input class="input" id="fishAddress" placeholder="例如：主人"></label>'
      + '<label>世界观/背景（可选）<textarea class="input" id="fishWorld" rows="2"></textarea></label>'
      + '<label>边界/禁忌（可选）<textarea class="input" id="fishBounds" rows="2"></textarea></label>'
      + '<button type="button" class="btn btn-primary" id="fishGen">生成预览</button>'
      + '</div><div id="fishPreview" style="margin-top:14px"></div>';
    $('fishGen').onclick = fishGenerate;
  }

  async function fishGenerate() {
    var btn = $('fishGen');
    var alertBox = $('fishAlert');
    setLoading(btn, true);
    var fields = {
      name: ($('fishName').value || '').trim(),
      persona_words: ($('fishPersona').value || '').trim(),
      relationship: ($('fishRelation').value || '').trim(),
      user_address: ($('fishAddress').value || '').trim(),
      world: ($('fishWorld').value || '').trim(),
      boundaries: ($('fishBounds').value || '').trim()
    };
    var res = await api('/api/onboarding/preview', { method:'POST', body:{mode:'fresh', fields:fields}, timeout:120000 });
    setLoading(btn, false);
    if (!res.ok) {
      showAlert(alertBox, friendlyError(res.data, '生成失败，请检查 API Key 后重试。'));
      return;
    }
    state.fishSeed = res.data.seed;
    var p = $('fishPreview');
    p.innerHTML = '<div class="alert alert--inline is-ok"><p class="alert-text">预览已生成：'
      + fishEsc(res.data.validate && res.data.validate.ok ? '校验通过' : '校验未通过')
      + '</p></div><button type="button" class="btn btn-primary" id="fishCommit">确认并写入</button>';
    $('fishCommit').onclick = fishCommit;
  }

  async function fishCommit() {
    var btn = $('fishCommit');
    setLoading(btn, true);
    var res = await api('/api/onboarding/commit', { method:'POST', body:{mode:'fresh', confirm:true, seed:state.fishSeed}, timeout:60000 });
    setLoading(btn, false);
    if (!res.ok) {
      showAlert($('fishAlert'), friendlyError(res.data, '写入失败，请重试。'));
      return;
    }
    toast('鱼鱼初始数据已写入。', 'ok');
    showScreen('checks'); renderChecks(); refreshChecks({ silent:true }).then(renderChecks);
  }

  function fishExistingPanel() {
    var panel = $('fishPanel');
    panel.hidden = false;
    panel.innerHTML = '<p class="subtext">可以自动查找本机已有的鱼鱼，也可以把 .fishpack 解压到 <code>onboarding\\staging</code>。</p>'
      + '<div style="display:flex;gap:10px;flex-wrap:wrap;margin:12px 0">'
      + '<button type="button" class="btn btn-primary" id="fishDiscover">自动查找本机鱼鱼</button>'
      + '<button type="button" class="btn btn-ghost" id="fishPrevExisting">预览迁移</button>'
      + '<button type="button" class="btn btn-ghost" id="fishCommitExisting">确认导入</button>'
      + '</div><div id="fishCandidates" style="margin:12px 0"></div>'
      + '<div id="fishExistingPreview" style="margin-top:14px"></div>';
    $('fishDiscover').onclick = fishDiscover;
    $('fishPrevExisting').onclick = fishPreviewExisting;
    $('fishCommitExisting').onclick = fishCommitExisting;
  }

  async function fishDiscover() {
    var box = $('fishCandidates');
    box.innerHTML = '正在扫描桌面/文档/下载和本机常见位置…';
    var res = await api('/api/onboarding/discover', { timeout: 120000 });
    if (!res.ok) { box.textContent = '扫描失败。'; return; }
    var list = res.data.candidates || [];
    if (!list.length) { box.textContent = '没有找到明显的鱼鱼数据。可以手动选择 .fishpack 文件。'; return; }
    box.innerHTML = '<p class="subtext">找到 ' + list.length + ' 个候选，点击一个导入：</p>';
    list.forEach(function (item) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'settings-link';
      b.style.width = '100%';
      b.style.margin = '4px 0';
      b.innerHTML = '<span class="settings-link-copy"><strong>' + fishEsc(item.path) + '</strong><em>'
        + fishEsc(item.kind) + ' · 置信度 ' + item.confidence + ' · ' + fishEsc(item.mtime) + '</em></span>';
      b.onclick = function () { fishStageCandidate(item); };
      box.appendChild(b);
    });
  }

  async function fishStageCandidate(item) {
    var pass = '';
    if (String(item.path).toLowerCase().endsWith('.fishpack.enc')) {
      pass = window.prompt('这个包已加密，请输入同步密码') || '';
      if (!pass) return;
    }
    var res = await api('/api/onboarding/stage-candidate', {
      method: 'POST',
      body: { path: item.path, password: pass },
      timeout: 120000
    });
    if (!res.ok) {
      showAlert($('fishAlert'), friendlyError(res.data, '导入候选失败。'));
      return;
    }
    toast('已放入 staging，开始预览。', 'ok');
    await fishPreviewExisting();
  }

  async function fishPreviewExisting() {
    var res = await api('/api/onboarding/preview', { method:'POST', body:{mode:'existing'}, timeout:30000 });
    var box = $('fishExistingPreview');
    if (!res.ok) { showAlert($('fishAlert'), friendlyError(res.data, '预览失败。')); return; }
    box.innerHTML = '<pre class="code">' + fishEsc(JSON.stringify(res.data, null, 1)) + '</pre>';
  }

  async function fishCommitExisting() {
    var res = await api('/api/onboarding/commit', { method:'POST', body:{mode:'existing', confirm:true}, timeout:60000 });
    if (!res.ok) { showAlert($('fishAlert'), friendlyError(res.data, '导入失败，请重试。')); return; }
    toast('已有鱼鱼数据已导入。', 'ok');
    showScreen('checks'); renderChecks(); refreshChecks({ silent:true }).then(renderChecks);
  }

  /* ------------------------------------------------------------------ *
   * Consent
   * ------------------------------------------------------------------ */

  async function agreeConsent() {
    clearAlert(els.consentAlert);
    setLoading(els.btnAgree, true);
    els.btnRefuse.disabled = true;
    var res = await api('/api/consent', {
      method: 'POST',
      body: { accepted: true },
      timeout: 12000
    });
    setLoading(els.btnAgree, false);
    els.btnRefuse.disabled = false;

    if (!res.ok) {
      showAlert(els.consentAlert, friendlyError(res.data, '确认失败，请重试。'));
      return;
    }
    toast('已记录你的同意决定。', 'ok');
    showFishScreen();
    var checked = await refreshChecks({ silent: true });
    renderChecks();
    if (!checked.ok) {
      showAlert(els.checksAlert, friendlyError(checked.data, '自动检查未完成，请点击「重新检查」。'), 'is-warn');
    }
  }

  function askRefuse() {
    openModal({
      kicker: 'DECLINE',
      title: '拒绝并退出？',
      body: '拒绝版权与免责声明后无法继续使用 Lysmor，应用将退出。你的拒绝决定会记录在本机，之后仍可重新启动并再次选择。',
      confirmLabel: '确认拒绝',
      danger: true,
      onConfirm: refuseConsent
    });
  }

  async function refuseConsent(button) {
    setLoading(button, true);
    var res = await api('/api/consent', {
      method: 'POST',
      body: { accepted: false },
      timeout: 12000
    });
    setLoading(button, false);
    closeModal();
    if (!res.ok) {
      toast('无法记录拒绝决定：' + friendlyError(res.data, '本地服务未响应。'), 'bad', 6000);
    }
    /* optional hook: newer backends may expose /api/exit */
    try { await api('/api/exit', { method: 'GET', timeout: 2500 }); } catch (err) { /* ignore */ }
    showRefusedExit();
  }

  /* ------------------------------------------------------------------ *
   * Environment checks
   * ------------------------------------------------------------------ */

  function normalizeChecks(raw) {
    var result = { ready: false, allRequiredOk: false, items: [] };
    if (!raw) return result;
    var items = [];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (typeof raw === 'object') {
      if (Array.isArray(raw.items)) items = raw.items;
      else if (Array.isArray(raw.checks)) items = raw.checks;
      if (typeof raw.ready === 'boolean') result.ready = raw.ready;
    }
    result.items = items.map(function (item, index) {
      if (!item || typeof item !== 'object') item = {};
      var id = String(item.id || item.key || item.name || ('item-' + index));
      var label = String(item.label || item.title || item.name || id);
      var required = item.required === undefined ? !item.optional : !!item.required;
      var ok = item.ok !== undefined ? !!item.ok : !!(item.passed !== undefined ? item.passed : item.pass);
      var detail = item.detail === null || item.detail === undefined ? '' : String(item.detail);
      var action = null;
      if (typeof item.action === 'string' && item.action.trim()) action = item.action.trim();
      else if (item.action && typeof item.action === 'object') action = item.action;
      return { id: id, label: label, required: required, ok: ok, detail: detail, action: action };
    });
    var requiredItems = result.items.filter(function (item) { return item.required; });
    var allRequiredOk = requiredItems.length > 0 && requiredItems.every(function (item) { return item.ok; });
    result.allRequiredOk = allRequiredOk;
    result.ready = result.ready || allRequiredOk;
    return result;
  }

  async function refreshChecks(options) {
    options = options || {};
    if (options.button) setLoading(options.button, true);
    if (!options.silent) setChecksLoading(true);
    clearAlert(els.checksAlert);
    var res = await api('/api/check', { method: 'POST', body: {}, timeout: 30000 });
    if (options.button) setLoading(options.button, false);
    setChecksLoading(false);
    if (res.ok && res.data && res.data.checks) {
      state.checks = normalizeChecks(res.data.checks);
      return { ok: true, data: res.data };
    }
    return { ok: false, data: res.data };
  }

  function setChecksLoading(loading) {
    if (!els.requiredList || !els.optionalList) return;
    els.requiredList.classList.toggle('is-loading', !!loading);
    els.optionalList.classList.toggle('is-loading', !!loading);
  }

  function findCheck(matcher) {
    for (var i = 0; i < state.checks.items.length; i += 1) {
      var item = state.checks.items[i];
      if (matcher.test(item.id + ' ' + item.label)) return item;
    }
    return null;
  }

  function buildCheckRow(item, index) {
    var row = document.createElement('div');
    row.className = 'check-row' + (item.ok ? ' is-ok' : ' is-bad') + (item.required ? '' : ' is-optional');
    row.style.animationDelay = Math.min(index * 45, 270) + 'ms';

    var status = document.createElement('span');
    status.className = 'check-status';
    status.innerHTML = iconSvg(item.ok ? 'check' : (item.required ? 'x' : 'dash'));

    var main = document.createElement('div');
    main.className = 'check-main';
    var title = document.createElement('div');
    title.className = 'check-title';
    var name = document.createElement('span');
    name.textContent = item.label;
    title.appendChild(name);
    var badge = document.createElement('span');
    badge.className = 'chip chip--sm ' + (item.required ? (item.ok ? 'chip--ok' : 'chip--bad') : 'chip--ghost');
    badge.textContent = item.required ? (item.ok ? '必需 · 已通过' : '必需 · 未通过') : (item.ok ? '可选 · 已就绪' : '可选');
    title.appendChild(badge);
    main.appendChild(title);
    if (item.detail) {
      var detail = document.createElement('p');
      detail.className = 'check-detail';
      detail.textContent = item.detail;
      main.appendChild(detail);
    }

    var actions = document.createElement('div');
    actions.className = 'check-actions';
    var action = resolveItemAction(item);
    if (action) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = action.label;
      button.addEventListener('click', function () { action.run(); });
      actions.appendChild(button);
    }

    row.appendChild(status);
    row.appendChild(main);
    row.appendChild(actions);
    return row;
  }

  function buildEmptyCheckRow(message, detail) {
    var row = document.createElement('div');
    row.className = 'check-row is-optional';
    var status = document.createElement('span');
    status.className = 'check-status';
    status.innerHTML = iconSvg('dash');
    var main = document.createElement('div');
    main.className = 'check-main';
    var title = document.createElement('div');
    title.className = 'check-title';
    title.textContent = message;
    main.appendChild(title);
    if (detail) {
      var note = document.createElement('p');
      note.className = 'check-detail';
      note.textContent = detail;
      main.appendChild(note);
    }
    row.appendChild(status);
    row.appendChild(main);
    row.appendChild(document.createElement('div'));
    return row;
  }

  function renderChecks() {
    var checks = state.checks || { items: [], allRequiredOk: false };
    var required = checks.items.filter(function (item) { return item.required; });
    var optional = checks.items.filter(function (item) { return !item.required; });
    var okCount = required.filter(function (item) { return item.ok; }).length;

    if (els.requiredList) {
      els.requiredList.textContent = '';
      if (required.length === 0) {
        els.requiredList.appendChild(buildEmptyCheckRow('尚未获取检查结果', '点击「重新检查」读取本机环境状态。'));
      } else {
        required.forEach(function (item, index) {
          els.requiredList.appendChild(buildCheckRow(item, index));
        });
      }
    }

    if (els.optionalList) {
      els.optionalList.textContent = '';
      if (optional.length === 0) {
        els.optionalGroup.hidden = true;
        els.optionalList.hidden = true;
      } else {
        els.optionalGroup.hidden = false;
        els.optionalList.hidden = false;
        optional.forEach(function (item, index) {
          els.optionalList.appendChild(buildCheckRow(item, index));
        });
      }
    }

    if (els.checksSummary) {
      els.checksSummary.textContent = '必需项 ' + okCount + ' / ' + required.length;
    }
    if (els.checksBar) {
      var pct = required.length ? Math.round((okCount / required.length) * 100) : 0;
      els.checksBar.style.width = pct + '%';
    }

    var allOk = checks.allRequiredOk;
    if (els.btnChecksNext) {
      els.btnChecksNext.disabled = !allOk;
      els.btnChecksNext.setAttribute('aria-disabled', allOk ? 'false' : 'true');
    }
    if (els.checksNote) {
      els.checksNote.classList.remove('is-ok', 'is-bad');
      if (required.length === 0) {
        els.checksNote.textContent = '尚未获取检查结果，请点击「重新检查」。';
      } else if (allOk) {
        els.checksNote.textContent = '环境就绪：全部必需项已通过，可以继续下一步。';
        els.checksNote.classList.add('is-ok');
      } else {
        var missing = required.filter(function (item) { return !item.ok; }).map(function (item) { return item.label; });
        var shown = missing.slice(0, 3).join('、');
        if (missing.length > 3) shown += ' 等 ' + missing.length + ' 项';
        els.checksNote.textContent = '还有 ' + missing.length + ' 项必需检查未通过：' + shown + '。完成配置后才能进入下一步。';
        els.checksNote.classList.add('is-bad');
      }
    }
  }

  function resolveItemAction(item) {
    var combined = (item.id + ' ' + item.label).toLowerCase();
    if (item.action) {
      if (typeof item.action === 'string') {
        var value = item.action;
        if (/^https?:\/\//i.test(value)) {
          var linkName = officialKeyForUrl(value);
          if (linkName) {
            return {
              label: linkName === 'watt' ? '打开下载页' : '打开官网',
              run: function () { openOfficial(linkName); }
            };
          }
          return { label: '复制链接', run: function () { openExternal(value); } };
        }
        if (SCREEN_STEP[value] || value === 'main') {
          return { label: screenActionLabel(value), run: function () { navigate(value); } };
        }
        if (DEFAULT_LINKS[value]) {
          return { label: '打开官方页面', run: function () { openOfficial(value); } };
        }
        if (value === 'recheck') {
          return { label: '重新检查', run: function () { runRecheck(); } };
        }
        return { label: '处理', run: function () { navigate('checks'); } };
      }
      var label = String(item.action.label || '处理');
      if (item.action.screen) return { label: label, run: function () { navigate(String(item.action.screen)); } };
      if (item.action.url) return { label: label, run: function () { openExternal(String(item.action.url)); } };
      if (item.action.link) return { label: label, run: function () { openOfficial(String(item.action.link)); } };
      if (item.action.type === 'recheck') return { label: label, run: function () { runRecheck(); } };
    }

    if (item.ok) {
      if (/deepseek|api.?key|模型/.test(combined)) {
        return { label: '修改配置', run: openDeepSeekScreen };
      }
      return null;
    }

    if (/consent|声明|版权/.test(combined)) return { label: '去同意', run: function () { showScreen('consent'); } };
    if (/account|login|auth|账号|登录/.test(combined)) return { label: '重新登录', run: relogin };
    if (/deepseek|api.?key|模型/.test(combined)) return { label: '去配置', run: openDeepSeekScreen };
    if (/watt/.test(combined)) return { label: '打开下载页', run: function () { openOfficial('watt'); } };
    return null;
  }

  function officialKeyForUrl(url) {
    var keys = Object.keys(DEFAULT_LINKS);
    var normalized = String(url || '').replace(/\/+$/, '');
    for (var i = 0; i < keys.length; i += 1) {
      var key = keys[i];
      var known = (state.links[key] || DEFAULT_LINKS[key] || '').replace(/\/+$/, '');
      if (known && normalized === known) return key;
    }
    return null;
  }

  function screenActionLabel(screen) {
    if (screen === 'deepseek') return '去配置';
    if (screen === 'consent') return '去同意';
    if (screen === 'login') return '重新登录';
    if (screen === 'components') return '去设置';
    return '继续';
  }

  async function runRecheck() {
    clearAlert(els.checksAlert);
    var result = await refreshChecks({ button: els.btnRecheck });
    if (!result.ok) {
      showAlert(els.checksAlert, friendlyError(result.data, '环境检查失败，请重试。'), 'is-warn');
      return;
    }
    renderChecks();
    toast(state.checks.allRequiredOk ? '环境检查通过，全部必需项就绪。' : '检查完成，仍有必需项未通过。',
      state.checks.allRequiredOk ? 'ok' : 'warn');
  }

  async function relogin() {
    try { await api('/api/auth/logout', { method: 'POST', body: {}, timeout: 8000 }); } catch (err) { /* ignore */ }
    state.user = null;
    state.checks = normalizeChecks(null);
    resetLiveCache();
    updateLoginHints({ has_account: true });
    showScreen('login');
    toast('已退出当前本机会话，请重新登录。', 'info');
  }

  /* ------------------------------------------------------------------ *
   * DeepSeek
   * ------------------------------------------------------------------ */

  function openDeepSeekScreen(from) {
    state.dsFrom = from === 'settings' ? 'settings' : 'checks';
    clearAlert(els.dsAlert);
    var base = state.config.api_base || DEFAULT_BASE;
    if (!els.dsBase.value || els.dsBase.dataset.auto === '1') {
      els.dsBase.value = base;
      els.dsBase.dataset.auto = '1';
    }
    els.dsKey.value = '';
    updateDeepSeekStatus();
    showScreen('deepseek');
    window.setTimeout(function () {
      if (state.screen === 'deepseek' && els.dsKey) els.dsKey.focus();
    }, 280);
  }

  function updateDeepSeekStatus() {
    if (!els.dsStatus) return;
    els.dsStatus.hidden = false;
    els.dsStatus.classList.remove('is-ok', 'is-warn');
    var item = findCheck(/deepseek|api.?key|模型/i);
    var configured = !!state.config.deepseek_configured;
    if (item && item.ok) {
      els.dsStatus.classList.add('is-ok');
      els.dsStatusText.textContent = '已配置 · 连接正常';
    } else if (configured) {
      els.dsStatus.classList.add('is-warn');
      els.dsStatusText.textContent = '已保存 · 待验证';
    } else {
      els.dsStatusText.textContent = '未配置';
    }
    els.dsKeyHint.textContent = configured
      ? '已保存一个 Key（不会回显）。输入新的 Key 可覆盖。'
      : '保存后会立即发起一次最小请求验证 Key，只用于本机。';
  }

  async function saveDeepSeek() {
    clearAlert(els.dsAlert);
    var base = (els.dsBase.value || '').trim() || DEFAULT_BASE;
    var key = (els.dsKey.value || '').trim();

    if (!/^https?:\/\//i.test(base)) {
      showAlert(els.dsAlert, 'API Base 需要以 http:// 或 https:// 开头。');
      els.dsBase.focus();
      return;
    }
    if (!key) {
      showAlert(els.dsAlert, '请输入 DeepSeek API Key。Key 只保存在本机。');
      els.dsKey.focus();
      return;
    }

    setLoading(els.btnDsSave, true);
    var res = await api('/api/deepseek', {
      method: 'POST',
      body: { key: key, base_url: base },
      timeout: 45000
    });
    setLoading(els.btnDsSave, false);

    if (res.data && res.data.checks) state.checks = normalizeChecks(res.data.checks);
    state.config.api_base = base;
    if (res.status !== 0) state.config.deepseek_configured = true;
    updateDeepSeekStatus();

    if (res.ok) {
      els.dsKey.value = '';
      showAlert(els.dsAlert, '连接成功：Key 已加密保存在本机，测试请求通过。', 'is-ok');
      toast('DeepSeek 连接成功。', 'ok');
      window.setTimeout(function () {
        if (state.screen === 'deepseek') {
          if (state.dsFrom === 'settings') {
            state.dsFrom = 'checks';
            openSettingsScreen();
            return;
          }
          showScreen('checks');
          renderChecks();
        }
      }, 1200);
      return;
    }

    var detail = res.data && (res.data.detail || res.data.error);
    showAlert(els.dsAlert, '测试未通过：' + friendlyTestDetail(detail) +
      ' 填写的 Key 已保存但暂未验证，可检查后重试。', 'is-info');
  }

  /* ------------------------------------------------------------------ *
   * Optional components
   * ------------------------------------------------------------------ */

  function openComponentsScreen(from) {
    state.compFrom = from === 'settings' ? 'settings' : 'checks';
    updateLinkLabels();
    showScreen('components');
  }

  function updateLinkLabels() {
    var watt = state.links.watt || DEFAULT_LINKS.watt;
    if (els.wattLinkText) els.wattLinkText.textContent = watt;
  }

  async function finishComponents() {
    if (componentsBusy) return;
    componentsBusy = true;
    els.btnComponentsDone.disabled = true;
    els.btnComponentsBack.disabled = true;
    els.btnComponentsSkip.disabled = true;
    setLoading(els.btnComponentsDone, true);
    var result = await refreshChecks({ silent: true });
    setLoading(els.btnComponentsDone, false);
    els.btnComponentsDone.disabled = false;
    els.btnComponentsBack.disabled = false;
    els.btnComponentsSkip.disabled = false;
    componentsBusy = false;

    if (!result.ok) {
      toast(friendlyError(result.data, '环境检查失败，请重试。'), 'bad', 5000);
      return;
    }
    renderChecks();
    if (state.checks.ready) {
      if (state.compFrom === 'settings') {
        state.compFrom = 'checks';
        openSettingsScreen();
        toast('可选组件设置已保存。', 'ok');
        return;
      }
      showWelcomeScreen();
    } else {
      state.compFrom = 'checks';
      showScreen('checks');
      renderChecks();
      toast('还有必需项未通过，请先完成配置。', 'warn', 5000);
    }
  }

  /* ------------------------------------------------------------------ *
   * Settings
   * ------------------------------------------------------------------ */

  function resetSettingsCache() {
    state.settings.available = false;
    state.settings.loading = false;
    state.settings.loaded = false;
    state.settings.username = '';
    state.settings.autoLogin = true;
    state.settings.dataDir = '';
    state.settings.version = '';
  }

  function openSettingsScreen() {
    if (!state.user) {
      showScreen('login');
      return;
    }
    clearAlert(els.settingsAlert);
    clearAlert(els.pwAlert);
    if (els.pwForm) els.pwForm.reset();
    if (!state.settings.username) state.settings.username = displayName();
    if (els.autoLoginToggle) els.autoLoginToggle.disabled = true;
    renderSettingsUI();
    showScreen('settings');
    loadSettings();
  }

  function renderSettingsUI() {
    var s = state.settings;
    var username = s.username || displayName();
    if (els.settingsUsername) els.settingsUsername.textContent = username || '—';
    if (els.settingsDataDir) els.settingsDataDir.textContent = s.dataDir || '仅保存在本机';
    if (els.settingsVersion) els.settingsVersion.textContent = s.version ? 'v' + s.version : '—';
    if (els.settingsVersionChip) {
      els.settingsVersionChip.textContent = s.version ? 'Lysmor v' + s.version : 'Lysmor Desktop';
    }
    if (els.autoLoginToggle) {
      els.autoLoginToggle.checked = s.autoLogin !== false;
      els.autoLoginToggle.disabled = !s.available || !!s.loading;
    }
    if (els.autoLoginState) {
      els.autoLoginState.classList.remove('is-ok', 'is-warn');
      if (s.loading) {
        els.autoLoginState.textContent = '正在读取本机设置…';
      } else if (!s.available) {
        els.autoLoginState.textContent = '本机设置接口暂不可用；当前显示的是页面内可用的信息。';
        els.autoLoginState.classList.add('is-warn');
      } else {
        els.autoLoginState.textContent = s.autoLogin
          ? '当前：自动登录（启动后不再询问密码）'
          : '当前：启动时要求密码';
        els.autoLoginState.classList.add('is-ok');
      }
    }
    if (els.sideUser) els.sideUser.textContent = displayName();
    updateSettingsStatuses();
  }

  function updateSettingsStatuses() {
    var configured = !!(state.config && state.config.deepseek_configured);
    var dsItem = findCheck(/deepseek|api.?key|模型/i);
    if (els.deepseekStatusChip) {
      els.deepseekStatusChip.classList.remove('is-ok', 'is-warn');
      if (dsItem && dsItem.ok) {
        els.deepseekStatusChip.textContent = '已配置 · 正常';
        els.deepseekStatusChip.classList.add('is-ok');
      } else if (configured) {
        els.deepseekStatusChip.textContent = '已保存 · 待验证';
        els.deepseekStatusChip.classList.add('is-warn');
      } else {
        els.deepseekStatusChip.textContent = '未配置';
      }
    }
  }

  async function loadSettings() {
    if (!state.user) {
      showScreen('login');
      return;
    }
    var s = state.settings;
    s.loading = true;
    if (els.autoLoginToggle) els.autoLoginToggle.disabled = true;
    renderSettingsUI();
    var res = await api('/api/settings', { timeout: 12000 });
    s.loading = false;
    if (state.screen !== 'settings') return;
    if (res.ok && res.data && res.data.ok !== false) {
      s.available = true;
      s.loaded = true;
      if (typeof res.data.username === 'string' && res.data.username) {
        s.username = res.data.username;
        if (state.user) state.user.username = res.data.username;
      }
      s.autoLogin = res.data.auto_login !== false;
      s.dataDir = typeof res.data.data_dir === 'string' ? res.data.data_dir : '';
      s.version = typeof res.data.version === 'string' ? res.data.version : '';
      renderSettingsUI();
      return;
    }
    s.available = false;
    renderSettingsUI();
    if (res.status === 401) {
      showAlert(els.settingsAlert, '登录状态已失效，请重新登录。', 'is-warn');
      return;
    }
    showAlert(
      els.settingsAlert,
      '暂时读不到本机设置（设置接口未响应）。已显示页面内可用的信息，修改密码与组件入口仍可尝试。',
      'is-warn'
    );
  }

  async function toggleAutoLogin() {
    if (!els.autoLoginToggle || settingsBusy) return;
    var next = !!els.autoLoginToggle.checked;
    var previous = state.settings.autoLogin;
    if (!state.settings.available) {
      els.autoLoginToggle.checked = previous;
      showAlert(els.settingsAlert, '本机设置接口暂不可用，无法修改自动登录。', 'is-warn');
      return;
    }
    settingsBusy = true;
    els.autoLoginToggle.disabled = true;
    clearAlert(els.settingsAlert);
    var res = await api('/api/settings', {
      method: 'POST',
      body: { auto_login: next },
      timeout: 12000
    });
    settingsBusy = false;
    if (state.screen !== 'settings') return;
    if (res.ok) {
      state.settings.autoLogin = next;
      showAlert(els.settingsAlert, next
        ? '已开启自动登录：下次启动直接进入应用。'
        : '已关闭自动登录：下次启动需要输入密码。', 'is-ok');
      toast(next ? '已开启自动登录。' : '已改为启动时要求密码。', 'ok');
    } else {
      els.autoLoginToggle.checked = previous;
      showAlert(els.settingsAlert, friendlyError(res.data, '保存启动设置失败，请重试。'));
    }
    renderSettingsUI();
  }

  async function submitChangePassword() {
    if (settingsBusy) return;
    clearAlert(els.pwAlert);
    var oldPw = els.oldPassword.value || '';
    var newPw = els.newPassword.value || '';
    var confirmPw = els.confirmPassword.value || '';

    if (!oldPw) {
      showAlert(els.pwAlert, '请输入旧密码。');
      els.oldPassword.focus();
      return;
    }
    if (!newPw) {
      showAlert(els.pwAlert, '请输入新密码。');
      els.newPassword.focus();
      return;
    }
    if (newPw.length < 8) {
      showAlert(els.pwAlert, '为了安全，新密码请至少 8 位。');
      els.newPassword.focus();
      return;
    }
    if (newPw.length > 256) {
      showAlert(els.pwAlert, '新密码不能超过 256 个字符。');
      els.newPassword.focus();
      return;
    }
    if (newPw === oldPw) {
      showAlert(els.pwAlert, '新密码不能和旧密码相同。');
      els.newPassword.focus();
      return;
    }
    if (newPw !== confirmPw) {
      showAlert(els.pwAlert, '两次输入的新密码不一致。');
      els.confirmPassword.focus();
      return;
    }

    settingsBusy = true;
    setLoading(els.btnChangePassword, true);
    var res = await api('/api/auth/change-password', {
      method: 'POST',
      body: { old: oldPw, new: newPw },
      timeout: 30000
    });
    setLoading(els.btnChangePassword, false);
    settingsBusy = false;
    els.oldPassword.value = '';
    els.newPassword.value = '';
    els.confirmPassword.value = '';

    if (!res.ok) {
      showAlert(els.pwAlert, friendlyError(res.data, '修改密码失败，请重试。'));
      return;
    }

    showAlert(els.pwAlert, '已改密，需要重新登录。', 'is-ok');
    toast('密码已修改，请用新密码重新登录。', 'ok', 5000);
    try {
      await api('/api/auth/logout', { method: 'POST', body: {}, timeout: 8000 });
    } catch (err) {
      /* 容错：即使本机服务没有登出接口，也回到登录页。 */
    }
    window.setTimeout(function () {
      if (state.screen !== 'settings') return;
      resetSettingsCache();
      state.user = null;
      state.data = null;
      state.checks = normalizeChecks(null);
      resetLiveCache();
      updateLoginHints({ has_account: true });
      showScreen('login');
      if (els.password) els.password.value = '';
      showAlert(els.authAlert, '密码已修改，请用新密码重新登录。', 'is-ok');
    }, 1300);
  }

  function askLogout() {
    openModal({
      kicker: 'ACCOUNT',
      title: '退出登录？',
      body: '退出后需要重新输入密码；本机账号、配置与数据不会被删除。',
      confirmLabel: '退出登录',
      danger: true,
      onConfirm: confirmLogout
    });
  }

  async function confirmLogout(button) {
    setLoading(button, true);
    var res = await api('/api/auth/logout', { method: 'POST', body: {}, timeout: 8000 });
    setLoading(button, false);
    closeModal();
    resetToLogin(
      res.ok ? '已退出登录。' : '本机服务未响应，已清除当前界面登录状态。',
      res.ok ? 'info' : 'warn'
    );
  }

  function resetToLogin(message, kind) {
    resetSettingsCache();
    state.user = null;
    state.data = null;
    state.checks = normalizeChecks(null);
    state.hubActive = false;
    if (els.hubFrame) els.hubFrame.src = 'about:blank';
    resetLiveCache();
    if (els.oldPassword) els.oldPassword.value = '';
    if (els.newPassword) els.newPassword.value = '';
    if (els.confirmPassword) els.confirmPassword.value = '';
    updateLoginHints({ has_account: true });
    showScreen('login');
    if (message) toast(message, kind || 'info');
  }

  function leaveSettings() {
    if (!state.user) {
      showScreen('login');
      return;
    }
    if (state.checks.ready) {
      if (state.hubActive) showHubScreen();
      else showMainScreen();
      return;
    }
    showScreen('checks');
    renderChecks();
  }

  /* ------------------------------------------------------------------ *
   * Welcome / enter app
   * ------------------------------------------------------------------ */

  function showWelcomeScreen() {
    if (!state.checks.ready) {
      showScreen('checks');
      renderChecks();
      return;
    }
    preloadHubFrame();
    if (els.welcomeUser) els.welcomeUser.textContent = displayName();
    if (els.welcomeChecks) {
      els.welcomeChecks.textContent = '';
      var required = state.checks.items.filter(function (item) { return item.required && item.ok; });
      if (required.length === 0) {
        var fallback = document.createElement('li');
        fallback.innerHTML = iconSvg('check');
        var fallbackText = document.createElement('span');
        fallbackText.textContent = '环境检查全部通过';
        fallback.appendChild(fallbackText);
        els.welcomeChecks.appendChild(fallback);
      } else {
        required.forEach(function (item) {
          var li = document.createElement('li');
          li.innerHTML = iconSvg('check');
          var span = document.createElement('span');
          span.textContent = item.label;
          li.appendChild(span);
          els.welcomeChecks.appendChild(li);
        });
      }
    }
    showScreen('welcome');
  }

  async function enterApp() {
    setLoading(els.btnEnter, true);
    var res = await api('/api/enter', { method: 'POST', body: {}, timeout: 15000 });
    setLoading(els.btnEnter, false);
    if (res.ok) {
      enterHubWithTransition();
      return;
    }
    if (res.status === 409) {
      showScreen('checks');
      renderChecks();
      toast('必需项尚未全部通过，请先完成环境检查。', 'warn', 5000);
      return;
    }
    toast(friendlyError(res.data, '进入应用失败，请重试。'), 'bad', 5000);
  }

  function preloadHubFrame() {
    if (!els.hubFrame) return;
    var current = els.hubFrame.getAttribute('src') || '';
    if (current === 'about:blank' || current === '') {
      els.hubFrame.src = state.hubUrl || HUB_URL;
    }
  }

  function prefersReducedMotion() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (err) {
      return false;
    }
  }

  function enterHubWithTransition() {
    if (!els.hubFrame) {
      showHubScreen();
      return;
    }
    if (prefersReducedMotion()) {
      showHubScreen();
      return;
    }
    preloadHubFrame();
    var overlay = els.enterTransition;
    if (overlay) {
      overlay.hidden = false;
      overlay.classList.remove('is-running', 'is-finishing');
      void overlay.offsetWidth;
      overlay.classList.add('is-running');
    }
    document.body.classList.remove('is-entering-hub');
    void document.body.offsetWidth;
    document.body.classList.add('is-entering-hub');
    showHubScreen();
    if (overlay) {
      window.setTimeout(function () {
        overlay.hidden = true;
        overlay.classList.remove('is-running', 'is-finishing');
        document.body.classList.remove('is-entering-hub');
      }, 2250);
    } else {
      window.setTimeout(function () {
        document.body.classList.remove('is-entering-hub');
      }, 2000);
    }
  }

  function showHubScreen() {
    state.hubActive = true;
    preloadHubFrame();
    showScreen('hub');
  }

  function showMainScreen() {
    state.user = state.user || (state.data && state.data.user) || null;
    if (els.sideUser) els.sideUser.textContent = displayName();
    if (els.userAvatar) els.userAvatar.textContent = avatarLetter();
    setModule(state.module || 'chat', true);
    showScreen('main');
    prefetchModules();
  }

  /* ------------------------------------------------------------------ *
   * Main workspace — real read-only module views
   * ------------------------------------------------------------------ */

  var LIVE_ERROR_FALLBACK = '读取本机数据失败，请稍后重试。';

  function liveErrorMessage(res) {
    var data = (res && res.data) || {};
    if (data.error && ERROR_MAP[data.error]) return ERROR_MAP[data.error];
    if (res && res.status === 0) return ERROR_MAP.network;
    if (res && res.status === 403) return ERROR_MAP.invalid_local_token;
    if (res && res.status === 503) return ERROR_MAP.local_service_unavailable;
    return LIVE_ERROR_FALLBACK;
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (err) {
      return false;
    }
  }

  function withViewTransition(update) {
    if (prefersReducedMotion()) {
      update();
      return;
    }
    if (typeof document.startViewTransition === 'function') {
      try {
        var transition = document.startViewTransition(update);
        /* 连续快速切换时浏览器可能跳过旧转场，处理这些 promise 以免未捕获异常。 */
        if (transition) {
          if (transition.ready && typeof transition.ready.catch === 'function') {
            transition.ready.catch(function () {});
          }
          if (transition.finished && typeof transition.finished.catch === 'function') {
            transition.finished.catch(function () {});
          }
        }
        return;
      } catch (err) {
        /* fall through to the CSS fallback */
      }
    }
    if (els.wsStage) {
      els.wsStage.classList.add('is-vt-fallback');
      update();
      window.setTimeout(function () {
        if (els.wsStage) els.wsStage.classList.remove('is-vt-fallback');
      }, 520);
      return;
    }
    update();
  }

  function moduleView(id) {
    if (!els.wsStage) return null;
    return els.wsStage.querySelector('.module-view[data-view="' + id + '"]');
  }

  function flashHead() {
    if (!els.wsHead) return;
    els.wsHead.classList.remove('is-switching');
    void els.wsHead.offsetWidth;
    els.wsHead.classList.add('is-switching');
  }

  function updateModuleChrome(id) {
    var module = MODULES[id];
    if (!module) return;
    if (els.sideNav) {
      var buttons = els.sideNav.querySelectorAll('.nav-item[data-module]');
      Array.prototype.forEach.call(buttons, function (button) {
        var active = button.getAttribute('data-module') === id;
        button.classList.toggle('is-active', active);
        if (active) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      });
    }
    if (els.moduleKicker) els.moduleKicker.textContent = module.kicker;
    if (els.moduleTitle) els.moduleTitle.textContent = module.title;
  }

  function showModuleView(id, entering) {
    if (!els.wsStage) return;
    var views = els.wsStage.querySelectorAll('.module-view');
    Array.prototype.forEach.call(views, function (view) {
      view.classList.remove('is-entering', 'is-refreshed');
      view.hidden = view.getAttribute('data-view') !== id;
    });
    var current = moduleView(id);
    if (!current) return;
    try {
      if (id === 'video' && els.videoFrame && els.videoFrame.src === 'about:blank') {
        els.videoFrame.src = els.videoFrame.getAttribute('data-src');
      }
      if (id === 'house' && els.houseFrame && els.houseFrame.src === 'about:blank') {
        els.houseFrame.src = els.houseFrame.getAttribute('data-src');
      }
    } catch (e) {}
    if (entering) {
      void current.offsetWidth;
      current.classList.add('is-entering');
    }
  }

  function setModule(id, silent) {
    var module = MODULES[id];
    if (!module) return;
    var changed = state.module !== id;
    state.module = id;
    updateModuleChrome(id);
    var entering = changed || state.screen !== 'main';
    var apply = function () {
      showModuleView(id, entering);
      renderModule(id, { entering: entering });
      if (changed && els.wsBody) els.wsBody.scrollTop = 0;
      if (changed) flashHead();
      syncWorkspaceStatus();
    };
    if (!silent && changed && state.screen === 'main') {
      withViewTransition(apply);
    } else {
      apply();
    }
    if (changed) document.title = 'Lysmor · ' + module.title;
    ensureModuleData(id, { force: false });
  }

  function prefetchModules() {
    ['services', 'status', 'life', 'gallery', 'video'].forEach(function (key) {
      var entry = state.live[key];
      if (entry && !entry.loading && !entry.data) ensureLive(key, { force: false });
    });
  }

  function ensureModuleData(id, options) {
    var keys = MODULE_DATA[id] || [];
    keys.forEach(function (key) { ensureLive(key, options); });
  }

  function ensureLive(key, options) {
    options = options || {};
    var entry = state.live[key];
    if (!entry || !LIVE_PATH[key]) return;
    if (entry.loading) return;
    var now = Date.now();
    if (!options.force && entry.at && (now - entry.at) < (LIVE_TTL[key] || 15000)) {
      syncWorkspaceStatus();
      return;
    }
    entry.loading = true;
    entry.seq += 1;
    var seq = entry.seq;
    entry.error = '';
    if (!entry.data) entry.status = 'loading';
    if (options.force) setRefreshLoading(key, true);
    renderCurrentModule();
    syncWorkspaceStatus();

    api(LIVE_PATH[key], { timeout: 9000 }).then(function (res) {
      if (seq !== entry.seq) return;
      entry.loading = false;
      entry.at = Date.now();
      clearSkeletonTimer(entry);
      entry.skeletonShown = false;
      if (res.ok && res.data && res.data.ok !== false) {
        entry.status = 'ok';
        entry.data = res.data;
        entry.error = '';
      } else {
        entry.status = 'error';
        entry.error = liveErrorMessage(res);
      }
      setRefreshLoading(key, false);
      renderCurrentModule({ refreshed: true });
      syncWorkspaceStatus();
      syncNavAvailability();
    });
  }

  function setRefreshLoading(key, loading) {
    var ids = [];
    Object.keys(REFRESH_BUTTONS).forEach(function (moduleId) {
      if ((MODULE_DATA[moduleId] || []).indexOf(key) === -1) return;
      ids = ids.concat(REFRESH_BUTTONS[moduleId] || []);
    });
    ids.forEach(function (id) {
      var button = $(id);
      if (!button) return;
      if (loading) setLoading(button, true);
      else if (button.classList.contains('is-loading')) setLoading(button, false);
    });
  }

  function clearSkeletonTimer(entry) {
    if (!entry) return;
    if (entry.timer) {
      window.clearTimeout(entry.timer);
      entry.timer = 0;
    }
  }

  function renderCurrentModule(options) {
    if (!state.module || !els.wsStage) return;
    renderModule(state.module, options || {});
  }

  function renderModule(id, options) {
    options = options || {};
    if (id === 'life') renderLife(options);
    else if (id === 'gallery') renderGallery(options);
    else if (id === 'video') renderVideo(options);
    else if (id === 'services') renderServices(options);
    else if (id === 'chat') renderChat(options);
    else if (id === 'house') renderHouse(options);
    if (options.refreshed) markRefreshed(moduleView(id));
  }

  function markRefreshed(view) {
    if (!view) return;
    view.classList.remove('is-refreshed');
    void view.offsetWidth;
    view.classList.add('is-refreshed');
  }

  /* ---- shared view helpers ---- */

  function setChip(element, text, kind) {
    if (!element) return;
    element.textContent = text;
    element.classList.remove('chip--ok', 'chip--warn', 'chip--bad', 'chip--ghost');
    element.classList.add('chip--' + (kind || 'ghost'));
  }

  function setModuleState(element, kind, title, description, actionLabel, actionFn) {
    if (!element) return;
    element.hidden = false;
    element.className = 'mv-state is-' + kind;
    element.textContent = '';
    var icon = document.createElement('span');
    icon.className = 'mv-state-icon';
    icon.innerHTML = iconSvg(kind === 'error' ? 'warn' : kind === 'empty' ? 'info' : 'refresh');
    icon.setAttribute('aria-hidden', 'true');
    element.appendChild(icon);
    var heading = document.createElement('h4');
    heading.textContent = title;
    element.appendChild(heading);
    if (description) {
      var copy = document.createElement('p');
      copy.textContent = description;
      element.appendChild(copy);
    }
    if (actionLabel && typeof actionFn === 'function') {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost btn-sm';
      button.textContent = actionLabel;
      button.addEventListener('click', actionFn);
      element.appendChild(button);
    }
  }

  function clearModuleState(element) {
    if (!element) return;
    element.hidden = true;
    element.textContent = '';
    element.className = 'mv-state';
  }

  function loadingHint(text) {
    var wrap = document.createElement('div');
    wrap.className = 'mv-loading-hint';
    var spin = document.createElement('span');
    spin.className = 'mini-spin';
    spin.setAttribute('aria-hidden', 'true');
    var label = document.createElement('span');
    label.textContent = text;
    wrap.appendChild(spin);
    wrap.appendChild(label);
    return wrap;
  }

  function fillLoading(container, text, entry, skeletonFn) {
    if (!container || !entry) return;
    container.hidden = false;
    if (entry.skeletonShown) {
      container.innerHTML = skeletonFn();
      return;
    }
    container.textContent = '';
    container.appendChild(loadingHint(text));
    clearSkeletonTimer(entry);
    entry.timer = window.setTimeout(function () {
      entry.timer = 0;
      if (entry.loading && !entry.data && container.isConnected) {
        entry.skeletonShown = true;
        container.innerHTML = skeletonFn();
      }
    }, SKELETON_DELAY);
  }

  function lifeSkeletonHtml() {
    var rows = '';
    for (var i = 0; i < 5; i += 1) {
      rows += '<div class="sk-row"><span class="sk sk-label"></span><span class="sk sk-bar"></span><span class="sk sk-value"></span></div>';
    }
    return rows;
  }

  function gallerySkeletonHtml() {
    var tiles = '';
    for (var i = 0; i < 8; i += 1) tiles += '<div class="sk sk-tile"></div>';
    return tiles;
  }

  function statusSkeletonHtml() {
    var rows = '';
    for (var i = 0; i < 3; i += 1) {
      rows += '<div class="sk-status-row"><span class="sk sk-dot"></span><span class="sk sk-line"></span><span class="sk sk-value"></span></div>';
    }
    return rows;
  }

  function serviceSkeletonHtml() {
    var rows = '';
    for (var i = 0; i < 4; i += 1) {
      rows += '<div class="sk-status-row"><span class="sk sk-dot"></span><span class="sk sk-line sk-line--wide"></span><span class="sk sk-value"></span></div>';
    }
    return rows;
  }

  function buildStatusRow(title, detail, stateText, ok) {
    var row = document.createElement('div');
    row.className = 'mv-status-row ' + (ok ? 'is-ok' : 'is-bad');
    var dot = document.createElement('span');
    dot.className = 'service-dot';
    var main = document.createElement('div');
    main.className = 'mv-status-main';
    var strong = document.createElement('strong');
    strong.textContent = title;
    main.appendChild(strong);
    if (detail) {
      var em = document.createElement('em');
      em.textContent = detail;
      main.appendChild(em);
    }
    var chip = document.createElement('span');
    chip.className = 'chip chip--sm ' + (ok ? 'chip--ok' : 'chip--warn');
    chip.textContent = stateText;
    row.appendChild(dot);
    row.appendChild(main);
    row.appendChild(chip);
    return row;
  }

  function serviceDetailText(item) {
    var raw = String((item && item.detail) || '').trim();
    if (/^HTTP \d{3}$/.test(raw)) return raw;
    return item && item.ok ? '' : '未响应';
  }

  function buildServiceRow(item) {
    var ok = !!(item && item.ok);
    var row = document.createElement('div');
    row.className = 'service-row ' + (ok ? 'is-ok' : 'is-bad');
    var dot = document.createElement('span');
    dot.className = 'service-dot';
    var name = document.createElement('span');
    name.className = 'service-name';
    name.textContent = String((item && item.name) || (item && item.id) || '服务');
    var url = document.createElement('span');
    url.className = 'service-url';
    url.textContent = String((item && item.url) || '');
    var meta = document.createElement('span');
    meta.className = 'service-meta';
    var detail = document.createElement('span');
    detail.className = 'service-detail';
    detail.textContent = serviceDetailText(item);
    var state = document.createElement('span');
    state.className = 'service-state';
    state.textContent = ok ? '在线' : '未连接';
    var latency = document.createElement('span');
    latency.className = 'service-latency';
    var ms = Number(item && item.latency_ms);
    latency.textContent = isFinite(ms) ? Math.max(0, Math.round(ms)) + ' ms' : '';
    meta.appendChild(detail);
    meta.appendChild(state);
    meta.appendChild(latency);
    row.appendChild(dot);
    row.appendChild(name);
    row.appendChild(url);
    row.appendChild(meta);
    return row;
  }

  function findServiceItem(id) {
    var entry = state.live.services;
    var items = entry && entry.data && Array.isArray(entry.data.items) ? entry.data.items : [];
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (!item) continue;
      if (item.id === id) return item;
      if (String(item.name || '').toLowerCase().indexOf(id) >= 0) return item;
    }
    return null;
  }

  function formatCount(value) {
    var num = Number(value);
    return isFinite(num) && num >= 0 ? String(Math.round(num)) : '—';
  }

  function formatHouseNow(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text) return '—';
    return text.length > 40 ? text.slice(0, 40) + '…' : text;
  }

  /* ---- life ---- */

  function buildLifeText(label, text) {
    var box = document.createElement('div');
    box.className = 'life-text';
    var labelEl = document.createElement('span');
    labelEl.className = 'life-text-label';
    labelEl.textContent = label;
    var body = document.createElement('p');
    body.className = 'life-text-body';
    body.textContent = text;
    box.appendChild(labelEl);
    box.appendChild(body);
    return box;
  }

  function renderLife() {
    var entry = state.live.life;
    var data = entry.data;
    if (!els.lifeValues) return;
    if (!data) {
      clearModuleState(els.lifeState);
      els.lifeTexts.hidden = true;
      if (entry.status === 'error') {
        els.lifeValues.hidden = true;
        setModuleState(els.lifeState, 'error', '生命服务未连接',
          '无法读取本机生命数据。只读面板不会伪造数值或状态。', '重新检测',
          function () { ensureLive('life', { force: true }); });
        if (els.lifeChip) els.lifeChip.textContent = '未连接';
      } else {
        els.lifeValues.hidden = false;
        fillLoading(els.lifeValues, '正在读取生命体征…', entry, lifeSkeletonHtml);
        if (els.lifeChip) els.lifeChip.textContent = '读取中';
      }
      return;
    }

    var values = Array.isArray(data.values) ? data.values : [];
    if (!values.length) {
      clearModuleState(els.lifeState);
      els.lifeValues.hidden = true;
      els.lifeTexts.hidden = true;
      setModuleState(els.lifeState, 'empty', '暂无生命数据',
        '本机生命服务已连接，但没有返回可展示的数值。', '重新检测',
        function () { ensureLive('life', { force: true }); });
      if (els.lifeChip) els.lifeChip.textContent = '在线';
      return;
    }

    clearModuleState(els.lifeState);
    els.lifeValues.hidden = false;
    els.lifeValues.textContent = '';
    values.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'life-row';
      var label = document.createElement('span');
      label.className = 'life-label';
      label.textContent = String(item.label || item.id || '数值');
      var track = document.createElement('span');
      track.className = 'life-track';
      var fill = document.createElement('i');
      fill.className = 'life-fill';
      var max = Number(item.max);
      var value = Number(item.value);
      if (!isFinite(max) || max <= 0) max = 1;
      if (!isFinite(value)) value = 0;
      var ratio = Math.max(0, Math.min(1, value / max));
      fill.style.width = Math.round(ratio * 100) + '%';
      if (ratio > 0 && ratio <= 0.25) fill.classList.add('is-low');
      track.appendChild(fill);
      var num = document.createElement('span');
      num.className = 'life-value';
      num.textContent = Math.round(ratio * 100) + '%';
      row.appendChild(label);
      row.appendChild(track);
      row.appendChild(num);
      els.lifeValues.appendChild(row);
    });

    var texts = data.texts && typeof data.texts === 'object' ? data.texts : {};
    var hunger = String(texts.hunger || '').trim();
    var effect = String(texts.effect || '').trim();
    els.lifeTexts.textContent = '';
    if (hunger) els.lifeTexts.appendChild(buildLifeText('饥饿状态', hunger));
    if (effect) els.lifeTexts.appendChild(buildLifeText('影响', effect));
    els.lifeTexts.hidden = !(hunger || effect);
    if (els.lifeChip) els.lifeChip.textContent = '只读 · 在线';
  }

  /* ---- gallery ---- */

  function isLocalImageUrl(raw) {
    if (!raw) return false;
    try {
      var url = new URL(raw, window.location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
    } catch (err) {
      return false;
    }
  }

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function formatGalleryTime(raw) {
    var text = String(raw || '').trim();
    if (!text) return '本机画作';
    var candidate = text;
    if (/^\d{10}$/.test(candidate)) candidate = candidate + '000';
    var date = new Date(/^\d{13}$/.test(candidate)
      ? Number(candidate)
      : (candidate.indexOf(' ') >= 0 ? candidate.replace(' ', 'T') : candidate));
    if (date && !isNaN(date.getTime()) && date.getFullYear() > 2000) {
      return pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + ' '
        + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    }
    return text.length > 36 ? text.slice(0, 36) + '…' : text;
  }

  function showGalleryFallback(frame, message) {
    if (!frame) return;
    frame.classList.add('is-failed');
    frame.classList.remove('is-loaded');
    var old = frame.querySelector('.gallery-fallback');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var box = document.createElement('div');
    box.className = 'gallery-fallback';
    box.innerHTML = iconSvg('gallery');
    var label = document.createElement('span');
    label.textContent = message;
    box.appendChild(label);
    frame.appendChild(box);
  }

  function buildGalleryItem(item) {
    var figure = document.createElement('figure');
    figure.className = 'gallery-item';
    var frame = document.createElement('div');
    frame.className = 'gallery-frame';
    var url = String((item && item.url) || '');
    if (isLocalImageUrl(url)) {
      var img = document.createElement('img');
      img.className = 'gallery-img';
      img.alt = '本机画作 · ' + String((item && item.kind) || 'art');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('load', function () { frame.classList.add('is-loaded'); });
      img.addEventListener('error', function () { showGalleryFallback(frame, '图片读取失败'); });
      img.src = url;
      frame.appendChild(img);
    } else {
      showGalleryFallback(frame, '图片地址不可用');
    }
    var caption = document.createElement('figcaption');
    caption.className = 'gallery-caption';
    var time = document.createElement('span');
    time.textContent = formatGalleryTime(item && item.time);
    var kind = document.createElement('span');
    kind.className = 'gallery-kind';
    kind.textContent = String((item && item.kind) || 'art').slice(0, 18);
    caption.appendChild(time);
    caption.appendChild(kind);
    frame.appendChild(caption);
    figure.appendChild(frame);
    return figure;
  }

  function renderGallery() {
    var entry = state.live.gallery;
    var data = entry.data;
    if (!els.galleryGrid) return;
    if (!data) {
      clearModuleState(els.galleryState);
      els.galleryGrid.hidden = false;
      if (entry.status === 'error') {
        els.galleryGrid.hidden = true;
        if (els.galleryMeta) els.galleryMeta.textContent = '未连接';
        setModuleState(els.galleryState, 'error', '画廊服务未连接',
          '无法读取本机画作。桌面壳不会伪造图片或占位作品。', '重新检测',
          function () { ensureLive('gallery', { force: true }); });
      } else {
        if (els.galleryMeta) els.galleryMeta.textContent = '读取中…';
        fillLoading(els.galleryGrid, '正在读取画廊…', entry, gallerySkeletonHtml);
      }
      return;
    }

    var items = Array.isArray(data.items) ? data.items : [];
    var total = Number(data.total);
    if (!isFinite(total) || total < items.length) total = items.length;
    if (!items.length) {
      clearModuleState(els.galleryState);
      els.galleryGrid.hidden = true;
      if (els.galleryMeta) els.galleryMeta.textContent = '0 幅';
      setModuleState(els.galleryState, 'empty', '画廊还是空的',
        '本机画廊服务已连接，但还没有返回画作。', '重新检测',
        function () { ensureLive('gallery', { force: true }); });
      return;
    }

    clearModuleState(els.galleryState);
    els.galleryGrid.hidden = false;
    els.galleryGrid.textContent = '';
    items.forEach(function (item) { els.galleryGrid.appendChild(buildGalleryItem(item)); });
    if (els.galleryMeta) {
      els.galleryMeta.textContent = '共 ' + total + ' 幅'
        + (items.length < total ? ' · 显示最近 ' + items.length : '');
    }
  }

  /* ---- video ---- */

  function renderVideo() {
    var entry = state.live.video;
    var data = entry.data;
    if (!els.videoBody) return;
    if (!data) {
      els.videoBody.hidden = true;
      if (entry.status === 'error') {
        setModuleState(els.videoState, 'error', '视频服务未连接',
          '无法读取本机视频服务状态。桌面壳不会伪造视频画面。', '重新检测',
          function () { ensureLive('video', { force: true }); });
        if (els.videoChip) setChip(els.videoChip, '未连接', 'warn');
      } else {
        setModuleState(els.videoState, 'loading', '正在读取视频状态',
          '只读探测本机视频端口，不会启动或重启服务。');
        if (els.videoChip) setChip(els.videoChip, '读取中', 'ghost');
      }
      return;
    }

    clearModuleState(els.videoState);
    els.videoBody.hidden = false;
    var on = !!data.on;
    if (els.videoStatusLine) {
      els.videoStatusLine.textContent = on ? '通话进行中' : '当前未在通话';
      els.videoStatusLine.classList.toggle('is-on', on);
    }
    if (els.videoActivity) {
      var activity = String(data.activity || '').trim();
      els.videoActivity.textContent = activity ? '活动：' + activity : '视频服务未报告当前活动';
    }
    if (els.videoOn) els.videoOn.textContent = on ? '进行中' : '未在通话';
    if (els.videoPlay) els.videoPlay.textContent = data.play ? '播放中' : '未播放';
    if (els.videoClients) {
      var clients = Number(data.video_clients);
      els.videoClients.textContent = isFinite(clients) ? Math.max(0, Math.round(clients)) + ' 个' : '—';
    }
    if (els.videoInput) {
      var input = String(data.input || '').trim();
      els.videoInput.textContent = input || '—';
    }
    if (els.videoChip) setChip(els.videoChip, '在线', 'ok');
  }

  /* ---- services ---- */

  function renderServices() {
    var entry = state.live.services;
    var data = entry.data;
    if (!els.serviceList) return;
    if (!data) {
      els.serviceList.hidden = false;
      clearModuleState(els.servicesState);
      if (entry.status === 'error') {
        els.serviceList.hidden = true;
        if (els.servicesSummary) els.servicesSummary.textContent = '未连接';
        setModuleState(els.servicesState, 'error', '服务探测失败',
          '无法读取本机服务状态。请确认 Lysmor 桌面端与本地服务正在运行。', '重新检测',
          function () { ensureLive('services', { force: true }); });
      } else {
        if (els.servicesSummary) els.servicesSummary.textContent = '读取中…';
        fillLoading(els.serviceList, '正在探测本机服务…', entry, serviceSkeletonHtml);
      }
      return;
    }

    var items = Array.isArray(data.items) ? data.items : [];
    var total = Number(data.total);
    if (!isFinite(total) || total < items.length) total = items.length;
    var up = Number(data.up);
    if (!isFinite(up)) {
      up = items.filter(function (item) { return item && item.ok; }).length;
    }
    if (!items.length) {
      els.serviceList.hidden = true;
      setModuleState(els.servicesState, 'empty', '没有可用的服务列表',
        '本机服务接口已连接，但没有返回任何服务项。', '重新检测',
        function () { ensureLive('services', { force: true }); });
      if (els.servicesSummary) els.servicesSummary.textContent = '0 / ' + total;
      return;
    }

    clearModuleState(els.servicesState);
    els.serviceList.hidden = false;
    els.serviceList.textContent = '';
    items.forEach(function (item) { els.serviceList.appendChild(buildServiceRow(item)); });
    if (els.servicesSummary) els.servicesSummary.textContent = '在线 ' + up + ' / ' + total;
  }

  /* ---- chat ---- */

  function renderChat() {
    renderChatMessages();
    var entry = state.live.services;
    var data = entry.data;
    if (!els.chatBackendList) return;
    clearModuleState(els.chatBackendState);
    clearModuleState(els.chatServiceState);

    if (!data) {
      els.chatBackendList.hidden = true;
      els.chatServiceList.hidden = true;
      if (entry.status === 'error') {
        setChip(els.chatBackendChip, '未连接', 'warn');
        setModuleState(els.chatBackendState, 'error', '本机服务状态读取失败',
          '无法确认 standalone webchat 是否在线；不会显示伪造的聊天后端状态。', '重新检测',
          function () { ensureLive('services', { force: true }); });
      } else {
        setChip(els.chatBackendChip, '读取中', 'ghost');
        setModuleState(els.chatBackendState, 'loading', '正在探测 standalone webchat',
          '只读检查本机 standalone webchat 端口，不启动、不修改。');
      }
      return;
    }

    els.chatBackendList.hidden = false;
    els.chatServiceList.hidden = false;
    els.chatBackendList.textContent = '';
    els.chatServiceList.textContent = '';
    var webchat = findServiceItem('webchat');
    if (webchat) {
      els.chatBackendList.appendChild(buildStatusRow(
        webchat.name || '网页聊天', serviceDetailText(webchat) || String(webchat.url || ''),
        webchat.ok ? '在线' : '未连接', !!webchat.ok));
    } else {
      els.chatBackendList.appendChild(buildStatusRow('网页聊天', '未出现在本机服务清单中', '未连接', false));
    }
    var chatReady = !!(webchat && webchat.ok);  // 只依赖 standalone webchat
    setChip(els.chatBackendChip, chatReady ? '在线' : '未连接', chatReady ? 'ok' : 'warn');
    var items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) {
      els.chatServiceList.appendChild(buildStatusRow('本机服务', '接口未返回服务项', '未连接', false));
    } else {
      items.forEach(function (item) {
        els.chatServiceList.appendChild(buildStatusRow(
          item.name || item.id || '服务', String(item.url || ''),
          item.ok ? '在线' : '未连接', !!item.ok));
      });
    }
  }

  /* ---- chat messages ---- */

  function chatScrollToEnd() {
    if (!els.chatLog) return;
    els.chatLog.scrollTop = els.chatLog.scrollHeight;
  }

  function renderChatMessages() {
    if (!els.chatLog) return;
    if (state.chat.messages.length === 0) {
      if (els.chatEmpty) els.chatEmpty.hidden = false;
    } else if (els.chatEmpty) {
      els.chatEmpty.hidden = true;
    }
  }

  function appendChatMessage(role, text, extraClass) {
    if (!els.chatLog) return null;
    if (els.chatEmpty) els.chatEmpty.hidden = true;
    var wrap = document.createElement('div');
    wrap.className = 'chat-msg chat-msg--' + role + (extraClass ? ' ' + extraClass : '');
    var meta = document.createElement('span');
    meta.className = 'chat-msg-meta';
    meta.textContent = role === 'user' ? '你' : (role === 'error' ? '错误' : '她');
    var body = document.createElement('div');
    body.className = 'chat-msg-body';
    body.textContent = text || '';
    wrap.appendChild(meta);
    wrap.appendChild(body);
    els.chatLog.appendChild(wrap);
    if (role !== 'error') state.chat.messages.push({ role: role, text: text || '' });
    chatScrollToEnd();
    return { wrap: wrap, body: body };
  }

  function finishAssistant(message, errorText) {
    if (!message) return;
    message.wrap.classList.remove('chat-cursor');
    if (errorText) {
      message.wrap.classList.add('chat-msg--error');
      message.body.textContent = errorText;
    }
    if (!message.body.textContent) {
      message.body.textContent = '（没有收到回复）';
    }
    chatScrollToEnd();
  }

  async function pollChatPush() {
    try {
      var r = await fetch('http://127.0.0.1:8788/api/push?since=' + state.chat.pushSeq, { cache: 'no-store' });
      if (!r.ok) return;
      var d = await r.json();
      var items = Array.isArray(d.items) ? d.items : [];
      items.forEach(function (it) {
        if (it && it.text) appendChatMessage('assistant', String(it.text));
      });
      if (typeof d.last === 'number') state.chat.pushSeq = d.last;
    } catch (err) { /* offline is fine */ }
  }

  async function sendChat() {
    if (!els.chatInput || state.chat.sending) return;
    var text = String(els.chatInput.value || '').trim();
    var imageB64 = state.chat.pendingImage || '';
    if (!text && !imageB64) return;
    state.chat.sending = true;
    els.btnChatSend.classList.add('is-loading');
    els.btnChatSend.disabled = true;
    els.chatInput.disabled = true;
    appendChatMessage('user', text || '（发了一张图）');
    els.chatInput.value = '';
    state.chat.pendingImage = '';
    if (els.btnChatImage) els.btnChatImage.textContent = '图片';
    var assistant = appendChatMessage('assistant', '', 'chat-cursor');
    state.chat.assistantEl = assistant;

    var response = null;
    try {
      response = await fetch('/api/chat/send', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
          'X-Requested-With': 'LysmorDesktop',
          'X-Lysmor-Token': state.token
        },
        body: JSON.stringify({ text: text, image_b64: imageB64 })
      });
      if (!response.ok) {
        var details = {};
        try { details = await response.json(); } catch (err) { details = {}; }
        finishAssistant(assistant, friendlyError(details, '消息发送失败（HTTP ' + response.status + '）。'));
        return;
      }
      if (!response.body || !response.body.getReader) {
        finishAssistant(assistant, '当前桌面环境不支持流式回复。');
        return;
      }
      var reader = response.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buffer = '';
      var finished = false;
      function handleLine(raw) {
        var line = String(raw || '').trim();
        if (!line) return;
        if (line.indexOf('data:') === 0) line = line.slice(5).trim();
        var ev = null;
        try { ev = JSON.parse(line); } catch (err) { return; }
        if (!ev || typeof ev !== 'object') return;
        if (typeof ev.t === 'string') {
          assistant.body.textContent += ev.t;
          chatScrollToEnd();
        }
        if (typeof ev.img === 'string' && ev.img) {
          var imgEl = document.createElement('img');
          imgEl.alt = '表情包';
          imgEl.src = WEBCHAT_BASE + '/img/' + encodeURIComponent(ev.img);
          imgEl.style.maxWidth = '180px';
          imgEl.style.borderRadius = '10px';
          imgEl.style.display = 'block';
          imgEl.style.marginTop = '6px';
          assistant.body.appendChild(imgEl);
          chatScrollToEnd();
        }
        if (typeof ev.art === 'string' && ev.art) {
          var artEl = document.createElement('img');
          artEl.alt = '她画的画';
          artEl.src = WEBCHAT_BASE + ev.art;
          artEl.style.maxWidth = '260px';
          artEl.style.borderRadius = '10px';
          artEl.style.display = 'block';
          artEl.style.marginTop = '6px';
          assistant.body.appendChild(artEl);
          chatScrollToEnd();
        }
        if (typeof ev.voice === 'string' && ev.voice) {
          var audioEl = document.createElement('audio');
          audioEl.controls = true;
          audioEl.autoplay = true;
          audioEl.style.display = 'block';
          audioEl.style.marginTop = '6px';
          audioEl.src = 'data:audio/mpeg;base64,' + ev.voice;
          assistant.body.appendChild(audioEl);
          chatScrollToEnd();
        }
        if (ev.done) {
          finished = true;
          if (typeof ev.text === 'string' && ev.text && !assistant.body.textContent) {
            assistant.body.textContent = ev.text;
          }
          finishAssistant(assistant);
        }
        if (typeof ev.error === 'string' && ev.error) {
          finished = true;
          finishAssistant(assistant, ev.error);
        }
      }
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        var lines = buffer.split('\n');
        buffer = lines.pop();
        for (var i = 0; i < lines.length; i++) handleLine(lines[i]);
        if (finished) break;
      }
      if (buffer.trim()) handleLine(buffer);
      if (!finished) finishAssistant(assistant);
    } catch (err) {
      finishAssistant(assistant, '无法连接本机聊天服务，请确认 standalone webchat（8788）正在运行。');
    } finally {
      state.chat.sending = false;
      state.chat.assistantEl = null;
      if (els.btnChatSend) {
        els.btnChatSend.classList.remove('is-loading');
        els.btnChatSend.disabled = false;
      }
      if (els.chatInput) {
        els.chatInput.disabled = false;
        els.chatInput.focus();
      }
    }
  }


  /* ---- house ---- */

  function renderHouse() {
    var entry = state.live.status;
    var data = entry.data;
    if (!els.houseServiceList) return;
    if (!data) {
      els.houseMemory.textContent = '—';
      els.houseArt.textContent = '—';
      els.houseNow.textContent = '—';
      els.houseServiceList.hidden = true;
      if (entry.status === 'error') {
        setModuleState(els.houseState, 'error', 'Hub 状态未连接',
          '无法读取本机世界状态。大平层仍处于下一阶段接入，不会伪造场景。', '重新检测',
          function () { ensureLive('status', { force: true }); });
      } else {
        setModuleState(els.houseState, 'loading', '正在读取本机世界',
          '只读统计本机数据数量，不读取记忆或日记内容。');
      }
      return;
    }

    clearModuleState(els.houseState);
    els.houseMemory.textContent = formatCount(data.memory_documents);
    els.houseArt.textContent = formatCount(data.art);
    els.houseNow.textContent = formatHouseNow(data.now);
    els.houseServiceList.hidden = false;
    els.houseServiceList.textContent = '';
    var services = Array.isArray(data.services) ? data.services : [];
    if (!services.length) {
      els.houseServiceList.appendChild(buildStatusRow('Hub', '未返回服务列表', '未连接', false));
      return;
    }
    services.forEach(function (item) {
      els.houseServiceList.appendChild(buildStatusRow(
        item.name || '服务', item.port ? '端口 ' + item.port : '',
        item.ok ? '在线' : '未连接', !!item.ok));
    });
  }

  /* ---- workspace status line + sidebar availability ---- */

  function syncWorkspaceStatus() {
    if (!els.wsStatus) return;
    var dot = els.wsStatus.querySelector('.status-dot');
    if (dot) dot.classList.remove('is-ok', 'is-bad', 'is-loading');
    var text = '正在读取本机状态…';
    var tone = 'is-loading';
    var id = state.module;

    if (id === 'life') {
      var life = state.live.life;
      if (life.data) {
        text = '只读 · ' + (Array.isArray(life.data.values) ? life.data.values.length : 0) + ' 项体征在线';
        tone = 'is-ok';
      } else if (life.status === 'error') {
        text = '生命服务未连接';
        tone = 'is-bad';
      } else {
        text = '正在读取生命服务…';
      }
    } else if (id === 'gallery') {
      var gallery = state.live.gallery;
      if (gallery.data) {
        text = '共 ' + (Number(gallery.data.total) || (gallery.data.items || []).length) + ' 幅画作';
        tone = 'is-ok';
      } else if (gallery.status === 'error') {
        text = '画廊服务未连接';
        tone = 'is-bad';
      } else {
        text = '正在读取画廊…';
      }
    } else if (id === 'video') {
      var video = state.live.video;
      if (video.data) {
        text = video.data.on ? '通话进行中' : '视频服务在线 · 待机';
        tone = 'is-ok';
      } else if (video.status === 'error') {
        text = '视频服务未连接';
        tone = 'is-bad';
      } else {
        text = '正在读取视频服务…';
      }
    } else if (id === 'services') {
      var services = state.live.services;
      if (services.data) {
        var up = Number(services.data.up);
        var total = Number(services.data.total);
        if (!isFinite(up)) up = (services.data.items || []).filter(function (item) { return item && item.ok; }).length;
        if (!isFinite(total)) total = (services.data.items || []).length;
        text = '本机服务 ' + up + ' / ' + total + ' 在线';
        tone = up > 0 ? 'is-ok' : 'is-bad';
      } else if (services.status === 'error') {
        text = '本机服务探测失败';
        tone = 'is-bad';
      } else {
        text = '正在探测本机服务…';
      }
    } else if (id === 'chat') {
      var chatServices = state.live.services;
      var webchatSvc = findServiceItem('webchat');
      if (chatServices.data) {
        text = webchatSvc && webchatSvc.ok ? 'standalone webchat 在线' : 'standalone webchat 未连接';
        tone = webchatSvc && webchatSvc.ok ? 'is-ok' : 'is-bad';
      } else if (chatServices.status === 'error') {
        text = '本机服务状态读取失败';
        tone = 'is-bad';
      } else {
        text = '正在探测 standalone webchat…';
      }
    } else if (id === 'house') {
      var status = state.live.status;
      if (status.data) {
        text = 'Hub 只读状态在线';
        tone = 'is-ok';
      } else if (status.status === 'error') {
        text = 'Hub 状态未连接';
        tone = 'is-bad';
      } else {
        text = '正在读取 Hub 状态…';
      }
    }

    if (els.wsStatusText) els.wsStatusText.textContent = text;
    if (dot) dot.classList.add(tone);
  }

  function moduleAvailable(id) {
    if (id === 'chat') {
      var webchatSvc = findServiceItem('webchat');
      if (webchatSvc) return !!webchatSvc.ok;
      var servicesEntry = state.live.services;
      return servicesEntry && servicesEntry.status === 'error' ? false : null;
    }
    if (id === 'services') {
      var entry = state.live.services;
      if (entry.data) return Number(entry.data.up) > 0;
      return entry.status === 'error' ? false : null;
    }
    var keys = MODULE_DATA[id] || [];
    var target = keys.length ? state.live[keys[0]] : null;
    if (!target) return null;
    if (target.data) return true;
    return target.status === 'error' ? false : null;
  }

  function syncNavAvailability() {
    if (!els.sideNav) return;
    var buttons = els.sideNav.querySelectorAll('.nav-item[data-module]');
    Array.prototype.forEach.call(buttons, function (button) {
      var available = moduleAvailable(button.getAttribute('data-module'));
      button.classList.toggle('is-muted', available === false);
      if (available === false) button.title = '本机服务未连接';
      else button.removeAttribute('title');
    });
  }

  /* ------------------------------------------------------------------ *
   * External links
   * ------------------------------------------------------------------ */

  function officialUrl(name) {
    return state.links[name] || DEFAULT_LINKS[name] || '';
  }

  async function openOfficial(name) {
    var url = officialUrl(name);
    if (!url) {
      toast('官方链接暂不可用。', 'warn');
      return;
    }
    var res = await api('/api/open', { method: 'POST', body: { name: name }, timeout: 8000 });
    if (res.ok) {
      toast('已在系统浏览器打开官方页面。', 'ok');
      return;
    }
    var copied = await copyText(url);
    toast(copied ? '无法自动打开浏览器，链接已复制：' + url : '无法自动打开浏览器，请手动访问：' + url,
      'warn', 6500);
  }

  async function openExternal(url) {
    var copied = await copyText(url);
    toast(copied ? '链接已复制：' + url : '请手动访问：' + url, 'info', 6000);
  }

  async function copyOfficial(name) {
    var url = officialUrl(name);
    if (!url) return;
    var copied = await copyText(url);
    toast(copied ? '链接已复制：' + url : '复制失败，请手动选择链接。', copied ? 'ok' : 'warn', 5000);
  }

  /* ------------------------------------------------------------------ *
   * Modal
   * ------------------------------------------------------------------ */

  function openModal(options) {
    previousFocus = document.activeElement;
    modalState = options;
    els.modalKicker.textContent = options.kicker || 'CONFIRM';
    els.modalTitle.textContent = options.title || '确认';
    els.modalBody.textContent = options.body || '';
    els.modalConfirm.querySelector('.btn-label').textContent = options.confirmLabel || '确认';
    els.modalConfirm.classList.toggle('btn-danger-solid', options.danger !== false);
    els.modalConfirm.classList.toggle('btn-primary', options.danger === false);
    els.modalConfirm.disabled = false;
    els.modalCancel.disabled = false;
    els.modal.hidden = false;
    window.setTimeout(function () { els.modalCancel.focus(); }, 30);
  }

  function closeModal() {
    if (els.modal.hidden) return;
    els.modal.hidden = true;
    modalState = null;
    if (previousFocus && typeof previousFocus.focus === 'function') {
      try { previousFocus.focus(); } catch (err) { /* ignore */ }
    }
    previousFocus = null;
  }

  async function confirmModal() {
    if (!modalState) return;
    var handler = modalState.onConfirm;
    if (typeof handler === 'function') await handler(els.modalConfirm);
  }

  function trapModalFocus(event) {
    if (els.modal.hidden || event.key !== 'Tab') return;
    var focusable = els.modal.querySelectorAll('button:not([disabled])');
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------------ *
   * Event wiring
   * ------------------------------------------------------------------ */

  function bindToggle(button, input, labels) {
    if (!button || !input) return;
    button.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.setAttribute('aria-pressed', show ? 'true' : 'false');
      button.setAttribute('aria-label', show ? labels[1] : labels[0]);
      var use = button.querySelector('use');
      if (use) use.setAttribute('href', show ? '#i-eye-off' : '#i-eye');
      input.focus();
    });
  }

  function bindModuleRefresh(buttonId, key) {
    var button = $(buttonId);
    if (!button) return;
    button.addEventListener('click', function () {
      ensureLive(key, { force: true });
    });
  }

  function wireEvents() {
    els.authForm.addEventListener('submit', function (event) {
      event.preventDefault();
      submitAuth('login');
    });
    els.btnRegister.addEventListener('click', function () { submitAuth('register'); });
    bindToggle(els.togglePw, els.password, ['显示密码', '隐藏密码']);
    bindToggle(els.toggleDsKey, els.dsKey, ['显示 Key', '隐藏 Key']);

    els.btnAgree.addEventListener('click', agreeConsent);
    els.btnRefuse.addEventListener('click', askRefuse);
    var fishExisting = $('fishExisting');
    var fishFresh = $('fishFresh');
    if (fishExisting) fishExisting.addEventListener('click', fishExistingPanel);
    if (fishFresh) fishFresh.addEventListener('click', fishFreshPanel);
    var fishSkip = $('fishSkip');
    if (fishSkip) fishSkip.addEventListener('click', fishSkipOnboarding);

    els.btnRecheck.addEventListener('click', runRecheck);
    els.btnChecksNext.addEventListener('click', function () {
      if (!state.checks.allRequiredOk) return;
      openComponentsScreen();
    });

    els.btnDsBack.addEventListener('click', function () {
      if (state.dsFrom === 'settings') {
        state.dsFrom = 'checks';
        openSettingsScreen();
        return;
      }
      showScreen('checks');
      renderChecks();
    });
    els.btnDsSave.addEventListener('click', saveDeepSeek);
    els.btnGetKey.addEventListener('click', function () { openOfficial('deepseek_keys'); });

    els.btnWattOpen.addEventListener('click', function () { openOfficial('watt'); });
    els.btnWattCopy.addEventListener('click', function () { copyOfficial('watt'); });

    els.btnComponentsBack.addEventListener('click', function () {
      if (state.compFrom === 'settings') {
        state.compFrom = 'checks';
        openSettingsScreen();
        return;
      }
      showScreen('checks');
      renderChecks();
    });
    els.btnComponentsDone.addEventListener('click', finishComponents);
    els.btnComponentsSkip.addEventListener('click', finishComponents);

    els.btnEnter.addEventListener('click', enterApp);

    els.sideNav.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('.nav-item') : null;
      if (button) setModule(button.getAttribute('data-module'));
    });

    if (els.btnTopSettings) els.btnTopSettings.addEventListener('click', openSettingsScreen);
    if (els.btnHubDesktop) els.btnHubDesktop.addEventListener('click', openSettingsScreen);
    bindModuleRefresh('btnLifeRefresh', 'life');
    bindModuleRefresh('btnGalleryRefresh', 'gallery');
    bindModuleRefresh('btnVideoRefresh', 'video');
    bindModuleRefresh('btnServicesRefresh', 'services');
    bindModuleRefresh('btnChatRefresh', 'services');
    if (els.chatForm) {
      els.chatForm.addEventListener('submit', function (event) {
        event.preventDefault();
        sendChat();
      });
    }
    if (els.btnChatImage && els.chatImageInput) {
      els.btnChatImage.addEventListener('click', function () { els.chatImageInput.click(); });
      els.chatImageInput.addEventListener('change', function () {
        var f = els.chatImageInput.files && els.chatImageInput.files[0];
        if (!f) return;
        var reader = new FileReader();
        reader.onload = function () {
          state.chat.pendingImage = String(reader.result || '');
          els.btnChatImage.textContent = '已选图';
        };
        reader.readAsDataURL(f);
      });
    }
    if (els.chatInput) {
      els.chatInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          sendChat();
        }
      });
      els.chatInput.addEventListener('input', function () {
        els.chatInput.style.height = 'auto';
        els.chatInput.style.height = Math.min(els.chatInput.scrollHeight, 120) + 'px';
      });
    }
    bindModuleRefresh('btnHouseRefresh', 'status');
    if (els.btnSideSettings) els.btnSideSettings.addEventListener('click', openSettingsScreen);
    if (els.autoLoginToggle) els.autoLoginToggle.addEventListener('change', toggleAutoLogin);
    if (els.pwForm) els.pwForm.addEventListener('submit', function (event) {
      event.preventDefault();
      submitChangePassword();
    });
    if (els.btnSettingsDeepseek) els.btnSettingsDeepseek.addEventListener('click', function () {
      openDeepSeekScreen('settings');
    });
    if (els.btnSettingsWatt) els.btnSettingsWatt.addEventListener('click', function () {
      openComponentsScreen('settings');
    });
    if (els.btnSettingsBack) els.btnSettingsBack.addEventListener('click', leaveSettings);
    if (els.btnExportEnc) els.btnExportEnc.addEventListener('click', exportEncryptedSync);
    if (els.btnSettingsLogout) els.btnSettingsLogout.addEventListener('click', askLogout);

    document.addEventListener('click', function (event) {
      var trigger = event.target.closest ? event.target.closest('[data-link]') : null;
      if (trigger) openOfficial(trigger.getAttribute('data-link'));
    });

    els.btnRetry.addEventListener('click', function () {
      var handler = fatalHandler;
      fatalHandler = null;
      if (handler) handler();
      else boot();
    });

    els.modalCancel.addEventListener('click', closeModal);
    els.modalConfirm.addEventListener('click', confirmModal);
    els.modal.addEventListener('click', function (event) {
      if (event.target === els.modal) closeModal();
    });

    document.addEventListener('keydown', function (event) {
      var mod = event.ctrlKey || event.metaKey;
      if (mod && event.key === ',') {
        event.preventDefault();
        openSettingsScreen();
        return;
      }
      if (event.key === 'F5') {
        event.preventDefault();
        location.reload();
        return;
      }
      if (event.key === 'Escape') {
        if (!els.modal.hidden) {
          event.preventDefault();
          closeModal();
        }
        if (!els.fatal.hidden && fatalHandler) {
          /* 致命错误不因 Esc 消失 */
        }
        return;
      }
      trapModalFocus(event);
    });

    window.addEventListener('offline', function () {
      toast('系统网络已断开。DeepSeek 测试可能需要网络连接。', 'warn', 5000);
    });
  }

  /* ------------------------------------------------------------------ *
   * Start
   * ------------------------------------------------------------------ */

  function finishIntro() {
    var intro = $('intro');
    if (!intro || intro.classList.contains('is-out')) return;
    var video = $('introVideo');
    try { if (video) video.pause(); } catch (e) {}
    intro.classList.add('is-out');
    setTimeout(function () {
      if (intro && intro.parentNode) intro.parentNode.removeChild(intro);
    }, 700);
  }

  function playIntro() {
    var intro = $('intro');
    var video = $('introVideo');
    if (!intro || !video) return;
    var done = false;
    var finish = function () {
      if (done) return;
      done = true;
      finishIntro();
    };
    video.addEventListener('ended', finish, { once: true });
    video.addEventListener('error', function () { setTimeout(finish, 350); }, { once: true });
    var skip = $('introSkip');
    if (skip) skip.addEventListener('click', finish);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') finish();
    }, { once: true });
    /* 视频异常/自动播放被拦截时不能让开机画面卡住 */
    setTimeout(finish, 6500);
    try {
      var p = video.play();
      if (p && p.catch) p.catch(function () { setTimeout(finish, 900); });
    } catch (e) {
      setTimeout(finish, 900);
    }
  }

  async function exportEncryptedSync() {
    var btn = $('btnExportEnc');
    var status = $('syncExportStatus');
    var pass = window.prompt('设置同步密码（至少 6 位，不会保存）');
    if (!pass) return;
    if (pass.length < 6) { showAlert($('settingsAlert'), '同步密码至少 6 位。'); return; }
    setLoading(btn, true);
    var res = await api('/api/onboarding/export-encrypted', { method:'POST', body:{password:pass}, timeout:60000 });
    setLoading(btn, false);
    if (!res.ok) { showAlert($('settingsAlert'), friendlyError(res.data, '导出失败，请确认已初始化鱼鱼数据。')); return; }
    var path = (res.data.encrypted && res.data.encrypted.encrypted) || '';
    if (status) status.textContent = '已导出：' + path;
    toast('加密同步包已导出。', 'ok', 6000);
  }

  function init() {
    try { pollChatPush(); setInterval(pollChatPush, 4000); } catch (err) {}

    playIntro();
    initEls();
    state.token = readToken();
    state.links = Object.assign({}, DEFAULT_LINKS);
    wireEvents();
    updateLinkLabels();
    boot();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
