import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ease, sampleKeys } from '../src/live2d-motion.js'
import { ease as coreEase, sampleKeys as coreSampleKeys } from '../src/live2d-sampling-core.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')

test('共享采样核心：live2d-motion 的 ease/sampleKeys 与 core 为同一函数绑定', () => {
  assert.equal(ease, coreEase)
  assert.equal(sampleKeys, coreSampleKeys)
  assert.equal(ease('unknown-easing', 0.5), 0.5, '未知 easing 退化为 linear')
  assert.equal(ease('easeOutCubic', 0.5), 0.875)
  assert.equal(ease('linear', 2), 1, 't 夹紧到 [0,1]')
  assert.equal(sampleKeys([[0, 0], [1, 1]], 0.5, [{ easeIn: (t) => t * t }]), 0.5, 'easingTable 函数可被解析')
  assert.equal(sampleKeys([[0, 0, 'linear'], [1, 1]], 2), 1, 't 超界夹紧到末尾值')
  assert.equal(sampleKeys([], 0.5), 0)
})

test('单源约束：客户端不再保留第二份 clip 采样/缓动实现，而是调用注入的共享 API', () => {
  const client = fs.readFileSync(path.join(plugin, 'src', 'client.js'), 'utf8')
  assert.ok(client.includes('window.__LYSMOR_SHARED_SAMPLING__'), 'client 必须读取共享采样挂载')
  assert.ok(client.includes("__shared.ease(name, t)"))
  assert.ok(client.includes("__shared.sampleKeys(keys, t)"))
  const start = client.indexOf('  function live2dClipEase(name, t) {')
  const end = client.indexOf('  function live2dClipRange(', start)
  const block = client.slice(start, end)
  assert.equal(block.includes('easeOutCubic'), false, 'client clip 块不得再有本地 easing 分支')
  const motion = fs.readFileSync(path.join(plugin, 'src', 'live2d-motion.js'), 'utf8')
  assert.ok(motion.includes("from './live2d-sampling-core.js'"))
  assert.equal(/export function ease\s*\(/.test(motion), false, 'motion 不得再保留第二份 ease 实现')
  assert.equal(/export function sampleKeys\s*\(/.test(motion), false, 'motion 不得再保留第二份 sampleKeys 实现')
  const build = fs.readFileSync(path.join(plugin, 'build.mjs'), 'utf8')
  assert.ok(build.includes('live2d-sampling-core.js') && build.includes("window.__LYSMOR_SHARED_SAMPLING__"), 'build 必须注入共享源码')
  const built = fs.readFileSync(path.join(plugin, 'lib', 'client.js'), 'utf8')
  assert.ok(built.includes('__LYSMOR_SHARED_SAMPLING__'), 'lib/client.js 必须带注入后的共享采样')
})


test('legacy live2dEase 也委托共享 core；live2dSample 明确保留为旧预设参数域', () => {
  const client = fs.readFileSync(path.join(plugin, 'src', 'client.js'), 'utf8')
  const start = client.indexOf('  function live2dEase(name, t) {')
  const end = client.indexOf('  function live2dCoreModel(model) {', start)
  assert.ok(start >= 0 && end > start)
  const block = client.slice(start, end)
  assert.ok(block.includes('__shared.ease(name, t)'))
  assert.equal(block.includes('easeInOut'), false, 'legacy anim easing 不得保留本地分支')
  assert.ok(client.includes('参数域为角度/参数原值（可超出 [-1,1]）'), 'live2dSample 的旧参数域残余必须显式标注')
})
