/* TA表情导演 (moodface)
 *
 * 作用：轮询生命状态服务，按情绪层级把 Live2D 表情切换过去。
 * 页面只要做一件事：把 core 交给它 —— window.__companionRegisterCore(core)
 *
 * 依据：docs/research/2026-12-17-system-refactor.md §5.9「形象与表情」第 2/3 条、
 *       §8 S-33 与 §8.3 负控（错标 overrideEye=block 必须让眨眼断言变红）：
 *   - 删除原来的 600ms 周期清零定时器：不再每 600ms 把 PARAM_EXP2..8 清一遍；
 *   - 首选 core 的 beforeModelUpdate 钩子：在钩子里按「口型 → 表情 → 眨眼 → look」顺序写参数
 *     （FRAME_ORDER），每帧库覆盖参数的问题由钩子解决；
 *   - 钩子不可用（旧 core 没有 beforeModelUpdate / 注册 API）：只用静态表情——设置一次，
 *     不周期清写，也不回退 600ms 轮询；
 *   - override 语义：none 不抑制；block 用 1 - amount 乘法抑制（amount 默认 1）；
 *     blend 用 1 - amount（amount 默认 0.5）。
 *
 * 只动 PARAM_EXP2..PARAM_EXP8（表情层）以及钩子里的口型/眨眼/look 层，不碰：
 *   PARAM_EXP1  口型切换（怕影响说话）
 *   Paramcol_1/2/3  尾巴、耳朵、水印（这些是模型开关，不能被来回清）
 */
