/** 插话闸门规则层（M1-1；设计 §5.3、interjection §4.3.1/§4.3.2）：纯函数、0 依赖、无副作用、不接线。
 *
 * 顺序即优先级，命中即返回；未命中返回 null（交模型层，§5.3「规则层只负责最常见的 60%」）。
 *   R1 纯语气词/确认词（≤4 字白名单）→ backchannel
 *   R2 整句停词短语（仅精确短语，可带句末语气词；有补语不算）→ stop（L3）
 *   R3 任务实体/指代 + digest 关键词（CJK bigram / ASCII ≥2 字符）→ work
 *      （streaming 且 toolRunning === false → L2，否则 L1）
 *   R4 第一人称陈述且无任务实体 → note（疑问/号召不算）
 *   R5 talk/newtask 一律不判（交模型层）：寒暄误判的代价高于规则层那点延迟收益
 *
 * 刻意不做：不判 talk、不产出 newtask、不读时钟/会话/宿主、不写日志（why 由调用方记）。
 * 反例边界（§4.3.1）：
 *   - 「别用 A，用 B」是否定式约束不是 stop；「别急/别客气/取消订单」等带补语的短句也不是 stop。
 *   - 「以后别用那个库」含「以后/别/那个」且命中 digest → 必须先走 R3（优先于 R4）。
 *   - 「取消那个文件」有补语不是 stop；以「取消」开头且有补语时跳过 R3 交模型，避免被吸成 work。
 * duringPlayback 保留在入参里供 admission/播放仲裁使用，规则层不读它：
 * 否则 R1–R4 的判定会随播放状态漂移，同一句话的判定不稳定。
 */

/** 确认词白名单（去空白/标点后整句比对，长度上限 4 字）。OK/ok 是同一词，比对时统一小写。 */
export const BACKCHANNEL_WORDS = Object.freeze(['嗯', '对', '好', '行', '是', '哦', '啊', '哈', '好嘞', '嗯嗯', '对对', '好的', '行的', 'OK', 'ok'])

/** 停词短语（§5.3 ②）：整句归一化后必须精确命中；允许句末语气词（「停吧」「取消了吧」）。有补语一律不算。 */
export const STOP_WORDS = Object.freeze(['停', '停下', '停一下', '停手', '停住', '别做了', '不用了', '不要了', '取消', '取消掉', '算了', 'stop'])

/** 规则表：id + 说明，供日志/测试引用。output 为 null 表示「不判、交模型层」。 */
export const RULES = Object.freeze([
  { id: 'R1', name: 'backchannel', output: 'backchannel', note: '去空白/标点后 ≤4 字且命中白名单' },
  { id: 'R2', name: 'stop', output: 'stop', note: '整句为停词短语（可带句末语气词），有补语不算' },
  { id: 'R3', name: 'work', output: 'work', note: '任务实体或指代 + digest 关键词（bigram/≥2 字符）命中' },
  { id: 'R4', name: 'note', output: 'note', note: '第一人称陈述且无任务实体（疑问/号召交模型）' },
  { id: 'R5', name: 'talk', output: null, note: '寒暄/无关不判，交模型层（规则层直接判 talk 会误杀）' },
].map(Object.freeze))

const MAX_BACKCHANNEL_CHARS = 4
const MAX_WHY_CHARS = 12

// why 只进日志/SSE，不参与判定：固定短语，绝不拼接用户原文（≤12 字，防泄漏）。
const WHY = { backchannel: '确认词', stop: '句首停词', work: '实体+digest', note: '偏好自述' }

// 空白 + 中英文标点，全部按「分隔符」处理：squash 删掉，digest 词匹配换空格。
const PUNCT_SRC = '[\\s\\u00b7\\u2010-\\u201f\\u2026\\u3000-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65!-\\/:-@\\[-`{-~]'
const PUNCT_RE = new RegExp(PUNCT_SRC, 'g')

// 任务实体/指代（§5.3 ③）：强实体是清晰的指代/任务词；弱实体是单字动词/介词，
// 单独出现太泛（「这个下载速度好慢」「我刚才看了一下手机」），必须同时有 ≥2 个 digest 关键词命中。
const STRONG_ENTITIES = ['这个', '那个', '刚才', '上面', '继续', '改成', '换成', '别', '以后']
const WEAK_ENTITIES = ['用', '把', '看', '删', '存']

// 停词短语后可跟的句末语气词（「停吧」「取消了吧」）；只做尾部剥离，不接受中间/任意补语。
const PARTICLES = new Set('了吧啊呀呢嘛哦诶哎额嗯啦哈嘞喔噢哟咯呗罢么'.split(''))

