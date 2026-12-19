/** 暴露作用域解析：只依赖纯状态对象，便于矩阵单测。
 *  优先级：branch > talk > control > rational > bound > unbound。 */
export const EXPOSURE_SCOPES = Object.freeze(['unbound', 'bound', 'rational', 'control', 'talk', 'branch'])

export function exposureScopeFor(state) {
  const s = state && typeof state === 'object' ? state : {}
  if (s.branch) return 'branch'
  if (s.talk) return 'talk'
  if (s.control) return 'control'
  if (!s.sid && !s.bound) return 'unbound'
  if (s.bound && s.rational) return 'rational'
  if (s.bound) return 'bound'
  return 'unbound'
}

export function isAuxScope(scope) { return typeof scope === 'string' && (scope.startsWith('aux:') || scope.startsWith('tts:')) }