(() => {
  const FRAME_ORDER = ['mouth', 'expression', 'blink', 'look'];
  const EXPR_PARAMS = {
    exp02_three_mouth: { PARAM_EXP2: 1 },
    exp02_grit: { PARAM_EXP2: -1 },
    exp03_dark: { PARAM_EXP3: 1 },
    exp04_blush: { PARAM_EXP4: 1 },
    exp05_oo: { PARAM_EXP5: 1 },
    exp05_brackets: { PARAM_EXP5: -1 },
    exp06_xx: { PARAM_EXP6: 1 },
    exp07_drool: { PARAM_EXP7: 1 },
    exp08_omouth: { PARAM_EXP8: 1 },
    exp08_worry: { PARAM_EXP7: -1 },
    exp08_chestnut: { PARAM_EXP8: -1 },
  };
  const CLEAR_KEYS = ['PARAM_EXP2', 'PARAM_EXP3', 'PARAM_EXP4', 'PARAM_EXP5',
    'PARAM_EXP6', 'PARAM_EXP7', 'PARAM_EXP8'];

  // 各情绪下的"备选小表情"：状态没变时也偶尔换个脸，别一直挂着同一张
  const VIVID_POOLS = {
    happy: ['exp05_brackets', 'exp04_blush', 'exp08_omouth', 'exp02_three_mouth'],
    calm: ['', 'exp05_brackets', 'exp04_blush', 'exp08_omouth', 'exp08_chestnut', 'exp05_oo', 'exp02_three_mouth'],
    low: ['exp08_worry', 'exp08_chestnut', 'exp05_oo', ''],
    sad: ['exp06_xx', 'exp08_worry', ''],
    sleepy: ['exp05_oo', '', 'exp08_omouth'],
  };
  const VIVID_ENABLED = new URLSearchParams(location.search).get('vivid') !== '0';

  // 表情 override 声明（M4-5 F-4；与 src/presence/expression.js 的 EXPRESSION_PRESETS 对齐）。
  // 历史 exp* 只写 PARAM_EXP2..8，不占口型/眼/视线通道，所以默认 none；
  // 下面按共享模块的情绪 preset 同步 overrideMouth/overrideEye/overrideLook（sad/low/sleepy/tired
  // 的 overrideLook=blend；overrideEye 全部 none——S-33 负控：错标 block 必须让眨眼断言变红）。
  // 本页是静态部署的经典脚本，不直接 ESM import；若共享模块更新 preset，请同步此表。
  const EXPR_OVERRIDES = Object.create(null);
  EXPR_OVERRIDES.neutral = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.calm = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.happy = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.sad = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  EXPR_OVERRIDES.low = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  EXPR_OVERRIDES.sleepy = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  EXPR_OVERRIDES.tired = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  EXPR_OVERRIDES.excited = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  // 真实 /api/mood 的 expression 是 exp* 表情名（不是情绪名）；逐项给出与上面共享情绪 preset 的对应：
  //   exp05_oo（困/累）→ sleepy/tired：look=blend；
  //   exp06_xx（想哭/哭）→ sad：look=blend；
  //   exp08_worry（低落/委屈/焦虑/担心）→ low/sad：look=blend；
  //   exp08_chestnut（lonely/嘟嘴，VIVID_POOLS.low）→ low：look=blend；
  //   其余 exp* 属于开心/兴奋/生气/饿渴等，共享 preset 未声明受限层 → 全部 none。
  // overrideEye 一律 none（S-33 负控：错标 block 必须让眨眼断言变红）。
  EXPR_OVERRIDES.exp01_mouth = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp02_three_mouth = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp02_grit = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp03_dark = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp04_blush = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp05_oo = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  EXPR_OVERRIDES.exp05_brackets = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp06_xx = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  EXPR_OVERRIDES.exp07_drool = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp08_omouth = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'none' });
  EXPR_OVERRIDES.exp08_worry = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  EXPR_OVERRIDES.exp08_chestnut = Object.freeze({ overrideMouth: 'none', overrideEye: 'none', overrideLook: 'blend' });
  function resolveOverride(name) {
    const raw = EXPR_OVERRIDES[name] || {};
    const pick = (v) => (v === 'block' || v === 'blend' ? v : 'none');
    const amountRaw = raw.amount == null ? NaN : Number(raw.amount);
    return {
      mouth: pick(raw.overrideMouth),
      eye: pick(raw.overrideEye),
      look: pick(raw.overrideLook),
      amount: Number.isFinite(amountRaw) ? Math.max(0, Math.min(1, amountRaw)) : null,
    };
  }
  function suppressScale(mode, amount, defaultAmount) {
    if (mode === 'block') return Math.max(0, 1 - (amount == null ? 1 : amount));
    if (mode === 'blend') return Math.max(0, 1 - (amount == null ? defaultAmount : amount));
    return 1;
  }

  function poolFor(s) {
    // 困的时候只给"困"的小表情，别在夜里突然笑成花
    if (s && typeof s.energy === 'number' && s.energy <= 0.45) {
      return VIVID_POOLS.sleepy;
    }
    const level = (s && s.emotion_level) || '平静';
    if (level === '幸福峰值' || level === '开心') return VIVID_POOLS.happy;
    if (level === '低落') return VIVID_POOLS.low;
    if (level === '想哭低谷') return VIVID_POOLS.sad;
    return VIVID_POOLS.calm;
  }

  let flashTimer = null;
  let holdTimer = null;
  let core = null;
  let current = '';
  let want = '';
  let hookMode = false;

  // 短暂闪一个表情（说完一句话的语义反应），之后自动回到当前状态
  window.__companionFlashExpression = (name, ms) => {
    if (!name || window.__companionLockExpression) return;
    const back = want;
    want = name;
    paint(want);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      want = back;
      paint(back);
    }, ms || 1600);
  };

  // 情绪强度：只有真的起伏大了才允许换脸，平时保持平静
  function intensityOf(s) {
    if (!s) return 0;
    const v = Math.abs(s.valence || 0);
    const happy = s.happiness || 0;
    const sad = s.sadness || 0;
    const tired = Math.max(0, 0.55 - (s.energy || 0.6)) / 0.55;
    return Math.max(v, happy * 0.95, sad);
  }
  const VIVID_MIN_INTENSITY = 0.34;

  // 听命令：保持某个表情 N 秒（这段时间不被情绪/活泼模式覆盖），然后自动回到真实情绪
  window.__companionShowExpression = (name, ms) => {
    clearTimeout(holdTimer);
    window.__companionLockExpression = true;
    want = name || '';
    paint(want);
    holdTimer = setTimeout(() => {
      window.__companionLockExpression = false;
      current = null;      // 强制下一轮按真实情绪重新上色（不然会卡在命令表情上）
      tick();
    }, ms || 8000);
  };

  function maybeVivid() {
    if (!VIVID_ENABLED) return;
    if (window.__companionLockExpression) return;
    if (document.hidden) return;
    if (window.__companionSpeaking) return;   // 说话时不换，免得跟口型打架
    const s = window.__companionMood || {};
    // 2026-11-10：情绪已经有专属脸了，别让随机小表情把它盖掉（平静才活泼）
    const lv = String(s.emotion_level || "平静");
    if (lv !== "平静" && lv !== "") return;
    if (intensityOf(s) < VIVID_MIN_INTENSITY) return;   // 情绪不够强烈就老实待着
    const pool = poolFor(s);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick === want) return;
    window.__companionFlashExpression(pick, 1400 + Math.random() * 1600);
  }

  function scheduleVivid() {
    setTimeout(() => {
      maybeVivid();
      scheduleVivid();
    }, 7000 + Math.random() * 9000);
  }

  function writeParam(key, value) {
    try { core.setParameterValueById(key, value); } catch (e) {}
  }

  // 表情层：清掉 PARAM_EXP2..8 再写当前表情的 PARAM_EXP*（与旧 paint 同语义）
  function writeExpression(name) {
    for (const key of CLEAR_KEYS) writeParam(key, 0);
    const params = EXPR_PARAMS[name];
    if (params) {
      for (const [key, value] of Object.entries(params)) writeParam(key, value);
    }
  }

  // 1) 口型层：优先用外部口型开合度（与播放时钟同源），否则沿用现有 __companionLevel
  function writeMouth(name) {
    let open = 0;
    if (typeof window.__companionMouthOpen === 'number' && Number.isFinite(window.__companionMouthOpen)) {
      open = Math.max(0, Math.min(1, window.__companionMouthOpen));
    } else {
      const level = Number(window.__companionLevel || 0);
      open = Number.isFinite(level) ? Math.max(0, Math.min(0.9, level * 2.2)) : 0;
    }
    const ov = resolveOverride(name);
    writeParam('ParamMouthOpenY', open * suppressScale(ov.mouth, ov.amount, 0.5));
  }

  // 2) 表情层：见 writeExpression（实际调用顺序由 FRAME_ORDER 保证）
  // 3) 眨眼层：确定性周期眨眼（4.6s 一次，约 180ms 闭合）
  function nowMs() {
    try {
      return (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now() : Date.now();
    } catch (e) { return Date.now(); }
  }
  function blinkClosureAt(ms) {
    const period = 4600;
    const closeMs = 180;
    const phase = ((ms % period) + period) % period;
    if (phase >= closeMs) return 0;
    const x = phase / closeMs;
    return x < 0.35 ? x / 0.35 : (1 - x) / 0.65;
  }
  function writeBlink(name) {
    const ov = resolveOverride(name);
    if (ov.eye === 'block') return;   // 抑制眨眼层：不覆盖表情/动作的眼睛
    const closure = blinkClosureAt(nowMs()) * suppressScale(ov.eye, ov.amount, 0.5);
    const open = Math.max(0.06, 1 - closure * 0.94);
    writeParam('ParamEyeLOpen', open);
    writeParam('ParamEyeROpen', open);
  }

  // 4) look 层：只写外部显式提供的 look 参数（不与 live2d.js 的鼠标/人脸视线仲裁抢参数）
  function writeLook(name) {
    const src = window.__companionLookParams;
    if (!src || typeof src !== 'object') return;
    const ov = resolveOverride(name);
    const scale = suppressScale(ov.look, ov.amount, 0.5);
    for (const [key, value] of Object.entries(src)) {
      const n = Number(value);
      if (Number.isFinite(n)) writeParam(key, n * scale);
    }
  }

  const FRAME_WRITERS = { mouth: writeMouth, expression: writeExpression, blink: writeBlink, look: writeLook };
  function applyFrame(name) {
    if (!core) return;
    const resolved = name == null ? want : name;
    for (const frame of FRAME_ORDER) {
      try { FRAME_WRITERS[frame](resolved); } catch (e) {}
    }
  }

  // 钩子不可用时的静态回退：只设置一次表情，不周期清写
  function paintStatic(name) {
    if (!core) return;
    writeExpression(name);
  }
  function paint(name) {
    if (!core) return;
    if (hookMode) applyFrame(name);
    else paintStatic(name);
  }

  // 找 core 提供的 beforeModelUpdate 注册入口：显式注册 API / core.beforeModelUpdate /
  // EventEmitter(.on) / 带 internalModel 的包装对象。找不到返回 false（走静态回退）。
  function tryAttachHook(c, fn) {
    if (!c) return false;
    const call = (owner, method) => {
      try {
        if (typeof method !== 'function') return false;
        const r = method.call(owner, fn);
        return r !== false;
      } catch (e) { return false; }
    };
    for (const api of ['registerBeforeModelUpdate', 'onBeforeModelUpdate', 'addBeforeModelUpdateListener']) {
      if (typeof c[api] === 'function' && call(c, c[api])) return true;
    }
    const b = c.beforeModelUpdate;
    if (typeof b === 'function') {
      if (call(c, b)) return true;
    } else if (b && typeof b === 'object') {
      for (const api of ['register', 'add', 'on', 'subscribe', 'addEventListener']) {
        if (typeof b[api] === 'function' && call(b, b[api])) return true;
      }
    }
    if (typeof c.on === 'function' && call(c, () => c.on('beforeModelUpdate', fn))) return true;
    if (typeof c.addEventListener === 'function' && call(c, () => c.addEventListener('beforeModelUpdate', fn))) return true;
    const im = c.internalModel || (c.model && c.model.internalModel);
    if (im && im !== c) {
      if (typeof im.on === 'function' && call(im, () => im.on('beforeModelUpdate', fn))) return true;
      if (typeof im.addEventListener === 'function' && call(im, () => im.addEventListener('beforeModelUpdate', fn))) return true;
      if (typeof im.beforeModelUpdate === 'function' && call(im, im.beforeModelUpdate)) return true;
    }
    return false;
  }

  window.__companionRegisterCore = (c) => {
    core = c;
    hookMode = false;
    let hooked = false;
    if (c) {
      hooked = tryAttachHook(c, () => {
        try { applyFrame(want); } catch (e) {}
      });
    }
    hookMode = hooked;
    window.__companionMoodfaceMode = hooked ? 'hook' : 'static';
    if (hooked) applyFrame(want);
    else paintStatic(want);
  };
  window.__companionSetExpression = (name) => {
    want = name || '';
    paint(want);
    return want;
  };
  window.__companionExpression = () => want;

  const CANDIDATES = location.port === '8005'
    ? ['/api/state']
    : ['/api/mood', `http://${location.hostname || '127.0.0.1'}:8005/api/state`];
  let apiIndex = 0;

  // 视频通话页要看"实时"，2 秒一次；其他页面 5 秒够用
  const IN_CALL = ['8003', '8004'].includes(location.port);
  const POLL_MS = IN_CALL ? 2000 : 5000;

  async function tick() {
    if (window.__companionLockExpression) return;  // 手动切表情时不被自动覆盖
    try {
      const res = await fetch(CANDIDATES[apiIndex], { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status);
      const s = await res.json();
      if (typeof s.expression !== 'string') throw new Error('no expression field');
      window.__companionMood = s;
      if (s.expression !== current) {
        // 2026-11-10：阈值调低后容易在两档之间来回跳，加 2.5 秒防抖
        if (window.__lastFaceAt && Date.now() - window.__lastFaceAt < 2500 && current) return;
        window.__lastFaceAt = Date.now();
        current = s.expression;
        want = current;
        paint(want);
        console.log('[moodface]', want || 'neutral', '·', s.expression_reason || '');
      }
    } catch (e) {
      // 换下一个地址试（手机走 8003 的 /api/mood 代理，PC 直连 8005）
      apiIndex = (apiIndex + 1) % CANDIDATES.length;
    }
  }

  // 让她说完一句话就立刻换表情，不用等下一次轮询
  window.__companionRefreshMood = tick;

  setTimeout(tick, 1200);
  setInterval(tick, POLL_MS);
  if (VIVID_ENABLED) scheduleVivid();
  console.log('[moodface] ready · ' + POLL_MS + 'ms' + (VIVID_ENABLED ? ' · 活泼模式' : ''));
})();