// 自述谓词（§5.3 ④ / M-3）：第一人称 + 陈述谓词才算 note；疑问/号召另由 QUESTION_MARKERS / EXHORT_MARKERS 排除。
const NOTE_PREFIXES = ['记住', '我']
const NOTE_PREDICATES = ['喜欢', '讨厌', '过敏', '偏好', '一般', '平时', '习惯', '爱吃', '不吃', '记住', '害怕', '受不了', '以后不要', '有', '是']
const QUESTION_MARKERS = ['吗', '呢', '？', '?', '为什么', '怎么办', '怎么', '什么', '哪', '谁', '几', '多少', '是不是', '能不能', '可不可以', '好不好', '行不行', '对不对', '想知道', '想了解', '请问', '干嘛']
const EXHORT_MARKERS = ['吧', '呗', '赶紧', '一起', '开始', '走吧', '来吧']

// digest 关键词里过滤掉的高频虚字：CJK 用 bigram，只有两个字都是虚字时才丢弃（「一下/正在/在读/好看」被过滤，
// 「脚本/文件/目录/命令」保留）；单字永不作为关键词。ASCII 词要求 ≥2 字符（a/b 单字母不算命中）。
const DIGEST_STOP_CHARS = new Set(('的了是在我你他她它这那个一和与就也都很有没把被从到对为以及吗呢吧啊呀么之其会要能还只更最先后上中里用来别看删存改换做说给让再又才并且但因为所以如果然后可以没有不要这个成于样种些该等下读正本版时点好想知道得话天人大小多少去').split(''))

const CJK_RUN_RE = /[\u4e00-\u9fff]+/g
const ASCII_RUN_RE = /[a-z0-9]+/gi
const NON_ALNUM_RE = /[^a-z0-9]+/g

/** 去掉空白/标点与大小写差异，只留内容字符（R1 长度、R2 整句匹配、实体/关键词匹配都以它为准）。 */
function squash(text) {
  return String(text).replace(PUNCT_RE, '')
}

function lowerFlat(text) {
  return squash(text).toLowerCase()
}

/** digest 关键词：CJK 连续两字 bigram（双双虚字丢弃），ASCII 词 ≥2 字符（小写）。 */
function digestTokens(digest) {
  const d = typeof digest === 'string' ? { task: digest } : digest && typeof digest === 'object' ? digest : {}
  const task = typeof d.task === 'string' ? d.task : ''
  const last = typeof d.last === 'string' ? d.last : ''
  const bigrams = new Set()
  const words = new Set()
  for (const src of [task, last]) {
    for (const run of src.match(ASCII_RUN_RE) || []) if (run.length >= 2) words.add(run.toLowerCase())
    for (const run of src.match(CJK_RUN_RE) || []) {
      const chars = Array.from(run)
      for (let i = 0; i + 1 < chars.length; i++) {
        const a = chars[i]
        const b = chars[i + 1]
        if (DIGEST_STOP_CHARS.has(a) && DIGEST_STOP_CHARS.has(b)) continue
        bigrams.add(a + b)
      }
    }
  }
  return { bigrams: Array.from(bigrams), words: Array.from(words) }
}

/** digest 命中数（去重后的关键词个数）。ASCII 按词边界匹配，CJK bigram 按子串匹配。 */
function digestHits(text, digest) {
  const tokens = digestTokens(digest)
  const squashed = squash(text)
  const padded = ' ' + String(text).toLowerCase().replace(NON_ALNUM_RE, ' ') + ' '
  let hits = 0
  for (const b of tokens.bigrams) if (squashed.indexOf(b) >= 0) hits++
  for (const w of tokens.words) if (padded.indexOf(' ' + w + ' ') >= 0) hits++
  return hits
}

function entityInfo(squashed) {
  let strong = false
  let weak = false
  for (const w of STRONG_ENTITIES) if (squashed.indexOf(w) >= 0) strong = true
  for (const w of WEAK_ENTITIES) if (squashed.indexOf(w) >= 0) weak = true
  return { strong, weak, any: strong || weak }
}

function hasEntity(squashed) {
  return entityInfo(squashed).any
}

/** 去掉最外层一个句末语气词（只剥尾部 1 个；末字不是语气词则原样返回）。 */
function stripOneTrailingParticle(flat) {
  if (!flat) return flat
  const chars = Array.from(flat)
  if (!PARTICLES.has(chars[chars.length - 1])) return flat
  chars.pop()
  return chars.join('')
}

/** R1：整句就是确认词（≤4 字）。「嗯，等一下」超长度且不在白名单 → 不命中。 */
function ruleBackchannel(text) {
  const flat = lowerFlat(text)
  if (!flat || flat.length > MAX_BACKCHANNEL_CHARS) return null
  if (BACKCHANNEL_WORDS.indexOf(flat) < 0) return null
  return { route: 'backchannel', confidence: 1, source: 'rule', why: WHY.backchannel }
}

