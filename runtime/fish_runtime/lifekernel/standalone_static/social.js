/* 小满的人物志 — 原生 JS，无框架、无外部依赖、无动态 HTML 注入 */
(function () {
  'use strict';

  var state = {
    meta: null,
    peopleData: null,
    selectedId: null,
    detail: null,
    voice: null,
    voiceOverall: null,
    voiceError: null,
    matchResult: null,
    calibSamples: [],
    query: '',
    lastAction: null
  };

  // 校准请求容量（与 standalone 服务端对齐）：
  // /api/social/voiceprints/calibrate 的整个 JSON body 上限为 16MB（16 * 1024 * 1024 字节）。
  // 样本以 base64 data URL 发送，体积约为原始 WAV 的 4/3；再加上 person_id / provenance 等
  // JSON 字段开销，前端同时约束原始 WAV 总量 <= 11MB，且按真实负载估算的请求体 <= 15.5MB
  //（比服务端 16MB 预留约 0.5MB 余量），避免合法多身份大样本提交后无提示地收到 413。
  var CALIB_MAX_FILE_BYTES = 2 * 1024 * 1024;
  var CALIB_MAX_SAMPLES = 24;
  var CALIB_MAX_TOTAL_RAW_BYTES = 11 * 1024 * 1024;
  var CALIB_SERVER_BODY_LIMIT_BYTES = 16 * 1024 * 1024;
  var CALIB_MAX_ESTIMATED_BODY_BYTES = 15.5 * 1024 * 1024;
  var CALIB_OVER_LIMIT_MESSAGE = '校准样本总大小过大（服务端单次最多约 16MB），请移除部分样本或压缩为更短 WAV';

  var FIELD_LABELS = {
    formal_name: '正式姓名',
    kinship: '亲属关系',
    owner_relation: '与主人的关系',
    is_owner: '是否主人',
    boundary: '边界',
    formal_address: '正式称呼',
    intro_formal: '介绍用语',
    impression: '印象',
    recent: '近况',
    closeness: '亲近程度',
    shared_experience: '共同经历',
    nickname_heard: '听到的称呼',
    clue: '线索',
    relationship_metrics: '关系数值',
    dormant_hint: '沉睡线索'
  };
  var LAYER_LABELS = { confirmed: '确定', learned: '认识', proposed: '提案' };
  var CLAIM_STATUS_LABELS = {
    active: '生效中',
    superseded: '已被替代',
    retracted: '已撤回',
    rejected: '已拒绝',
    stale: '已过时',
    proposed: '待审议'
  };
  var KIND_LABELS = {
    'person.created': '建档',
    'person.updated': '更新资料',
    'claim.recorded': '记录资料',
    'claim.retracted': '撤回资料',
    'claim.staled': '标记过时',
    'relation.asserted': '记录关系',
    'address.set': '设定称呼',
    'merge.proposed': '提出合并',
    'person.merged': '合并人物',
    'person.split': '拆分人物',
    'person.archived': '归档人物',
    'person.restored': '恢复人物',
    'person.deleted': '隐私删除',
    'proposal.decided': '裁决提案'
  };
  var REL_ZH = {
    family: '家人', friend: '朋友', colleague: '同事', neighbor: '邻居',
    classmate: '同学', acquaintance: '认识的人', partner: '伴侣', other: '其他'
  };
  var TEMPLATE_STATUS_LABELS = {
    confirmed: '已确认', acquaintance: '初识', pending: '待确认',
    quarantined: '隔离', unbound: '未绑定', superseded: '旧版本',
    rolled_back: '已回滚', deleted: '已删除'
  };

  function $(id) { return document.getElementById(id); }

  function isNode(v) {
    return !!v && typeof v === 'object' && typeof v.nodeType === 'number';
  }

  function appendChild(node, child) {
    if (child === null || child === undefined || child === false || child === '') return;
    if (Array.isArray(child)) {
      for (var i = 0; i < child.length; i++) appendChild(node, child[i]);
      return;
    }
    if (isNode(child)) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    var start = 1;
    if (attrs && typeof attrs === 'object' && !Array.isArray(attrs) && !isNode(attrs)) {
      var keys = Object.keys(attrs);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        var val = attrs[key];
        if (val === null || val === undefined || val === false) continue;
        if (key === 'class') node.className = val;
        else if (key === 'text') node.textContent = String(val);
        else if (key === 'value') node.value = val;
        else if (key === 'checked' || key === 'disabled' || key === 'hidden' || key === 'selected' || key === 'readOnly' || key === 'multiple') node[key] = !!val;
        else if (key === 'dataset') {
          var dkeys = Object.keys(val);
          for (var d = 0; d < dkeys.length; d++) node.dataset[dkeys[d]] = String(val[dkeys[d]]);
        } else if (key.indexOf('on') === 0 && typeof val === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else if (key === 'colspan') {
          node.colSpan = val;
        } else {
          node.setAttribute(key, String(val));
        }
      }
      start = 2;
    }
    for (var i = start; i < arguments.length; i++) appendChild(node, arguments[i]);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function badge(text, cls, title) {
    return el('span', { class: 'badge ' + (cls || ''), title: title || null }, text);
  }

  // ------------------------------------------------------------ formatting
  function fmtTime(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return String(value);
    try {
      return d.toLocaleString('zh-CN', { hour12: false });
    } catch (e) {
      return String(value);
    }
  }

  function fmtValue(value) {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); }
  }

  function fmtInline(value) {
    if (value === null || value === undefined) return '（空）';
    if (typeof value === 'string') return value.length > 160 ? value.slice(0, 160) + '…' : value;
    var s;
    try { s = JSON.stringify(value); } catch (e) { s = String(value); }
    return s.length > 160 ? s.slice(0, 160) + '…' : s;
  }

  function fmtConfidence(value) {
    if (typeof value !== 'number' || isNaN(value)) return '—';
    return value.toFixed(2);
  }

  function parseMaybeJson(text) {
    var t = String(text).trim();
    if (!t) return '';
    var looksStructured = /^[\{\[]/.test(t);
    var looksScalar = /^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/.test(t) || t === 'true' || t === 'false' || t === 'null';
    if (looksStructured || looksScalar) {
      try { return JSON.parse(t); } catch (e) { return t; }
    }
    return t;
  }

  function splitList(text) {
    return String(text || '').split(/[,，\n、;；]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s !== ''; });
  }

  function fieldLabel(field) {
    if (FIELD_LABELS[field]) return FIELD_LABELS[field] + '（' + field + '）';
    return String(field || '—');
  }

  function layerLabel(layer) {
    return LAYER_LABELS[layer] ? LAYER_LABELS[layer] + '（' + layer + '）' : String(layer || '—');
  }

  function certaintyText(c) {
    if (c === 'confirmed') return '确定性：确定（confirmed）';
    if (c === 'learned') return '确定性：小满的认识（learned，需谨慎）';
    return '确定性：未定（none）';
  }

  function consentStatusLabel(s) {
    if (s === 'granted') return '已同意';
    if (s === 'revoked') return '已撤销';
    if (s === 'denied') return '已拒绝';
    if (s === 'none') return '暂无同意记录';
    return s || '未知';
  }

  function templateStatusLabel(t) {
    var lifecycle = t.lifecycle;
    if (lifecycle === 'quarantined' || t.quarantined) return '隔离';
    if (lifecycle === 'unbound') return '未绑定';
    if (lifecycle === 'superseded') return '旧版本';
    if (lifecycle === 'rolled_back') return '已回滚';
    if (lifecycle === 'deleted') return '已删除';
    return TEMPLATE_STATUS_LABELS[t.bind_status || t.status] || t.bind_status || t.status || '未知';
  }

  function templateStatusClass(t) {
    var label = templateStatusLabel(t);
    if (label === '已确认') return 'badge-ok';
    if (label === '初识' || label === '待确认') return 'badge-provisional';
    if (label === '隔离') return 'badge-danger';
    if (label === '未绑定' || label === '旧版本' || label === '已回滚') return 'badge-archived';
    return '';
  }

  function personStatusLabel(p) {
    if (!p) return '未知';
    if (p.status === 'active') return p.provisional ? '初识' : '确定';
    if (p.status === 'archived') return '归档';
    if (p.status === 'merged') return '已合并';
    if (p.status === 'deleted') return '已删除';
    if (p.status === 'dormant' || p.status === 'sleeping') return '沉睡';
    return p.status || '未知';
  }

  function personStatusClass(p) {
    if (!p) return '';
    if (p.status === 'active') return p.provisional ? 'badge-provisional' : 'badge-active';
    if (p.status === 'archived') return 'badge-archived';
    if (p.status === 'merged') return 'badge-merged';
    if (p.status === 'deleted') return 'badge-deleted';
    if (p.status === 'dormant' || p.status === 'sleeping') return 'badge-dormant';
    return '';
  }

  function nameOfId(id) {
    if (id === 'self') {
      var self = (state.meta && state.meta.self) || (state.peopleData && state.peopleData.self) || {};
      return self.name || '小满';
    }
    var persons = (state.peopleData && state.peopleData.persons) || [];
    for (var i = 0; i < persons.length; i++) {
      if (persons[i].id === id) {
        if (persons[i].status === 'deleted') return '（已删除的墓碑）';
        return persons[i].display_name || id;
      }
    }
    return id || '—';
  }

  // ------------------------------------------------------------- api / ui
  async function api(path, options) {
    var opts = options || {};
    var method = String(opts.method || 'GET').toUpperCase();
    var init = { method: method, headers: { 'Accept': 'application/json' } };
    if (method !== 'GET') {
      // Owner write endpoints require this custom same-origin header (CSRF guard).
      init.headers['X-Lysmor-Owner'] = '1';
    }
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    var res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new Error('无法连接本地服务，请确认小满正在运行后再试。');
    }
    var text = await res.text();
    var data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (e) { data = null; }
    }
    if (!res.ok) {
      var msg = data && (data.error || data.message) ? (data.error || data.message) : ('请求失败（HTTP ' + res.status + '）');
      var err = new Error(msg);
      err.status = res.status;
      err.payload = data;
      throw err;
    }
    if (data && data.ok === false && data.code) {
      var err2 = new Error(data.error || data.message || '请求失败');
      err2.status = res.status;
      err2.code = data.code;
      err2.payload = data;
      throw err2;
    }
    return data || {};
  }

  function showError(message, retry) {
    $('errorText').textContent = message || '发生错误';
    $('errorBar').hidden = false;
    state.lastAction = typeof retry === 'function' ? retry : null;
  }

  function hideError() {
    $('errorBar').hidden = true;
    state.lastAction = null;
  }

  function showBanner(text, kind) {
    var b = $('banner');
    b.textContent = text || '';
    b.className = 'banner' + (kind ? ' ' + kind : '');
    b.hidden = !text;
  }

  function hideBanner() {
    $('banner').hidden = true;
    $('banner').textContent = '';
  }

  async function doAction(button, fn) {
    hideError();
    if (button) button.disabled = true;
    try {
      await fn();
      return true;
    } catch (err) {
      showError(err && err.message ? err.message : '操作失败', function () { return doAction(button, fn); });
      return false;
    } finally {
      if (button) button.disabled = false;
      updateVoiceActionButtons();
    }
  }

  // ------------------------------------------------------------- rendering
  function renderTopMeta() {
    var meta = state.meta || {};
    var people = state.peopleData || {};
    var owner = people.owner || meta.owner_person || null;
    var ownerText = '主人：未设定';
    if (owner && owner.display_name) ownerText = '主人：' + owner.display_name;
    else if (meta.owner_id) ownerText = '主人：' + meta.owner_id;
    var rev = '修订 #' + ((meta.revision === undefined || meta.revision === null) ? 0 : meta.revision);
    $('topMeta').textContent = (meta.initialized === false ? '尚未建立账本' : rev) + ' · ' + ownerText;
    var self = meta.self || people.self || {};
    $('selfName').textContent = self.name || '小满';
  }

  function showEmpty(title, text) {
    var box = $('emptyDetail');
    clear(box);
    box.appendChild(el('div', { class: 'empty-title' }, title));
    box.appendChild(el('p', {}, text));
    box.hidden = false;
    $('personDetail').hidden = true;
    $('tombstoneDetail').hidden = true;
  }

  function renderUninitialized(meta, people) {
    var self = (meta && meta.self) || (people && people.self) || {};
    $('selfName').textContent = self.name || '小满';
    $('topMeta').textContent = '尚未建立账本 · 主人：未设定';
    clear($('personList'));
    $('personList').appendChild(el('div', { class: 'empty-note' }, '尚未建立社交账本'));
    $('sidebarCount').textContent = '0';
    state.detail = null;
    state.voice = null;
    state.voiceOverall = null;
    showBanner('尚未建立社交账本：请先在运行时完成社交迁移（migrate），或由主人建立第一个人物。', 'info');
    showEmpty('尚未建立社交账本', '社交账本（state/social/events.jsonl）还没有事件。完成迁移后，这里会出现人物列表与确定资料、小满的认识、称呼和关系。');
  }

  function renderPersonList() {
    var box = $('personList');
    clear(box);
    var data = state.peopleData;
    var persons = (data && Array.isArray(data.persons)) ? data.persons : [];
    var q = (state.query || '').trim().toLowerCase();
    var filtered = persons.filter(function (p) {
      if (p.status === 'deleted') return q === '';
      var names = [p.display_name || '', p.id || ''];
      (p.aliases || []).forEach(function (a) { names.push(String(a)); });
      if (p.current) {
        Object.keys(p.current).forEach(function (k) {
          var v = p.current[k] && p.current[k].value;
          if (v !== undefined && v !== null) names.push(typeof v === 'string' ? v : JSON.stringify(v));
        });
      }
      if (!q) return true;
      for (var i = 0; i < names.length; i++) {
        if (String(names[i]).toLowerCase().indexOf(q) !== -1) return true;
      }
      return false;
    });
    $('sidebarCount').textContent = String(filtered.length);
    if (!filtered.length) {
      box.appendChild(el('div', { class: 'empty-note' }, q ? '没有匹配的人物' : '还没有人物，点击“新增人物”开始。'));
      return;
    }
    filtered.forEach(function (p) {
      var selected = p.id === state.selectedId;
      var card = el('button', {
        type: 'button',
        class: 'person-card' + (selected ? ' selected' : ''),
        role: 'option',
        'aria-selected': selected ? 'true' : 'false',
        dataset: { id: p.id },
        onclick: function () { selectPerson(p.id); }
      });
      var top = el('div', { class: 'pc-top' });
      top.appendChild(el('span', { class: 'pc-name' }, p.status === 'deleted' ? '（已删除的墓碑）' : (p.display_name || '（未命名）')));
      var badges = el('span', { class: 'pc-badges' });
      if (p.is_owner && p.status !== 'deleted') badges.appendChild(badge('主人', 'badge-owner'));
      badges.appendChild(badge(personStatusLabel(p), personStatusClass(p)));
      if (p.pending_count > 0) badges.appendChild(badge('待议 ' + p.pending_count, 'badge-pending'));
      top.appendChild(badges);
      card.appendChild(top);
      if (p.status === 'deleted') {
        card.appendChild(el('div', { class: 'pc-sub' }, '仅保留最小墓碑'));
      } else {
        var sub = [p.id || ''];
        if (p.aliases && p.aliases.length) sub.push('别名：' + p.aliases.join('、'));
        card.appendChild(el('div', { class: 'pc-sub' }, sub.join(' · ')));
      }
      box.appendChild(card);
    });
  }

  async function selectPerson(id) {
    state.selectedId = id;
    renderPersonList();
    await loadPerson(id);
  }

  async function loadPerson(id) {
    try {
      var detail = await api('/api/social/people/' + encodeURIComponent(id));
      if (!detail.initialized) {
        await loadAll();
        return;
      }
      state.detail = detail;
      state.selectedId = id;
      state.voice = null;
      state.voiceOverall = null;
      state.voiceError = null;
      if (detail.tombstone) {
        renderPersonList();
        renderTombstone(detail);
        return;
      }
      try {
        var voicePair = await Promise.all([
          api('/api/social/voiceprints/' + encodeURIComponent(id)),
          api('/api/social/voiceprints')
        ]);
        state.voice = voicePair[0];
        state.voiceOverall = voicePair[1];
      } catch (e) {
        state.voiceError = e && e.message ? e.message : '声音信息读取失败';
        state.voiceOverall = null;
      }
      renderPersonList();
      renderDetail();
    } catch (err) {
      showError(err && err.message ? err.message : '读取人物详情失败', function () { return loadPerson(id); });
    }
  }

  async function loadAll(opts) {
    hideError();
    hideBanner();
    try {
      var results = await Promise.all([api('/api/social/meta'), api('/api/social/people')]);
      var meta = results[0];
      var people = results[1];
      state.meta = meta;
      state.peopleData = people;
      var self = meta.self || people.self || {};
      $('selfName').textContent = self.name || '小满';
      if (!people.initialized || !meta.initialized) {
        renderTopMeta();
        renderUninitialized(meta, people);
        renderPersonList();
        return;
      }
      renderTopMeta();
      var persons = people.persons || [];
      if (state.selectedId && !persons.some(function (p) { return p.id === state.selectedId; })) state.selectedId = null;
      if (!state.selectedId) {
        var preferred = null;
        for (var i = 0; i < persons.length; i++) {
          if (persons[i].is_owner && persons[i].status !== 'deleted') { preferred = persons[i]; break; }
        }
        if (!preferred) {
          for (var j = 0; j < persons.length; j++) {
            if (persons[j].status === 'active') { preferred = persons[j]; break; }
          }
        }
        if (!preferred) {
          for (var k = 0; k < persons.length; k++) {
            if (persons[k].status !== 'deleted') { preferred = persons[k]; break; }
          }
        }
        if (preferred) state.selectedId = preferred.id;
      }
      renderPersonList();
      if (state.selectedId) {
        await loadPerson(state.selectedId);
      } else {
        state.detail = null;
        state.voice = null;
        state.voiceOverall = null;
        showEmpty('还没有人物', '点击左侧“新增人物”建立第一张人物卡。');
      }
    } catch (err) {
      showError(err && err.message ? err.message : '读取人物志失败', function () { return loadAll(opts); });
    }
  }

  function renderTombstone(detail) {
    var p = detail.person || {};
    $('emptyDetail').hidden = true;
    $('personDetail').hidden = true;
    $('tombstoneDetail').hidden = false;
    $('tombstoneText').textContent = '该人物已按隐私要求删除，仅保留最小墓碑（人物 ID 与删除时间），不可恢复，也不对模型回放。相关声纹已同步清理。';
    $('tombstoneMeta').textContent = '人物 ID：' + (p.id || detail.id || '') + ' · 删除时间：' + fmtTime(p.deleted_at) + ' · 状态：已删除';
  }

  // ------------------------------------------------------- detail rendering
  function renderDetail() {
    var d = state.detail;
    if (!d) return;
    var p = d.person || {};
    $('emptyDetail').hidden = true;
    $('tombstoneDetail').hidden = true;
    $('personDetail').hidden = false;

    $('detailTitle').textContent = p.display_name || '（未命名）';
    var badgeBox = $('detailBadges');
    clear(badgeBox);
    if (p.is_owner) badgeBox.appendChild(badge('主人', 'badge-owner'));
    badgeBox.appendChild(badge(personStatusLabel(p), personStatusClass(p)));
    if (p.provisional && p.status !== 'merged') badgeBox.appendChild(badge('初识卡', 'badge-provisional'));
    if (p.merged_into) badgeBox.appendChild(badge('并入 ' + p.merged_into, 'badge-merged'));
    if (p.pending_count > 0) badgeBox.appendChild(badge('待议 ' + p.pending_count, 'badge-pending'));
    $('detailAliases').textContent = (p.aliases && p.aliases.length) ? ('别名：' + p.aliases.join('、')) : '别名：无';
    var noteParts = [];
    if (p.is_owner) noteParts.push('当前主人 · 最终确认、纠正与裁决权');
    if (p.notes) noteParts.push('备注：' + p.notes);
    if (p.merged_into) noteParts.push('该人物已合并进 ' + p.merged_into);
    $('detailOwnerNote').textContent = noteParts.join(' ｜ ');

    $('editPersonBtn').disabled = p.status === 'merged';
    $('archiveBtn').hidden = p.status !== 'active';
    $('restoreBtn').hidden = p.status !== 'archived';
    $('mergeToggleBtn').hidden = p.status !== 'active';
    $('splitToggleBtn').hidden = false;
    $('deletePersonBtn').hidden = false;

    $('editPersonForm').hidden = true;
    $('mergePanel').hidden = true;
    $('splitPanel').hidden = true;
    $('editDisplayName').value = p.display_name || '';
    $('editAliases').value = (p.aliases || []).join('、');
    $('editNotes').value = p.notes || '';

    renderConfirmed(d);
    renderLearned(d);
    renderAddress(d);
    renderRelations(d);
    renderProposals(d);
    renderTimeline(d);
    renderVoice(d);
  }

  function claimCard(rec, isCurrent) {
    var card = el('div', {
      class: 'claim-card' + (isCurrent ? ' is-current' : '') + (rec.status === 'stale' ? ' is-stale' : '')
    });
    var head = el('div', { class: 'claim-head' });
    head.appendChild(el('span', { class: 'claim-field' }, fieldLabel(rec.field)));
    var badges = el('span', { class: 'pc-badges' });
    if (isCurrent) {
      if (rec.locked) badges.appendChild(badge('已锁定', 'badge-locked'));
      else badges.appendChild(badge('确定 · 未锁定', 'badge-active'));
    } else {
      badges.appendChild(badge(CLAIM_STATUS_LABELS[rec.status] || rec.status || '历史', rec.status === 'stale' ? 'badge-stale' : 'badge-archived'));
    }
    badges.appendChild(badge(layerLabel(rec.layer), rec.layer === 'confirmed' ? 'badge-active' : 'badge-provisional'));
    head.appendChild(badges);
    card.appendChild(head);
    card.appendChild(el('pre', { class: 'claim-value' }, fmtValue(rec.value)));
    var meta = el('div', { class: 'claim-meta' });
    meta.appendChild(el('span', {}, '来源 ', el('b', {}, rec.writer || '—')));
    meta.appendChild(el('span', {}, '依据 ', el('b', {}, rec.basis || '—')));
    meta.appendChild(el('span', {}, '时间 ', el('b', {}, fmtTime(rec.recorded_at))));
    if (typeof rec.confidence === 'number') meta.appendChild(el('span', {}, '置信 ', el('b', {}, fmtConfidence(rec.confidence))));
    if (rec.seq !== undefined) meta.appendChild(el('span', {}, 'seq ', el('b', {}, String(rec.seq))));
    card.appendChild(meta);
    if (rec.evidence && rec.evidence.length) {
      card.appendChild(el('div', { class: 'claim-note' }, '证据引用：', el('span', { class: 'evidence-text' }, JSON.stringify(rec.evidence))));
    }
    if (rec.supersedes) card.appendChild(el('div', { class: 'claim-note' }, '替代了：' + rec.supersedes));
    if (rec.status === 'stale') card.appendChild(el('div', { class: 'claim-note' }, '已过时（stale）：不再作为当前认识使用，仅保留历史。'));
    if (isCurrent && rec.status === 'active' && rec.id) {
      var actions = el('div', { class: 'claim-actions' });
      var btn = el('button', { type: 'button', class: 'btn small ghost' }, '撤回这条资料');
      btn.addEventListener('click', function () {
        if (rec.locked && !window.confirm('这条确定资料已锁定。撤回后该字段将不再生效，确定撤回？')) return;
        retractClaim(rec.id, btn);
      });
      actions.appendChild(btn);
      card.appendChild(actions);
    }
    return card;
  }

  function retractClaim(claimId, button) {
    doAction(button, async function () {
      await api('/api/social/people/' + encodeURIComponent(state.selectedId) + '/retract', {
        method: 'POST',
        body: { claim_id: claimId, reason: '' }
      });
      await loadAll();
      showBanner('已撤回资料条目', 'success');
    });
  }

  function renderConfirmed(d) {
    var box = $('confirmedList');
    clear(box);
    var p = d.person || {};
    var claims = p.claims || {};
    var current = p.current || {};
    var fields = [];
    Object.keys(claims).forEach(function (f) {
      var arr = claims[f] || [];
      if (arr.some(function (c) { return c.layer === 'confirmed'; }) && fields.indexOf(f) === -1) fields.push(f);
    });
    Object.keys(current).forEach(function (f) {
      if (current[f] && current[f].layer === 'confirmed' && fields.indexOf(f) === -1) fields.push(f);
    });
    fields.sort();
    if (!fields.length) {
      box.appendChild(el('div', { class: 'empty-note' }, '还没有确定资料。可以在下方添加，或等待主人确认。'));
      return;
    }
    fields.forEach(function (field) {
      var cur = (current[field] && current[field].layer === 'confirmed') ? current[field] : null;
      if (cur) {
        box.appendChild(claimCard(cur, true));
      } else {
        box.appendChild(el('div', { class: 'empty-note' }, fieldLabel(field) + '：暂无生效的确定资料'));
      }
      var history = (claims[field] || []).filter(function (c) {
        return c.layer === 'confirmed' && (!cur || c.id !== cur.id);
      });
      history.sort(function (a, b) { return (b.seq || 0) - (a.seq || 0); });
      if (history.length) {
        var det = el('details', { class: 'entry-history' });
        det.appendChild(el('summary', {}, '历史确定记录（' + history.length + '）'));
        var wrap = el('div', { class: 'entry-list' });
        history.forEach(function (rec) { wrap.appendChild(claimCard(rec, false)); });
        det.appendChild(wrap);
        box.appendChild(det);
      }
    });
  }

  function renderLearned(d) {
    var box = $('learnedList');
    clear(box);
    var p = d.person || {};
    var claims = p.claims || {};
    var rows = [];
    Object.keys(claims).forEach(function (field) {
      (claims[field] || []).forEach(function (rec) {
        if (rec.layer === 'learned') rows.push({ field: field, rec: rec });
      });
    });
    rows.sort(function (a, b) {
      var aa = a.rec.status === 'active' ? 0 : 1;
      var bb = b.rec.status === 'active' ? 0 : 1;
      if (aa !== bb) return aa - bb;
      return (b.rec.seq || 0) - (a.rec.seq || 0);
    });
    if (!rows.length) {
      box.appendChild(el('div', { class: 'empty-note' }, '小满还没有写下自己的认识。'));
      return;
    }
    rows.forEach(function (item) {
      var rec = item.rec;
      var active = rec.status === 'active';
      rec.field = item.field;
      var card = el('div', {
        class: 'claim-card' + (active ? ' is-current' : '') + (rec.status === 'stale' ? ' is-stale' : '')
      });
      var head = el('div', { class: 'claim-head' });
      head.appendChild(el('span', { class: 'claim-field' }, fieldLabel(item.field)));
      var badges = el('span', { class: 'pc-badges' });
      badges.appendChild(badge('小满的认识', 'badge-provisional'));
      if (active) badges.appendChild(badge('生效中', 'badge-ok'));
      else if (rec.status === 'stale') badges.appendChild(badge('已过时（stale）', 'badge-stale'));
      else badges.appendChild(badge(CLAIM_STATUS_LABELS[rec.status] || rec.status || '历史', 'badge-archived'));
      head.appendChild(badges);
      card.appendChild(head);
      card.appendChild(el('pre', { class: 'claim-value' }, fmtValue(rec.value)));
      var meta = el('div', { class: 'claim-meta' });
      meta.appendChild(el('span', {}, '置信 ', el('b', {}, fmtConfidence(rec.confidence))));
      meta.appendChild(el('span', {}, '来源 ', el('b', {}, rec.writer || '—')));
      meta.appendChild(el('span', {}, '依据 ', el('b', {}, rec.basis || '—')));
      meta.appendChild(el('span', {}, '时间 ', el('b', {}, fmtTime(rec.recorded_at))));
      if (rec.actor) meta.appendChild(el('span', {}, '记录者 ', el('b', {}, rec.actor)));
      if (rec.supersedes) meta.appendChild(el('span', {}, '替代 ', el('b', {}, rec.supersedes)));
      card.appendChild(meta);
      if (rec.evidence && rec.evidence.length) {
        card.appendChild(el('div', { class: 'claim-note' }, '证据引用：', el('span', { class: 'evidence-text' }, JSON.stringify(rec.evidence))));
      } else {
        card.appendChild(el('div', { class: 'claim-note' }, '证据引用：无'));
      }
      if (rec.status === 'stale') {
        card.appendChild(el('div', { class: 'claim-note' }, '已过时：' + (rec.stale_reason || '由整理通道标记') + '。仅保留历史，不再当作当前认识。'));
      }
      if (active && rec.id) {
        var actions = el('div', { class: 'claim-actions' });
        var btn = el('button', { type: 'button', class: 'btn small ghost' }, '撤回这条认识');
        btn.addEventListener('click', function () { retractClaim(rec.id, btn); });
        actions.appendChild(btn);
        card.appendChild(actions);
      }
      box.appendChild(card);
    });
  }

  function resolvedRow(key, value, note) {
    var row = el('div', { class: 'resolved-row' });
    row.appendChild(el('span', { class: 'resolved-key' }, key));
    row.appendChild(el('span', { class: 'resolved-val' }, value));
    if (note) row.appendChild(el('span', { class: 'resolved-note' }, note));
    return row;
  }

  function renderAddress(d) {
    var p = d.person || {};
    var r = d.resolved || {};
    var box = $('addressResolved');
    clear(box);
    box.appendChild(resolvedRow('直接称呼', r.text || '—', r.neutral ? '中性称呼（尚无约定）' : certaintyText(r.direct_certainty)));
    box.appendChild(resolvedRow('介绍用语', r.intro || '（未设定）', certaintyText(r.intro_certainty)));
    box.appendChild(resolvedRow('关系', r.relation || '未确定', certaintyText(r.relation_certainty)));
    box.appendChild(el('div', { class: 'resolved-note' }, '解析来源：' + (r.source || 'none') + (r.relation_kind ? ' · 关系类别 ' + r.relation_kind : '')));
    if (r.neutral) {
      box.appendChild(el('div', { class: 'resolved-warn' }, '尚无确定称呼约定，当前使用中性称呼“' + (r.text || '对方') + '”。主人可以在下方确认或纠正。'));
    }
    $('addressAddressee').value = p.id || '';
    $('addressDirect').value = r.direct || '';
    $('addressIntro').value = r.intro || '';
    $('addressFormal').checked = true;
    $('addressBasis').value = '';

    var hist = $('addressHistory');
    clear(hist);
    var addrs = Array.isArray(d.addresses) ? d.addresses.slice() : [];
    if (!addrs.length) {
      hist.appendChild(el('div', { class: 'empty-note' }, '还没有称呼约定记录。'));
      return;
    }
    addrs.sort(function (a, b) { return (b.seq || 0) - (a.seq || 0); });
    addrs.forEach(function (a) {
      var card = el('div', { class: 'mini-card' });
      var head = el('div', { class: 'claim-head' });
      head.appendChild(el('span', { class: 'mini-title' }, '直接称呼：' + (a.direct || '—') + ' · 介绍：' + (a.intro || '—')));
      var badges = el('span', { class: 'pc-badges' });
      badges.appendChild(badge(layerLabel(a.layer), a.layer === 'confirmed' ? 'badge-active' : 'badge-provisional'));
      badges.appendChild(badge(CLAIM_STATUS_LABELS[a.status] || a.status || '—', a.status === 'active' ? 'badge-ok' : 'badge-archived'));
      if (a.formal) badges.appendChild(badge('正式约定', 'badge-info'));
      head.appendChild(badges);
      card.appendChild(head);
      var meta = el('div', { class: 'claim-meta' });
      meta.appendChild(el('span', {}, '说话人 ', el('b', {}, a.speaker_name || a.speaker || '—')));
      meta.appendChild(el('span', {}, '来源 ', el('b', {}, a.writer || '—')));
      meta.appendChild(el('span', {}, '依据 ', el('b', {}, a.basis || '—')));
      meta.appendChild(el('span', {}, '时间 ', el('b', {}, fmtTime(a.recorded_at))));
      card.appendChild(meta);
      hist.appendChild(card);
    });
  }

  function fillPersonSelect(select, includeSelf) {
    clear(select);
    if (includeSelf) {
      select.appendChild(el('option', { value: 'self' }, (nameOfId('self')) + '（self）'));
    }
    var persons = (state.peopleData && state.peopleData.persons) || [];
    persons.forEach(function (p) {
      if (p.status === 'deleted') return;
      var label = (p.display_name || p.id) + '（' + p.id + '）';
      if (p.status === 'merged') label += ' · 已合并';
      select.appendChild(el('option', { value: p.id }, label));
    });
  }

  function renderRelations(d) {
    var box = $('relationsList');
    clear(box);
    var p = d.person || {};
    var rels = Array.isArray(d.relations) ? d.relations.slice() : [];
    rels.sort(function (a, b) {
      var aa = a.status === 'active' ? 0 : 1;
      var bb = b.status === 'active' ? 0 : 1;
      if (aa !== bb) return aa - bb;
      return (b.seq || 0) - (a.seq || 0);
    });
    if (!rels.length) {
      box.appendChild(el('div', { class: 'empty-note' }, '还没有关系记录。'));
    } else {
      rels.forEach(function (rel) {
        var card = el('div', { class: 'relation-card' });
        var head = el('div', { class: 'claim-head' });
        head.appendChild(el('span', { class: 'claim-field' }, (rel.from_name || nameOfId(rel.from)) + ' → ' + (rel.to_name || nameOfId(rel.to))));
        var badges = el('span', { class: 'pc-badges' });
        badges.appendChild(badge(rel.kind_zh || REL_ZH[rel.kind] || rel.kind || '关系', 'badge-info'));
        badges.appendChild(badge(layerLabel(rel.layer), rel.layer === 'confirmed' ? 'badge-active' : 'badge-provisional'));
        badges.appendChild(badge(CLAIM_STATUS_LABELS[rel.status] || rel.status || '—', rel.status === 'active' ? 'badge-ok' : 'badge-archived'));
        head.appendChild(badges);
        card.appendChild(head);
        var meta = el('div', { class: 'claim-meta' });
        meta.appendChild(el('span', {}, '类别 ', el('b', {}, rel.kind || '—')));
        meta.appendChild(el('span', {}, '来源 ', el('b', {}, rel.writer || '—')));
        meta.appendChild(el('span', {}, '置信 ', el('b', {}, fmtConfidence(rel.confidence))));
        meta.appendChild(el('span', {}, '依据 ', el('b', {}, rel.basis || '—')));
        meta.appendChild(el('span', {}, '时间 ', el('b', {}, fmtTime(rel.recorded_at))));
        card.appendChild(meta);
        if (rel.evidence && rel.evidence.length) {
          card.appendChild(el('div', { class: 'claim-note' }, '证据引用：', el('span', { class: 'evidence-text' }, JSON.stringify(rel.evidence))));
        }
        box.appendChild(card);
      });
    }

    fillPersonSelect($('relationFrom'), true);
    fillPersonSelect($('relationTo'), true);
    $('relationFrom').value = 'self';
    if (p.id) $('relationTo').value = p.id;
    if (!$('relationTo').value) $('relationTo').value = 'self';
    $('relationLayer').value = 'confirmed';
    $('relationKind').value = 'family';
    $('relationBasis').value = '';
    $('relationConfidence').value = '';
  }

  function renderProposals(d) {
    var box = $('proposalsList');
    clear(box);
    var props = Array.isArray(d.proposals) ? d.proposals.filter(function (x) { return x.status === 'pending'; }) : [];
    props.sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    if (!props.length) {
      box.appendChild(el('div', { class: 'empty-note' }, '没有待处理的提案或争议。'));
      return;
    }
    props.forEach(function (pp) {
      var kind = pp.kind || 'claim';
      var kindText = kind === 'claim' ? '资料提案' : (kind === 'relation' ? '关系提案' : (kind === 'merge' ? '合并提案' : (kind === 'new_person' ? '新人物提案' : '提案')));
      var card = el('div', { class: 'proposal-card' + ((pp.locked && pp.conflicts_with_current) ? ' objection' : '') });
      var head = el('div', { class: 'claim-head' });
      head.appendChild(el('span', { class: 'claim-field' }, kindText + ' · ' + (pp.id || '')));
      var badges = el('span', { class: 'pc-badges' });
      badges.appendChild(badge('待审议', 'badge-pending'));
      if (pp.locked && pp.conflicts_with_current) badges.appendChild(badge('对锁定值的异议', 'badge-danger'));
      else if (pp.conflicts_with_current) badges.appendChild(badge('与当前值不同', 'badge-pending'));
      if (typeof pp.confidence === 'number') badges.appendChild(badge('置信 ' + fmtConfidence(pp.confidence), 'badge-info'));
      head.appendChild(badges);
      card.appendChild(head);
      card.appendChild(el('div', { class: 'proposal-summary' }, pp.summary || ('提案：' + kindText)));

      if (kind === 'claim') {
        card.appendChild(el('div', { class: 'proposal-kv' }, '对象：', el('b', {}, nameOfId(pp.subject_id) + '（' + (pp.subject_id || '—') + '）')));
        card.appendChild(el('div', { class: 'proposal-kv' }, '字段：', el('b', {}, fieldLabel(pp.field))));
        card.appendChild(el('pre', { class: 'claim-value' }, fmtValue(pp.value)));
        if (pp.locked) card.appendChild(el('div', { class: 'proposal-kv' }, '当前锁定值：', el('b', {}, fmtValue(pp.locked_value))));
        if (pp.current) card.appendChild(el('div', { class: 'proposal-kv' }, '当前生效值：', el('b', {}, fmtValue(pp.current_value)), pp.current_locked ? '（已锁定）' : ''));
        if (pp.locked && pp.conflicts_with_current) {
          card.appendChild(el('div', { class: 'claim-note' }, '这是一条与当前锁定值不同的异议；接受后会用修正值或提案值覆盖并刷新锁定，拒绝则保持原值。'));
        }
      } else if (kind === 'relation') {
        var rel = pp.relation || {};
        card.appendChild(el('div', { class: 'proposal-kv' }, '关系：', el('b', {}, nameOfId(rel.from) + ' → ' + nameOfId(rel.to) + ' · ' + (REL_ZH[rel.kind] || rel.kind || '—'))));
        if (pp.existing_confirmed_relations && pp.existing_confirmed_relations.length) {
          card.appendChild(el('div', { class: 'claim-note' }, '已有生效的确定关系：' + pp.existing_confirmed_relations.map(function (r) { return REL_ZH[r.kind] || r.kind; }).join('、')));
        }
      } else if (kind === 'merge') {
        var merge = pp.merge || {};
        card.appendChild(el('div', { class: 'proposal-kv' }, '合并：', el('b', {}, (merge.source_ids || []).map(nameOfId).join('、') + ' → ' + nameOfId(merge.target_id))));
      } else if (kind === 'new_person') {
        card.appendChild(el('div', { class: 'proposal-kv' }, '候选人物：', el('b', {}, fmtInline(pp.value || pp.summary || ''))));
      }

      var meta = el('div', { class: 'claim-meta' });
      meta.appendChild(el('span', {}, '提出者 ', el('b', {}, pp.writer || '—')));
      meta.appendChild(el('span', {}, '时间 ', el('b', {}, fmtTime(pp.created_at))));
      meta.appendChild(el('span', {}, '依据 ', el('b', {}, pp.basis || '—')));
      card.appendChild(meta);
      if (pp.evidence && pp.evidence.length) {
        card.appendChild(el('div', { class: 'claim-note' }, '证据引用：', el('span', { class: 'evidence-text' }, JSON.stringify(pp.evidence))));
      }

      var controls = el('div', { class: 'proposal-controls' });
      var corrected = el('input', {
        type: 'text',
        class: 'proposal-corrected',
        placeholder: kind === 'merge' ? '可选：修正后的目标人物 ID' : (kind === 'relation' ? '可选：修正后的关系类别（如 friend）' : '可选：修正后的值（接受时生效）')
      });
      var note = el('input', { type: 'text', class: 'proposal-note', placeholder: '备注（可选）' });
      controls.appendChild(corrected);
      controls.appendChild(note);
      card.appendChild(controls);

      var buttons = el('div', { class: 'proposal-buttons' });
      var acceptBtn = el('button', { type: 'button', class: 'btn small primary' }, '接受');
      var rejectBtn = el('button', { type: 'button', class: 'btn small ghost' }, '拒绝');
      acceptBtn.addEventListener('click', function () { decideProposal(pp, true, acceptBtn, card); });
      rejectBtn.addEventListener('click', function () { decideProposal(pp, false, rejectBtn, card); });
      buttons.appendChild(acceptBtn);
      buttons.appendChild(rejectBtn);
      card.appendChild(buttons);
      box.appendChild(card);
    });
  }

  function decideProposal(pp, accept, button, card) {
    doAction(button, async function () {
      var correctedEl = card.querySelector('.proposal-corrected');
      var noteEl = card.querySelector('.proposal-note');
      var body = { accept: accept };
      if (accept && correctedEl && correctedEl.value.trim() !== '') body.corrected_value = parseMaybeJson(correctedEl.value);
      if (noteEl && noteEl.value.trim() !== '') body.note = noteEl.value.trim();
      await api('/api/social/proposals/' + encodeURIComponent(pp.id) + '/decide', { method: 'POST', body: body });
      await loadAll();
      showBanner(accept ? '已接受提案' : '已拒绝提案', 'success');
    });
  }

  function summarizeEvent(ev) {
    var p = ev.payload || {};
    switch (ev.kind) {
      case 'person.created':
        return '建立人物：' + (p.display_name || '—') + '（' + (p.person_id || '—') + '）' + (p.provisional ? ' · 初识卡' : '') + (p.is_owner ? ' · 主人' : '');
      case 'person.updated': {
        var patch = p.patch || {};
        return '更新人物资料：' + Object.keys(patch).map(function (k) { return k + '=' + fmtInline(patch[k]); }).join('，');
      }
      case 'claim.recorded':
        return '记录资料：' + fieldLabel(p.field) + ' = ' + fmtInline(p.value) + '（' + layerLabel(p.layer) + '）';
      case 'claim.retracted':
        return '撤回资料：' + (p.claim_id || '—') + (p.reason ? ' · ' + p.reason : '');
      case 'claim.staled':
        return '标记过时：' + (p.claim_id || '—') + (p.reason ? ' · ' + p.reason : '');
      case 'relation.asserted':
        return '记录关系：' + nameOfId(p.from) + ' -[' + (REL_ZH[p.kind] || p.kind || '—') + ']-> ' + nameOfId(p.to) + '（' + layerLabel(p.layer) + '）';
      case 'address.set':
        return '设定称呼：' + (p.direct ? '直接称呼“' + p.direct + '”' : '未设直接称呼') + ' / ' + (p.intro ? '介绍“' + p.intro + '”' : '未设介绍用语') + '（' + layerLabel(p.layer) + '）';
      case 'merge.proposed':
        return '提出合并：' + (p.source_ids || []).join('、') + ' → ' + (p.target_id || '—');
      case 'person.merged':
        return '合并人物：' + (p.source_ids || []).join('、') + ' → ' + (p.target_id || '—') + '（merge ' + (p.merge_id || '—') + '）';
      case 'person.split':
        return '拆分人物：撤销合并 ' + (p.merge_event_id || '—') + (p.reason ? ' · ' + p.reason : '');
      case 'person.archived':
        return '归档人物：' + (p.person_id || '—');
      case 'person.restored':
        return '恢复人物：' + (p.person_id || '—');
      case 'person.deleted':
        return '隐私删除：' + (p.person_id || '—') + '（仅留最小墓碑，同步清理声纹）';
      case 'proposal.decided':
        return '裁决提案：' + (p.proposal_id || '—') + ' → ' + (p.decision === 'accepted' ? '接受' : '拒绝')
          + (p.corrected_value !== undefined ? ' · 修正值 ' + fmtInline(p.corrected_value) : '')
          + (p.note ? ' · ' + p.note : '');
      default:
        return fmtInline(p);
    }
  }

  function mergeRefOfEvent(ev) {
    var p = ev.payload || {};
    return p.merge_id || p.merge_event_id || ev.id;
  }

  function renderTimeline(d) {
    var box = $('timelineList');
    clear(box);
    var timeline = Array.isArray(d.timeline) ? d.timeline : [];
    if (!timeline.length) {
      box.appendChild(el('div', { class: 'empty-note' }, '还没有相关事件。'));
      return;
    }
    timeline.forEach(function (ev) {
      var item = el('div', { class: 'timeline-item' + (ev.kind === 'person.deleted' ? ' kind-delete' : '') });
      var head = el('div', { class: 'timeline-head' });
      head.appendChild(el('span', { class: 'timeline-seq' }, '#' + (ev.seq === undefined ? '—' : ev.seq)));
      head.appendChild(el('span', { class: 'timeline-kind' }, KIND_LABELS[ev.kind] || ev.kind || '事件'));
      head.appendChild(el('span', { class: 'timeline-raw' }, ev.kind || ''));
      head.appendChild(badge('谁：' + (ev.who || ev.writer || '—'), 'badge-info'));
      if (ev.locked) head.appendChild(badge('已锁定', 'badge-locked'));
      if (ev.kind === 'person.merged') head.appendChild(badge('可拆分', 'badge-pending'));
      item.appendChild(head);
      item.appendChild(el('div', { class: 'timeline-summary' }, summarizeEvent(ev)));
      var meta = el('div', { class: 'timeline-meta' });
      meta.appendChild(el('span', {}, '何时 ', el('b', {}, fmtTime(ev.when || ev.recorded_at))));
      meta.appendChild(el('span', {}, '为什么 ', el('b', {}, ev.why || ev.basis || '—')));
      if (typeof ev.confidence === 'number') meta.appendChild(el('span', {}, '置信 ', el('b', {}, fmtConfidence(ev.confidence))));
      if (ev.actor) meta.appendChild(el('span', {}, 'actor ', el('b', {}, ev.actor)));
      item.appendChild(meta);
      if (ev.evidence && ev.evidence.length) {
        item.appendChild(el('div', { class: 'timeline-evidence' }, el('span', { class: 'resolved-note' }, '证据'), el('pre', { class: 'payload-pre' }, JSON.stringify(ev.evidence, null, 2))));
      }
      var details = el('details', {});
      details.appendChild(el('summary', {}, 'payload 摘要'));
      details.appendChild(el('pre', { class: 'payload-pre' }, JSON.stringify(ev.payload || {}, null, 2)));
      item.appendChild(details);
      if (ev.kind === 'person.merged') {
        var splitBtn = el('button', { type: 'button', class: 'btn small ghost' }, '用这条合并记录拆分');
        splitBtn.addEventListener('click', function () {
          $('splitPanel').hidden = false;
          renderSplitOptions();
          $('splitMergeEventId').value = mergeRefOfEvent(ev);
          if ($('splitMergeSelect')) $('splitMergeSelect').value = mergeRefOfEvent(ev);
          $('splitPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        item.appendChild(splitBtn);
      }
      box.appendChild(item);
    });
  }

  // --------------------------------------------------------- voice section
  function disableVoiceButtons() {
    ['voiceUnbindBtn', 'voiceRevokeBtn', 'voiceRollbackBtn', 'voiceDeleteBtn'].forEach(function (id) {
      $(id).disabled = true;
    });
  }

  function renderVoice(d) {
    var sum = $('voiceSummary');
    clear(sum);
    if (state.voiceError) {
      sum.appendChild(el('div', { class: 'empty-note' }, '声音信息暂时不可用：' + state.voiceError));
      clear($('voiceTemplates'));
      clear($('voiceConsents'));
      clear($('voiceConsentSelect'));
      clear($('voiceRollbackTemplate'));
      disableVoiceButtons();
      renderVoiceAdvanced(null);
      return;
    }
    var v = state.voice;
    if (!v) {
      sum.appendChild(el('div', { class: 'empty-note' }, '还没有读取到声音信息。'));
      disableVoiceButtons();
      renderVoiceAdvanced(null);
      return;
    }
    var counts = v.template_counts || {};
    var countParts = [];
    [['confirmed', '已确认'], ['acquaintance', '初识'], ['pending', '待确认'], ['quarantined', '隔离'], ['unbound', '未绑定'], ['superseded', '旧版本'], ['rolled_back', '已回滚']].forEach(function (pair) {
      if (counts[pair[0]]) countParts.push(pair[1] + ' ' + counts[pair[0]]);
    });
    sum.appendChild(resolvedRow('模板数量', String(v.template_count || 0) + ' 个（可用 ' + String(v.active_template_count || 0) + ' 个）', countParts.join(' · ') || '尚未登记'));
    sum.appendChild(resolvedRow('同意状态', consentStatusLabel(v.consent_status), '同意记录 ' + String(v.consent_count || 0) + ' 条'));
    sum.appendChild(resolvedRow('自动学习', v.auto_learn_allowed ? '允许' : '不允许', v.auto_update_consent ? '含 auto_update 同意' : '不含 auto_update 同意'));
    sum.appendChild(resolvedRow('最近匹配', fmtTime(v.last_match_at || v.last_used_at), '只显示时间，不显示分数或向量'));
    if (v.tombstoned) {
      var tomb = v.tombstone || {};
      sum.appendChild(el('div', { class: 'resolved-warn' }, '该人物声纹已删除（' + fmtTime(tomb.deleted_at || v.deleted_at) + '），只保留无生物特征墓碑。'));
    }

    var tplBox = $('voiceTemplates');
    clear(tplBox);
    var tpls = Array.isArray(v.templates) ? v.templates.slice() : [];
    if (!tpls.length) {
      tplBox.appendChild(el('div', { class: 'empty-note' }, '未登记任何声音模板。'));
    } else {
      tpls.sort(function (a, b) { return (b.version || 0) - (a.version || 0) || String(b.created_at || '').localeCompare(String(a.created_at || '')); });
      tpls.forEach(function (t) {
        var card = el('div', { class: 'mini-card' });
        var head = el('div', { class: 'claim-head' });
        head.appendChild(el('span', { class: 'mini-title' }, '模板 ' + (t.template_id || t.id || '—')));
        var badges = el('span', { class: 'pc-badges' });
        badges.appendChild(badge(templateStatusLabel(t), templateStatusClass(t)));
        badges.appendChild(badge('v' + (t.version || 1), 'badge-info'));
        head.appendChild(badges);
        card.appendChild(head);
        var meta = el('div', { class: 'claim-meta' });
        meta.appendChild(el('span', {}, '模型 ', el('b', {}, (t.model || '—') + (t.model_version ? ' · ' + t.model_version : ''))));
        meta.appendChild(el('span', {}, '信道 ', el('b', {}, t.channel || 'default')));
        if (typeof t.quality === 'number') meta.appendChild(el('span', {}, '质量 ', el('b', {}, fmtConfidence(t.quality))));
        meta.appendChild(el('span', {}, '创建 ', el('b', {}, fmtTime(t.created_at))));
        meta.appendChild(el('span', {}, '最近使用 ', el('b', {}, fmtTime(t.last_used_at))));
        if (t.supersedes) meta.appendChild(el('span', {}, '替代 ', el('b', {}, t.supersedes)));
        if (t.superseded_by) meta.appendChild(el('span', {}, '被替代 ', el('b', {}, t.superseded_by)));
        card.appendChild(meta);
        if (t.quarantine_reason) card.appendChild(el('div', { class: 'claim-note' }, '隔离原因：' + t.quarantine_reason));
        tplBox.appendChild(card);
      });
    }

    var conBox = $('voiceConsents');
    clear(conBox);
    var cons = Array.isArray(v.consents) ? v.consents.slice() : [];
    if (!cons.length) {
      conBox.appendChild(el('div', { class: 'empty-note' }, '没有同意记录。'));
    } else {
      cons.forEach(function (c) {
        var card = el('div', { class: 'mini-card' });
        var head = el('div', { class: 'claim-head' });
        head.appendChild(el('span', { class: 'mini-title' }, '同意 ' + (c.id || c.consent_id || '—')));
        var badges = el('span', { class: 'pc-badges' });
        badges.appendChild(badge(c.revoked ? '已撤销' : consentStatusLabel(c.status), c.revoked ? 'badge-archived' : 'badge-ok'));
        head.appendChild(badges);
        card.appendChild(head);
        var meta = el('div', { class: 'claim-meta' });
        meta.appendChild(el('span', {}, '范围 ', el('b', {}, Array.isArray(c.scope) ? (c.scope.join('、') || '—') : String(c.scope || '—'))));
        meta.appendChild(el('span', {}, '方式 ', el('b', {}, c.method || '—')));
        meta.appendChild(el('span', {}, '时间 ', el('b', {}, fmtTime(c.recorded_at))));
        if (c.revoked_at) meta.appendChild(el('span', {}, '撤销于 ', el('b', {}, fmtTime(c.revoked_at))));
        if (c.revoked_by) meta.appendChild(el('span', {}, '撤销者 ', el('b', {}, c.revoked_by)));
        card.appendChild(meta);
        conBox.appendChild(card);
      });
    }

    var consentSelect = $('voiceConsentSelect');
    clear(consentSelect);
    if (!cons.length) {
      consentSelect.appendChild(el('option', { value: '' }, '（没有同意记录）'));
    } else {
      var preferredConsent = '';
      cons.forEach(function (c) {
        var cid = c.id || c.consent_id || '';
        if (!preferredConsent && !c.revoked) preferredConsent = cid;
        consentSelect.appendChild(el('option', { value: cid }, cid + ' · ' + (c.revoked ? '已撤销' : consentStatusLabel(c.status)) + ' · ' + fmtTime(c.recorded_at)));
      });
      if (preferredConsent) consentSelect.value = preferredConsent;
    }

    var rollbackSelect = $('voiceRollbackTemplate');
    clear(rollbackSelect);
    if (!tpls.length) {
      rollbackSelect.appendChild(el('option', { value: '' }, '（没有可回滚的模板）'));
    } else {
      var preferredRollback = '';
      tpls.forEach(function (t) {
        var tid = t.template_id || t.id || '';
        rollbackSelect.appendChild(el('option', { value: tid }, tid + ' · ' + templateStatusLabel(t) + ' · v' + (t.version || 1) + (t.supersedes ? ' · 可回滚' : '')));
        if (!preferredRollback && t.lifecycle === 'active' && t.supersedes) preferredRollback = tid;
      });
      if (!preferredRollback) {
        for (var i = 0; i < tpls.length; i++) {
          if (tpls[i].lifecycle === 'superseded') { preferredRollback = tpls[i].template_id || tpls[i].id; break; }
        }
      }
      if (!preferredRollback) preferredRollback = tpls[0].template_id || tpls[0].id || '';
      if (preferredRollback) rollbackSelect.value = preferredRollback;
    }

    $('voiceUnbindBtn').disabled = !((v.template_count || 0) > 0);
    $('voiceRevokeBtn').disabled = !cons.some(function (c) { return !c.revoked; });
    $('voiceDeleteBtn').disabled = !((v.template_count || 0) > 0 || (v.consent_count || 0) > 0);
    $('voiceRollbackBtn').disabled = !(tpls.length > 0);
    renderVoiceAdvanced(v);
  }

  var DECISION_LABELS = {
    confirmed: '已确认匹配（confirmed）',
    acquaintance: '初识匹配（acquaintance）',
    ambiguous: '存在歧义，不确认（ambiguous）',
    unknown: '未知声音，不确认（unknown）',
    uncalibrated: '未校准，仅返回候选，不确认（uncalibrated）'
  };

  function decisionLabel(decision) {
    return DECISION_LABELS[decision] || String(decision || 'unknown');
  }

  function fmtScore(value) {
    return (typeof value === 'number' && isFinite(value)) ? value.toFixed(4) : '—';
  }

  function voicePickablePersons() {
    var persons = (state.peopleData && state.peopleData.persons) || [];
    return persons.filter(function (p) {
      return p && p.status !== 'deleted' && p.status !== 'merged';
    });
  }

  function fillVoicePersonOptions(select, placeholder, preferred) {
    var prev = select.value;
    clear(select);
    if (placeholder) select.appendChild(el('option', { value: '' }, placeholder));
    voicePickablePersons().forEach(function (p) {
      select.appendChild(el('option', { value: p.id }, (p.display_name || p.id) + '（' + p.id + '）'));
    });
    var want = prev || preferred || '';
    var found = false;
    for (var i = 0; i < select.options.length; i++) {
      if (select.options[i].value === want) { found = true; break; }
    }
    if (found) select.value = want;
    else if (placeholder) select.value = '';
    else if (select.options.length) select.selectedIndex = 0;
  }

  function fillVoiceTemplateOptions(select, templates, placeholder) {
    var prev = select.value;
    clear(select);
    if (placeholder) select.appendChild(el('option', { value: '' }, placeholder));
    templates.forEach(function (t) {
      var tid = t.template_id || t.id || '';
      if (!tid) return;
      select.appendChild(el('option', { value: tid }, tid + ' · ' + templateStatusLabel(t) + ' · v' + (t.version || 1)));
    });
    if (!select.options.length) {
      select.appendChild(el('option', { value: '' }, '（没有可操作的模板）'));
      select.value = '';
      return;
    }
    var found = false;
    for (var i = 0; i < select.options.length; i++) {
      if (select.options[i].value === prev) { found = true; break; }
    }
    if (found) select.value = prev;
    else if (placeholder) select.value = '';
    else select.selectedIndex = 0;
  }

  function renderMatchResult() {
    var box = $('voiceMatchResult');
    if (!box) return;
    clear(box);
    var res = state.matchResult;
    if (!res) {
      box.appendChild(el('div', { class: 'empty-note' }, '还没有试认结果。'));
      return;
    }
    var decision = res.decision || 'unknown';
    box.appendChild(resolvedRow('试认结论', decisionLabel(decision), res.reason || ''));
    if (decision === 'uncalibrated') {
      box.appendChild(el('div', { class: 'resolved-warn' }, '尚未校准：当前只返回候选，不会确认身份。请先用真实且已获授权的多身份样本完成校准。'));
    }
    var candidates = Array.isArray(res.candidates) ? res.candidates : [];
    if (res.person_id) {
      box.appendChild(resolvedRow('匹配人物', nameOfId(res.person_id), '模板 ' + (res.template_id || '—')));
    } else if (candidates.length) {
      box.appendChild(resolvedRow('最接近候选', nameOfId(candidates[0].person_id) + '（未确认）', '模板 ' + (candidates[0].template_id || '—')));
    } else {
      box.appendChild(resolvedRow('匹配人物', '无候选', '不确认'));
    }
    var thresholdText = (res.threshold === null || res.threshold === undefined) ? '未校准' : fmtScore(res.threshold);
    var marginText = (res.margin_threshold === null || res.margin_threshold === undefined) ? '未校准' : fmtScore(res.margin_threshold);
    box.appendChild(resolvedRow('分数 / 边距', '分数 ' + fmtScore(res.score) + ' · 边距 ' + fmtScore(res.margin),
      '阈值 ' + thresholdText + ' · 边距阈值 ' + marginText));
    if (candidates.length) {
      box.appendChild(el('div', { class: 'claim-note' }, '候选列表（仅供主人判断，不显示向量）：'));
      candidates.forEach(function (c, idx) {
        var row = el('div', { class: 'mini-card' });
        row.appendChild(el('span', { class: 'mini-title' },
          '#' + (c.rank || idx + 1) + ' ' + nameOfId(c.person_id) + ' · 分数 ' + fmtScore(c.score) + ' · 状态 ' + templateStatusLabel(c)));
        box.appendChild(row);
      });
    }
  }

  function updateCalibButtons() {
    var hasVoice = !!(state.voice && !state.voiceError);
    var samples = state.calibSamples || [];
    var distinct = {};
    samples.forEach(function (s) { distinct[s.person_id] = true; });
    var identities = Object.keys(distinct).length;
    var provenance = calibProvenanceValue();
    var payloadBytes = calibTotalPayloadBytes(samples);
    var rawBytes = calibTotalRawBytes(samples);
    var estimatedBodyBytes = estimateCalibBodyBytes(samples, provenance);
    var overSizeLimit = rawBytes > CALIB_MAX_TOTAL_RAW_BYTES || estimatedBodyBytes > CALIB_MAX_ESTIMATED_BODY_BYTES;
    $('voiceCalibClearBtn').disabled = !samples.length;
    $('voiceCalibBtn').disabled = !hasVoice || !samples.length || identities < 2 ||
      samples.length > CALIB_MAX_SAMPLES || overSizeLimit;
    $('voiceCalibAddBtn').disabled = !hasVoice || !voicePickablePersons().length;
    var hint = '已加入 ' + samples.length + ' 份样本，覆盖 ' + identities + ' 个身份（仅保存在浏览器内存，不持久化）。';
    hint += ' 当前总大小：原始 WAV ' + formatBytesMb(rawBytes) + ' / 上限 ' + formatBytesMb(CALIB_MAX_TOTAL_RAW_BYTES) +
      '，请求体估算 ' + formatBytesMb(estimatedBodyBytes) + ' / 上限 ' + formatBytesMb(CALIB_MAX_ESTIMATED_BODY_BYTES) +
      '（负载 ' + formatBytesMb(payloadBytes) + '；服务端单次最多约 ' + formatBytesMb(CALIB_SERVER_BODY_LIMIT_BYTES) + '）。';
    if (overSizeLimit) hint += ' 总大小超出上限，请移除部分样本或压缩为更短 WAV。';
    if (samples.length && identities < 2) hint += ' 至少需要两个不同身份的样本才能执行校准。';
    if (samples.length > CALIB_MAX_SAMPLES) hint += ' 最多 ' + CALIB_MAX_SAMPLES + ' 份样本。';
    $('voiceCalibHint').textContent = hint;
  }

  function renderCalibSamples() {
    var box = $('voiceCalibSamples');
    clear(box);
    var samples = state.calibSamples || [];
    if (!samples.length) {
      box.appendChild(el('div', { class: 'empty-note' }, '尚未加入校准样本。'));
    } else {
      samples.forEach(function (s, idx) {
        var card = el('div', { class: 'mini-card' });
        card.appendChild(el('span', { class: 'mini-title' }, (idx + 1) + '. ' + nameOfId(s.person_id) + ' · ' + (s.name || 'sample.wav')));
        var rm = el('button', { type: 'button', class: 'btn small ghost' }, '移除');
        rm.addEventListener('click', function () {
          state.calibSamples.splice(idx, 1);
          renderCalibSamples();
        });
        card.appendChild(rm);
        box.appendChild(card);
      });
    }
    updateCalibButtons();
  }

  function updateVoiceActionButtons() {
    var hasVoice = !!(state.voice && !state.voiceError);
    $('voiceSettingsSaveBtn').disabled = !hasVoice;
    $('voiceEnrollBtn').disabled = !hasVoice || !state.selectedId;
    $('voiceMatchBtn').disabled = !hasVoice;
    $('voiceBindBtn').disabled = !hasVoice || !$('voiceBindTemplate').value || !$('voiceBindPerson').value;
    $('voiceRejectBtn').disabled = !hasVoice || (!$('voiceRejectPerson').value && !$('voiceRejectTemplate').value);
    updateCalibButtons();
  }

  function renderVoiceAdvanced(v) {
    var hasVoice = !!(v && !state.voiceError);
    if (!hasVoice) {
      ['voiceBindTemplate', 'voiceBindPerson', 'voiceRejectPerson', 'voiceRejectTemplate', 'voiceCalibPerson'].forEach(function (id) {
        clear($(id));
      });
      $('voiceModeEnabled').disabled = true;
      $('voiceModeEnabled').checked = false;
      $('voiceNoticeText').disabled = true;
      var calBox0 = $('voiceCalibrationStatus');
      clear(calBox0);
      calBox0.appendChild(el('div', { class: 'empty-note' }, '声音信息暂时不可用，无法读取通话识人设置与校准状态。'));
      renderMatchResult();
      updateVoiceActionButtons();
      return;
    }
    var voiceprints = state.voiceOverall || v || {};
    var settings = (voiceprints && voiceprints.settings) || v.settings || {};
    var calibration = voiceprints && voiceprints.calibration;
    if (calibration === undefined) calibration = v.calibration;
    $('voiceModeEnabled').disabled = false;
    $('voiceNoticeText').disabled = false;
    $('voiceModeEnabled').checked = settings.enabled === true;
    $('voiceNoticeText').value = typeof settings.notice_text === 'string' ? settings.notice_text : '';

    var calBox = $('voiceCalibrationStatus');
    clear(calBox);
    if (!calibration || typeof calibration !== 'object') {
      calBox.appendChild(el('div', { class: 'resolved-warn' }, '当前未校准：试认只返回候选，不会确认身份；自动学习保持关闭。'));
      calBox.appendChild(el('div', { class: 'resolved-note' }, '请使用真实且已获授权的多身份样本完成校准；没有校准文件时不会伪造阈值。'));
    } else {
      calBox.appendChild(resolvedRow('校准状态', '已校准', '阈值 ' + fmtScore(calibration.threshold) + ' · 边距阈值 ' + fmtScore(calibration.margin_threshold)));
      calBox.appendChild(resolvedRow('样本与来源', String(calibration.sample_count || 0) + ' 份样本 / ' + String(calibration.identity_count || 0) + ' 个身份',
        '来源：' + (calibration.provenance || '未注明') + ' · 文件：' + (calibration.source || 'calibration.json')));
      calBox.appendChild(resolvedRow('模型与时间', String(calibration.model || '—') + (calibration.model_version ? ' · ' + calibration.model_version : ''),
        '校准时间：' + fmtTime(calibration.calibrated_at)));
    }

    var allTpls = Array.isArray(v.templates) ? v.templates : [];
    var opTpls = allTpls.filter(function (t) {
      return t.lifecycle !== 'superseded' && t.lifecycle !== 'rolled_back' && t.lifecycle !== 'deleted';
    });
    fillVoiceTemplateOptions($('voiceBindTemplate'), opTpls, null);
    fillVoiceTemplateOptions($('voiceRejectTemplate'), opTpls, '（不指定模板）');
    fillVoicePersonOptions($('voiceBindPerson'), null, state.selectedId);
    fillVoicePersonOptions($('voiceRejectPerson'), '（不指定候选人物）', '');
    fillVoicePersonOptions($('voiceCalibPerson'), null, state.selectedId);
    renderCalibSamples();
    renderMatchResult();
    updateVoiceActionButtons();
  }

  function readFileAsDataURL(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('读取音频文件失败：' + ((file && file.name) || ''))); };
      reader.readAsDataURL(file);
    });
  }

  function utf8ByteLength(text) {
    var str = String(text || '');
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
    var bytes = 0;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length &&
               str.charCodeAt(i + 1) >= 0xDC00 && str.charCodeAt(i + 1) <= 0xDFFF) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }

  function formatBytesMb(bytes) {
    return (Number(bytes || 0) / (1024 * 1024)).toFixed(2) + 'MB';
  }

  function calibProvenanceValue() {
    var input = $('voiceCalibProvenance');
    return input && typeof input.value === 'string' ? input.value.trim() : '';
  }

  function calibSampleRawBytes(sample) {
    if (!sample) return 0;
    if (typeof sample.rawBytes === 'number' && isFinite(sample.rawBytes)) return sample.rawBytes;
    // 兜底：没有记录原始大小时，由 data URL 负载反推 base64 前的原始字节数。
    return Math.floor(calibSamplePayloadBytes(sample) * 3 / 4);
  }

  function calibSamplePayloadBytes(sample) {
    if (!sample) return 0;
    if (typeof sample.audio === 'string') return sample.audio.length;
    if (typeof sample.payloadBytes === 'number' && isFinite(sample.payloadBytes)) return sample.payloadBytes;
    return 0;
  }

  function calibTotalRawBytes(samples) {
    var total = 0;
    (samples || []).forEach(function (s) { total += calibSampleRawBytes(s); });
    return total;
  }

  function calibTotalPayloadBytes(samples) {
    var total = 0;
    (samples || []).forEach(function (s) { total += calibSamplePayloadBytes(s); });
    return total;
  }

  function buildCalibBody(samples, provenance) {
    var body = { samples: (samples || []).map(function (s) { return { person_id: s.person_id, audio: s.audio }; }) };
    if (provenance) body.provenance = provenance;
    return body;
  }

  function estimateCalibBodyBytes(samples, provenance) {
    return utf8ByteLength(JSON.stringify(buildCalibBody(samples, provenance)));
  }

  function calibOverLimitError(usedBytes, limitBytes, usedRawBytes) {
    return new Error(CALIB_OVER_LIMIT_MESSAGE + '（已用 ' + formatBytesMb(usedBytes) + ' / 上限 ' +
      formatBytesMb(limitBytes) + (typeof usedRawBytes === 'number' ? '；原始 WAV 合计 ' + formatBytesMb(usedRawBytes) + ' / 上限 ' + formatBytesMb(CALIB_MAX_TOTAL_RAW_BYTES) : '') + '）');
  }

  function assertCalibRawBudget(samples) {
    var rawBytes = calibTotalRawBytes(samples);
    if (rawBytes > CALIB_MAX_TOTAL_RAW_BYTES) {
      throw calibOverLimitError(rawBytes, CALIB_MAX_TOTAL_RAW_BYTES, rawBytes);
    }
  }

  function assertCalibBodyBudget(samples, provenance) {
    var rawBytes = calibTotalRawBytes(samples);
    if (rawBytes > CALIB_MAX_TOTAL_RAW_BYTES) {
      throw calibOverLimitError(rawBytes, CALIB_MAX_TOTAL_RAW_BYTES, rawBytes);
    }
    var estimatedBodyBytes = estimateCalibBodyBytes(samples, provenance);
    if (estimatedBodyBytes > CALIB_MAX_ESTIMATED_BODY_BYTES) {
      throw calibOverLimitError(estimatedBodyBytes, CALIB_MAX_ESTIMATED_BODY_BYTES, rawBytes);
    }
  }

  function validateWavFile(file) {
    if (!file) throw new Error('请选择 WAV 音频文件');
    var name = String(file.name || '').toLowerCase();
    var type = String(file.type || '').toLowerCase();
    if (name.slice(-4) !== '.wav' && type !== 'audio/wav' && type !== 'audio/x-wav' && type !== 'audio/wave') {
      throw new Error('仅支持 WAV 音频文件');
    }
    if (typeof file.size === 'number' && file.size > CALIB_MAX_FILE_BYTES) {
      throw new Error('WAV 文件不能超过 2MB');
    }
  }

  async function readAudioFile(file) {
    validateWavFile(file);
    return await readFileAsDataURL(file);
  }

  // -------------------------------------------------------------- actions
  function openAddModal() {
    $('addPersonForm').reset();
    $('addPersonError').hidden = true;
    $('addPersonError').textContent = '';
    $('addPersonModal').hidden = false;
    setTimeout(function () { $('addPersonName').focus(); }, 0);
  }

  function closeAddModal() {
    $('addPersonModal').hidden = true;
  }

  async function handleAddPerson(ev) {
    if (ev) ev.preventDefault();
    var errBox = $('addPersonError');
    errBox.hidden = true;
    errBox.textContent = '';
    var displayName = $('addPersonName').value.trim();
    if (!displayName) {
      errBox.textContent = '请填写显示名';
      errBox.hidden = false;
      return;
    }
    var body = { display_name: displayName, provisional: $('addPersonProvisional').checked };
    var pid = $('addPersonId').value.trim();
    if (pid) body.person_id = pid;
    var notes = $('addPersonNotes').value.trim();
    if (notes) body.notes = notes;
    var ok = await doAction($('addPersonSubmit'), async function () {
      var res = await api('/api/social/people', { method: 'POST', body: body });
      closeAddModal();
      state.selectedId = res.person_id || (res.person && res.person.id) || null;
      await loadAll();
      showBanner('已建立人物档案：' + displayName, 'success');
    });
    if (!ok) {
      errBox.textContent = $('errorText').textContent;
      errBox.hidden = false;
    }
  }

  function handleEditPerson(ev) {
    if (ev) ev.preventDefault();
    var displayName = $('editDisplayName').value.trim();
    var body = {
      aliases: splitList($('editAliases').value),
      notes: $('editNotes').value
    };
    doAction($('saveEditPersonBtn'), async function () {
      if (!displayName) throw new Error('显示名不能为空');
      body.display_name = displayName;
      await api('/api/social/people/' + encodeURIComponent(state.selectedId) + '/update', { method: 'POST', body: body });
      $('editPersonForm').hidden = true;
      await loadAll();
      showBanner('已更新人物资料', 'success');
    });
  }

  function handleClaim(ev) {
    if (ev) ev.preventDefault();
    var field = $('claimField').value.trim();
    var rawValue = $('claimValue').value.trim();
    var layer = $('claimLayer').value;
    var basis = $('claimBasis').value.trim();
    doAction($('claimSubmit'), async function () {
      if (!field) throw new Error('请填写字段名');
      if (rawValue === '') throw new Error('请填写资料值');
      var body = { field: field, value: parseMaybeJson(rawValue), layer: layer };
      if (basis) body.basis = basis;
      await api('/api/social/people/' + encodeURIComponent(state.selectedId) + '/claims', { method: 'POST', body: body });
      $('claimValue').value = '';
      $('claimBasis').value = '';
      await loadAll();
      showBanner(layer === 'confirmed' ? '已保存确定资料（主人确认会立即生效并锁定）' : '已保存认识条目', 'success');
    });
  }

  function handleAddress(ev) {
    if (ev) ev.preventDefault();
    var direct = $('addressDirect').value.trim();
    var intro = $('addressIntro').value.trim();
    var formal = $('addressFormal').checked;
    var basis = $('addressBasis').value.trim();
    doAction($('addressSubmit'), async function () {
      if (!direct && !intro) throw new Error('直接称呼与介绍用语至少填写一项');
      var body = {
        addressee: state.selectedId,
        direct: direct || null,
        intro: intro || null,
        formal: formal,
        layer: 'confirmed'
      };
      if (basis) body.basis = basis;
      await api('/api/social/address', { method: 'POST', body: body });
      await loadAll();
      showBanner('已保存称呼与介绍约定', 'success');
    });
  }

  function handleRelation(ev) {
    if (ev) ev.preventDefault();
    var fromId = $('relationFrom').value;
    var toId = $('relationTo').value;
    var kind = $('relationKind').value;
    var layer = $('relationLayer').value;
    var basis = $('relationBasis').value.trim();
    var confRaw = $('relationConfidence').value.trim();
    doAction($('relationSubmit'), async function () {
      if (!fromId || !toId) throw new Error('请选择关系的两端');
      if (fromId === toId) throw new Error('关系的两端不能相同');
      var body = { from_id: fromId, to_id: toId, kind: kind, layer: layer };
      if (basis) body.basis = basis;
      if (confRaw !== '') {
        var conf = Number(confRaw);
        if (isNaN(conf) || conf < 0 || conf > 1) throw new Error('置信必须是 0 到 1 之间的数字');
        body.confidence = conf;
      }
      await api('/api/social/relations', { method: 'POST', body: body });
      await loadAll();
      showBanner('已新增关系', 'success');
    });
  }

  function updateMergeSourceConstraints() {
    var target = $('mergeTarget').value;
    var boxes = $('mergeSources').querySelectorAll('input[type="checkbox"]');
    for (var i = 0; i < boxes.length; i++) {
      boxes[i].disabled = boxes[i].value === target;
      if (boxes[i].disabled) boxes[i].checked = false;
    }
  }

  function renderMergeOptions() {
    var srcBox = $('mergeSources');
    clear(srcBox);
    var targetSel = $('mergeTarget');
    clear(targetSel);
    var persons = (state.peopleData && state.peopleData.persons) || [];
    var active = persons.filter(function (p) { return p.status === 'active'; });
    active.forEach(function (p) {
      targetSel.appendChild(el('option', { value: p.id }, (p.display_name || p.id) + '（' + p.id + '）' + (p.is_owner ? ' · 主人' : '') + (p.provisional ? ' · 初识' : '')));
    });
    if (state.selectedId && active.some(function (p) { return p.id === state.selectedId; })) {
      targetSel.value = state.selectedId;
    }
    var sources = active.filter(function (p) { return !p.is_owner; });
    if (!sources.length) {
      srcBox.appendChild(el('span', { class: 'hint' }, '没有可作为源人物的活跃人物（主人不能作为合并源）。'));
    } else {
      sources.forEach(function (p) {
        var cb = el('input', { type: 'checkbox', value: p.id });
        var label = el('label', {}, cb, el('span', {}, (p.display_name || p.id) + '（' + p.id + '）'));
        srcBox.appendChild(label);
      });
    }
    updateMergeSourceConstraints();
  }

  function renderSplitOptions() {
    var sel = $('splitMergeSelect');
    clear(sel);
    sel.appendChild(el('option', { value: '' }, '— 从时间线选择 —'));
    var timeline = (state.detail && state.detail.timeline) || [];
    var merges = timeline.filter(function (e) { return e.kind === 'person.merged'; });
    merges.forEach(function (ev) {
      var ref = mergeRefOfEvent(ev);
      var p = ev.payload || {};
      var label = ref + ' · ' + fmtTime(ev.recorded_at) + ' · ' + (p.source_ids || []).map(nameOfId).join('、') + ' → ' + nameOfId(p.target_id);
      sel.appendChild(el('option', { value: ref }, label));
    });
    var current = $('splitMergeEventId').value;
    if (current) {
      var exists = false;
      for (var i = 0; i < sel.options.length; i++) if (sel.options[i].value === current) exists = true;
      if (exists) sel.value = current;
    }
  }

  function handleMerge(ev) {
    if (ev) ev.preventDefault();
    var boxes = $('mergeSources').querySelectorAll('input[type="checkbox"]:checked');
    var sourceIds = [];
    for (var i = 0; i < boxes.length; i++) sourceIds.push(boxes[i].value);
    var targetId = $('mergeTarget').value;
    var basis = $('mergeBasis').value.trim();
    doAction($('mergeSubmit'), async function () {
      if (!sourceIds.length) throw new Error('请至少选择一个源人物');
      if (!targetId) throw new Error('请选择目标人物');
      if (sourceIds.indexOf(targetId) !== -1) throw new Error('目标人物不能同时作为源人物');
      await api('/api/social/merge', { method: 'POST', body: { source_ids: sourceIds, target_id: targetId, basis: basis } });
      $('mergePanel').hidden = true;
      $('mergeBasis').value = '';
      await loadAll();
      showBanner('已合并人物；需要时可在“拆分”里撤销', 'success');
    });
  }

  function handleSplit(ev) {
    if (ev) ev.preventDefault();
    var ref = $('splitMergeEventId').value.trim();
    var reason = $('splitReason').value.trim();
    doAction($('splitSubmit'), async function () {
      if (!ref) throw new Error('请从时间线选择合并记录，或输入 merge_event_id');
      await api('/api/social/split', { method: 'POST', body: { merge_event_id: ref, reason: reason } });
      $('splitPanel').hidden = true;
      $('splitReason').value = '';
      await loadAll();
      showBanner('已撤销这次合并', 'success');
    });
  }

  function handleVoiceConsent(ev) {
    if (ev) ev.preventDefault();
    var status = $('voiceConsentStatus').value;
    var method = $('voiceConsentMethod').value;
    var scope = splitList($('voiceConsentScope').value.replace(/\s+/g, ','));
    doAction($('voiceConsentSubmit'), async function () {
      if (!state.selectedId) throw new Error('请先选择一个人物');
      await api('/api/social/voiceprints/consent', {
        method: 'POST',
        body: { person_id: state.selectedId, status: status, method: method, scope: scope }
      });
      await loadAll();
      showBanner('已登记同意记录', 'success');
    });
  }

  function handleVoiceSettings() {
    var enabled = $('voiceModeEnabled').checked;
    var text = $('voiceNoticeText').value.trim();
    doAction($('voiceSettingsSaveBtn'), async function () {
      if (!text) throw new Error('告知文本不能为空');
      var body = { enabled: enabled, notice_text: text };
      if (enabled) {
        var cur = (state.voiceOverall && state.voiceOverall.settings) || (state.voice && state.voice.settings) || {};
        var sc = Array.isArray(cur.scope) ? cur.scope.slice() : ['enroll', 'auto_update'];
        if (sc.indexOf('enroll') < 0) sc.push('enroll');
        if (!sc.length) sc.push('enroll');
        body.scope = sc;
      }
      await api('/api/social/voiceprints/settings', { method: 'POST', body: body });
      await loadAll();
      showBanner(enabled ? '已保存通话识人设置：已开启（通话中会告知参与者，参与者可拒绝）' : '已保存通话识人设置：默认关闭', 'success');
    });
  }

  function handleVoiceEnroll() {
    var file = $('voiceEnrollFile').files && $('voiceEnrollFile').files[0];
    var status = $('voiceEnrollStatus').value || 'confirmed';
    var channel = $('voiceEnrollChannel').value.trim() || 'default';
    var consentId = $('voiceConsentSelect').value || '';
    doAction($('voiceEnrollBtn'), async function () {
      if (!state.selectedId) throw new Error('请先选择一个人物');
      if (!file) throw new Error('请选择要登记的 WAV 文件');
      var audio = await readAudioFile(file);
      var body = { person_id: state.selectedId, audio: audio, status: status, channel: channel };
      if (consentId) body.consent_id = consentId;
      var res = await api('/api/social/voiceprints/enroll', { method: 'POST', body: body });
      $('voiceEnrollFile').value = '';
      await loadAll();
      var tmpl = res.template || res.result || {};
      showBanner('已登记声纹模板 ' + (tmpl.template_id || tmpl.id || '') + '（' + (status === 'acquaintance' ? '初识' : '已确认') + '）', 'success');
    });
  }

  function handleVoiceMatch() {
    var file = $('voiceMatchFile').files && $('voiceMatchFile').files[0];
    var channel = $('voiceMatchChannel').value.trim();
    doAction($('voiceMatchBtn'), async function () {
      if (!file) throw new Error('请选择要试认的 WAV 文件');
      var audio = await readAudioFile(file);
      var body = { audio: audio };
      if (channel) body.channel = channel;
      var res = await api('/api/social/voiceprints/match', { method: 'POST', body: body });
      state.matchResult = res.result || null;
      await loadAll();
      showBanner('试认完成：' + (state.matchResult ? decisionLabel(state.matchResult.decision) : '无结果'), 'success');
    });
  }

  function handleVoiceBind() {
    var templateId = $('voiceBindTemplate').value;
    var personId = $('voiceBindPerson').value;
    var basis = $('voiceBindBasis').value.trim();
    doAction($('voiceBindBtn'), async function () {
      if (!templateId) throw new Error('请选择要绑定的模板');
      if (!personId) throw new Error('请选择绑定到的人物');
      var body = { template_id: templateId, person_id: personId };
      if (basis) body.basis = basis;
      await api('/api/social/voiceprints/bind', { method: 'POST', body: body });
      $('voiceBindBasis').value = '';
      await loadAll();
      showBanner('已把模板绑定到 ' + nameOfId(personId), 'success');
    });
  }

  function handleVoiceReject() {
    var personId = $('voiceRejectPerson').value;
    var templateId = $('voiceRejectTemplate').value;
    var reason = $('voiceRejectReason').value.trim();
    doAction($('voiceRejectBtn'), async function () {
      if (!personId && !templateId) throw new Error('请选择候选人物或要隔离的模板');
      var body = {};
      if (templateId) body.template_id = templateId;
      if (personId) body.candidate_person_id = personId;
      if (reason) body.reason = reason;
      await api('/api/social/voiceprints/reject', { method: 'POST', body: body });
      $('voiceRejectReason').value = '';
      await loadAll();
      showBanner('已拒绝候选 / 隔离所选模板', 'success');
    });
  }

  function handleCalibAdd() {
    var personId = $('voiceCalibPerson').value;
    var input = $('voiceCalibFiles');
    var files = input.files;
    doAction($('voiceCalibAddBtn'), async function () {
      if (!personId) throw new Error('请选择样本所属人物');
      var list = [];
      for (var i = 0; i < (files ? files.length : 0); i++) list.push(files[i]);
      if (!list.length) throw new Error('请选择至少一个 WAV 样本文件');
      if (state.calibSamples.length + list.length > CALIB_MAX_SAMPLES) throw new Error('校准样本最多 ' + CALIB_MAX_SAMPLES + ' 份');
      list.forEach(function (file) { validateWavFile(file); });
      var incoming = list.map(function (file) {
        return { person_id: personId, name: file.name || 'sample.wav', audio: '',
          rawBytes: typeof file.size === 'number' ? file.size : 0, payloadBytes: 0 };
      });
      // 读取前先用原始大小预检总量，避免无谓读取/编码超限文件。
      assertCalibRawBudget(state.calibSamples.concat(incoming));
      for (var j = 0; j < list.length; j++) {
        var audio = await readAudioFile(list[j]);
        incoming[j].audio = audio;
        incoming[j].payloadBytes = audio.length;
        incoming[j].name = list[j].name || ('sample-' + (state.calibSamples.length + j + 1) + '.wav');
      }
      // 读取后按真实 data URL 负载 + JSON 字段 + 当前 provenance 估算请求体，再拦截一次。
      var candidate = state.calibSamples.concat(incoming);
      assertCalibBodyBudget(candidate, calibProvenanceValue());
      for (var k = 0; k < incoming.length; k++) state.calibSamples.push(incoming[k]);
      input.value = '';
      renderCalibSamples();
      showBanner('已加入 ' + list.length + ' 份校准样本（仅保存在当前浏览器内存中）', 'info');
    });
  }

  function handleCalibClear() {
    state.calibSamples = [];
    $('voiceCalibFiles').value = '';
    renderCalibSamples();
    showBanner('已清空校准样本列表', 'info');
  }

  function handleCalibSubmit() {
    doAction($('voiceCalibBtn'), async function () {
      var samples = state.calibSamples.slice();
      var provenance = calibProvenanceValue();
      if (!samples.length) throw new Error('请先加入校准样本');
      if (samples.length > CALIB_MAX_SAMPLES) throw new Error('校准样本最多 ' + CALIB_MAX_SAMPLES + ' 份');
      var distinct = {};
      samples.forEach(function (s) { distinct[s.person_id] = true; });
      if (Object.keys(distinct).length < 2) throw new Error('校准至少需要两个不同身份的样本');
      assertCalibBodyBudget(samples, provenance);
      var body = buildCalibBody(samples, provenance);
      var res = await api('/api/social/voiceprints/calibrate', { method: 'POST', body: body });
      state.calibSamples = [];
      $('voiceCalibFiles').value = '';
      await loadAll();
      var cal = res.calibration || {};
      showBanner('校准完成：阈值 ' + fmtScore(cal.threshold) + ' · 边距阈值 ' + fmtScore(cal.margin_threshold) +
        ' · 样本 ' + String(cal.sample_count || 0) + ' 份 / ' + String(cal.identity_count || 0) + ' 个身份 · 来源 ' + (cal.provenance || '—'), 'success');
    });
  }

  // ------------------------------------------------------------------ init
  function init() {
    $('refreshBtn').addEventListener('click', function () { loadAll(); });
    $('syncVoiceBtn').addEventListener('click', function () {
      doAction($('syncVoiceBtn'), async function () {
        var res = await api('/api/social/voiceprints/sync', { method: 'POST', body: {} });
        var processed = (res.result && typeof res.result.processed === 'number') ? res.result.processed : null;
        await loadAll();
        showBanner('声纹对账完成' + (processed !== null ? '：处理 ' + processed + ' 条账本事件' : ''), 'success');
      });
    });
    $('retryBtn').addEventListener('click', function () {
      var fn = state.lastAction;
      hideError();
      if (fn) fn(); else loadAll();
    });
    $('dismissErrorBtn').addEventListener('click', hideError);
    $('searchInput').addEventListener('input', function (e) {
      state.query = e.target.value || '';
      renderPersonList();
    });
    $('addPersonBtn').addEventListener('click', openAddModal);
    $('addPersonCancel').addEventListener('click', closeAddModal);
    $('addPersonForm').addEventListener('submit', handleAddPerson);
    $('addPersonModal').addEventListener('click', function (e) {
      if (e.target === $('addPersonModal')) closeAddModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('addPersonModal').hidden) closeAddModal();
    });

    $('editPersonBtn').addEventListener('click', function () {
      $('editPersonForm').hidden = !$('editPersonForm').hidden;
      if (!$('editPersonForm').hidden) $('editDisplayName').focus();
    });
    $('cancelEditPersonBtn').addEventListener('click', function () { $('editPersonForm').hidden = true; });
    $('editPersonForm').addEventListener('submit', handleEditPerson);

    $('archiveBtn').addEventListener('click', function () {
      doAction($('archiveBtn'), async function () {
        await api('/api/social/people/' + encodeURIComponent(state.selectedId) + '/archive', { method: 'POST', body: { reason: '' } });
        await loadAll();
        showBanner('已归档人物', 'success');
      });
    });
    $('restoreBtn').addEventListener('click', function () {
      doAction($('restoreBtn'), async function () {
        await api('/api/social/people/' + encodeURIComponent(state.selectedId) + '/restore', { method: 'POST', body: { reason: '' } });
        await loadAll();
        showBanner('已恢复人物', 'success');
      });
    });
    $('deletePersonBtn').addEventListener('click', function () {
      if (!state.selectedId) return;
      var ok = window.confirm('确定要隐私删除这个人物吗？\n\n此操作不可恢复：姓名、认识、称呼与关系将被清除，只留最小墓碑；该人物的声纹向量也会同步彻底删除。');
      if (!ok) return;
      doAction($('deletePersonBtn'), async function () {
        await api('/api/social/people/' + encodeURIComponent(state.selectedId) + '/delete', { method: 'POST', body: { reason: '' } });
        await loadAll();
        showBanner('已隐私删除人物；只保留最小墓碑，声纹已同步清理', 'success');
      });
    });

    $('mergeToggleBtn').addEventListener('click', function () {
      var panel = $('mergePanel');
      panel.hidden = !panel.hidden;
      if (!panel.hidden) { renderMergeOptions(); panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
    });
    $('mergeCancelBtn').addEventListener('click', function () { $('mergePanel').hidden = true; });
    $('mergeTarget').addEventListener('change', updateMergeSourceConstraints);
    $('mergeForm').addEventListener('submit', handleMerge);

    $('splitToggleBtn').addEventListener('click', function () {
      var panel = $('splitPanel');
      panel.hidden = !panel.hidden;
      if (!panel.hidden) { renderSplitOptions(); panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
    });
    $('splitCancelBtn').addEventListener('click', function () { $('splitPanel').hidden = true; });
    $('splitMergeSelect').addEventListener('change', function (e) {
      if (e.target.value) $('splitMergeEventId').value = e.target.value;
    });
    $('splitForm').addEventListener('submit', handleSplit);

    $('claimForm').addEventListener('submit', handleClaim);
    $('addressForm').addEventListener('submit', handleAddress);
    $('relationForm').addEventListener('submit', handleRelation);

    $('voiceUnbindBtn').addEventListener('click', function () {
      doAction($('voiceUnbindBtn'), async function () {
        if (!state.selectedId) throw new Error('请先选择一个人物');
        await api('/api/social/voiceprints/unbind', { method: 'POST', body: { person_id: state.selectedId } });
        await loadAll();
        showBanner('已解绑该人物的声音模板', 'success');
      });
    });
    $('voiceRevokeBtn').addEventListener('click', function () {
      var consentId = $('voiceConsentSelect').value;
      doAction($('voiceRevokeBtn'), async function () {
        if (!consentId) throw new Error('没有可撤销的同意记录');
        await api('/api/social/voiceprints/revoke', { method: 'POST', body: { consent_id: consentId } });
        await loadAll();
        showBanner('已撤销所选同意记录', 'success');
      });
    });
    $('voiceRollbackBtn').addEventListener('click', function () {
      var templateId = $('voiceRollbackTemplate').value;
      doAction($('voiceRollbackBtn'), async function () {
        if (!templateId) throw new Error('请选择要回滚的模板版本');
        await api('/api/social/voiceprints/rollback', { method: 'POST', body: { template_id: templateId } });
        await loadAll();
        showBanner('已回滚声纹模板版本', 'success');
      });
    });
    $('voiceDeleteBtn').addEventListener('click', function () {
      if (!state.selectedId) return;
      var ok = window.confirm('确定要彻底删除这个人物的全部声纹吗？\n\n此操作不可恢复：所有向量文件与同意记录会被删除，只留不含生物特征的墓碑。');
      if (!ok) return;
      doAction($('voiceDeleteBtn'), async function () {
        await api('/api/social/voiceprints/delete', { method: 'POST', body: { person_id: state.selectedId, reason: 'owner_ui' } });
        await loadAll();
        showBanner('已彻底删除该人物的声纹', 'success');
      });
    });
    $('voiceConsentForm').addEventListener('submit', handleVoiceConsent);
    $('voiceSettingsSaveBtn').addEventListener('click', handleVoiceSettings);
    $('voiceEnrollBtn').addEventListener('click', handleVoiceEnroll);
    $('voiceMatchBtn').addEventListener('click', handleVoiceMatch);
    $('voiceBindBtn').addEventListener('click', handleVoiceBind);
    $('voiceRejectBtn').addEventListener('click', handleVoiceReject);
    $('voiceCalibAddBtn').addEventListener('click', handleCalibAdd);
    $('voiceCalibClearBtn').addEventListener('click', handleCalibClear);
    $('voiceCalibBtn').addEventListener('click', handleCalibSubmit);
    $('voiceCalibProvenance').addEventListener('input', updateCalibButtons);
    ['voiceBindTemplate', 'voiceBindPerson', 'voiceRejectPerson', 'voiceRejectTemplate'].forEach(function (id) {
      $(id).addEventListener('change', updateVoiceActionButtons);
    });

    loadAll();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