/** R2：整句停词短语（可带句末语气词），有补语一律不判 stop（L3 代价最高）。
 *  语气词只在句末、且逐层比对（「算了吧」剥 1 层后命中「算了」）；不做「停词 + 剩余 ≤2 字」的宽松判据，
 *  别急/别客气/取消订单/取消一下 等一律交模型层。 */
function ruleStop(text) {
  const flat = lowerFlat(text)
  if (!flat) return null
  // N-1：每剥一层都比对一次（剥 0/1/2 层），命中即停。
  // 先剥到底再比会让「算了吧 → 算」「不用了吧 → 不用」漏判；逐层比则在「算了 / 不用了」这一层命中。
  let core = flat
  if (STOP_WORDS.indexOf(core) >= 0) return stopVerdict()
  for (let i = 0; i < 2; i++) {
    const next = stripOneTrailingParticle(core)
    if (next === core) break
    core = next
    if (STOP_WORDS.indexOf(core) >= 0) return stopVerdict()
  }
  return null
}

function stopVerdict() {
  return { route: 'stop', confidence: 1, source: 'rule', level: 'L3', why: WHY.stop }
}

/** R3：任务实体/指代 + digest 关键词命中才判 work。
 *  强实体（这个/那个/刚才/继续/别/以后…）需 ≥1 个关键词；弱实体（用/把/看/删/存）需 ≥2 个。
 *  L2 只在 streaming 且 toolRunning 显式为 false 时给；缺省/未知按有工具保守给 L1。 */
function ruleWork(input, squashed) {
  const ent = entityInfo(squashed)
  if (!ent.any) return null
  const hits = digestHits(input.text, input.digest)
  if (hits < 1) return null
  if (!ent.strong && hits < 2) return null
  const level = input.workPhase === 'streaming' && input.toolRunning === false ? 'L2' : 'L1'
  return { route: 'work', confidence: 1, source: 'rule', level, why: WHY.work }
}

/** R4：第一人称陈述（我/我们 或 记住 开头）+ 无任务实体；疑问句、号召句一律交模型。
 *  「我该怎么办呢」「我们开始吧」「我想知道…」不判 note。 */
function ruleNote(squashed, text) {
  let prefixed = false
  for (const p of NOTE_PREFIXES) { if (squashed.startsWith(p)) { prefixed = true; break } }
  if (!prefixed) return null
  if (hasEntity(squashed)) return null
  for (const m of QUESTION_MARKERS) if (text.indexOf(m) >= 0 || squashed.indexOf(m) >= 0) return null
  for (const m of EXHORT_MARKERS) if (squashed.indexOf(m) >= 0) return null
  if (squashed.startsWith('记住')) {
    if (squashed.length <= 2) return null
    return { route: 'note', confidence: 1, source: 'rule', why: WHY.note }
  }
  let declarative = /[了过]/.test(squashed)
  if (!declarative) {
    for (const p of NOTE_PREDICATES) { if (squashed.indexOf(p) >= 0) { declarative = true; break } }
  }
  if (!declarative) return null
  return { route: 'note', confidence: 1, source: 'rule', why: WHY.note }
}

/** 附加 RouteResult 的必填 latencyMs（§3.4）：有限数值透传，缺省/非法回 0。 */
function withLatency(verdict, input) {
  if (!verdict) return null
  return Object.assign({}, verdict, { latencyMs: Number.isFinite(input.latencyMs) ? input.latencyMs : 0 })
}

/** 规则层入口：纯函数。input = { text, digest, workPhase, toolRunning, duringPlayback, latencyMs? }。
 *  返回 null（未命中，交模型）或 RouteResult 形状 { route, confidence: 1, source: 'rule', level?, why, latencyMs }。
 *  刻意不做：不修改 input、不读外部状态、不打点；同一输入永远同一输出。
 */
export function classifyByRules(input) {
  const it = input && typeof input === 'object' ? input : {}
  const text = typeof it.text === 'string' ? it.text : ''
  const flat = squash(text)
  if (!flat) return null
  const r1 = ruleBackchannel(text)
  if (r1) return withLatency(r1, it)
  const r2 = ruleStop(text)
  if (r2) return withLatency(r2, it)
  // M-2：「取消…」有补语时不是 stop，也不许被 R3 吸成 work（交模型层）。
  if (flat.startsWith('取消')) return null
  const r3 = ruleWork(it, flat)
  if (r3) return withLatency(r3, it)
  const r4 = ruleNote(flat, text)
  if (r4) return withLatency(r4, it)
  return null
}

export { MAX_WHY_CHARS }
