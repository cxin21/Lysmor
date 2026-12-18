/** M7 Stage 3 Python 侧车自动化回归（S3-03 413 稳定、S3-06 host 校验、S3-07/08 契约）。
 * 找不到 Python（本机默认 Python311，其次 py -3.11 / python3 / python）时整组 skip，不失败。
 * 不依赖模型/onnxruntime/librosa：只验证缺依赖优雅降级与 HTTP 协议契约。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '..', '..', '..')
const SCRIPT = path.join(ROOT, 'code', 'lab', 'voice', 'speaker_service.py')

function findPython() {
  const explicit = 'C:/Users/Administrator/AppData/Local/Programs/Python/Python311/python.exe'
  if (fs.existsSync(explicit)) return { cmd: explicit, args: [] }
  for (const spec of [{ cmd: 'py', args: ['-3.11'] }, { cmd: 'py', args: ['-3'] }, { cmd: 'python3', args: [] }, { cmd: 'python', args: [] }]) {
    try {
      const r = spawnSync(spec.cmd, [...spec.args, '--version'], { encoding: 'utf8', timeout: 3000, windowsHide: true })
      if (r.status === 0) return spec
    } catch { /* try next */ }
  }
  return null
}

function wavB64() {
  const buf = Buffer.alloc(44)
  buf.write('RIFF', 0, 'latin1')
  buf.writeUInt32LE(36, 4)
  buf.write('WAVE', 8, 'latin1')
  buf.write('fmt ', 12, 'latin1')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16000, 24)
  buf.writeUInt32LE(32000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'latin1')
  buf.writeUInt32LE(0, 40)
  return buf.toString('base64')
}

function startSidecar(py, extraArgs = []) {
  const child = spawn(py.cmd, [...py.args, SCRIPT, '--host', '127.0.0.1', '--port', '0', ...extraArgs], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => { out += String(d) })
  child.stderr.on('data', (d) => { err += String(d) })
  const portP = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sidecar start timeout; stdout=' + out + ' stderr=' + err)), 5000)
    const check = () => {
      const m = out.match(/listening on http:\/\/[^\s:]+:(\d+)/)
      if (m) { clearTimeout(timer); resolve(Number(m[1])) }
    }
    child.stdout.on('data', check)
    child.once('exit', (code) => {
      if (!/listening on/.test(out)) { clearTimeout(timer); reject(new Error('sidecar exited ' + code + '; stderr=' + err)) }
    })
    check()
  })
  return { child, portP, out: () => out, err: () => err }
}

async function stopSidecar(child) {
  const isExited = () => !child || child.exitCode !== null || child.signalCode !== null
  if (isExited()) return
  await new Promise((resolve) => {
    let done = false
    const fin = () => { if (done) return; done = true; resolve() }
    child.once('exit', fin)
    try { child.kill() } catch { fin() }
    setTimeout(() => { try { if (!isExited()) child.kill('SIGKILL') } catch { /* ignore */ } }, 1200)
    setTimeout(fin, 2500)
  })
}

async function pollHealth(base) {
  const t0 = Date.now()
  let lastErr = ''
  while (Date.now() - t0 < 4000) {
    try {
      const r = await fetch(base + '/health')
      if (r.status === 200) return await r.json()
      lastErr = 'status ' + r.status
    } catch (e) { lastErr = String((e && e.message) || e) }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error('health timeout: ' + lastErr)
}

test('Python 侧车：py_compile 通过；wildcard/非 loopback host（S3-06）绑定前退出非 0', async (t) => {
  const py = findPython()
  if (!py) { t.skip('未找到 Python 解释器，跳过 Python 侧车测试'); return }
  assert.ok(fs.existsSync(SCRIPT), '缺少 speaker_service.py')
  const comp = spawnSync(py.cmd, [...py.args, '-c', 'import py_compile,sys; py_compile.compile(sys.argv[1], doraise=True)', SCRIPT], { encoding: 'utf8', timeout: 8000, windowsHide: true })
  assert.equal(comp.status, 0, 'py_compile 应通过：' + (comp.stderr || comp.stdout))
  for (const host of ['::0', '0:0:0:0:0:0:0:0', '[::]', '0.0.0.0', '192.168.1.10']) {
    const r = spawnSync(py.cmd, [...py.args, SCRIPT, '--host', host, '--port', '0'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    assert.notEqual(r.status, 0, '--host ' + host + ' 必须失败退出非 0')
    assert.equal(r.error, undefined, '--host ' + host + ' 不应超时/异常：' + String(r.error || ''))
    assert.equal(/listening on/.test(String(r.stdout || '')), false, '--host ' + host + ' 不得开始监听')
    assert.ok(String((r.stderr || '') + (r.stdout || '')).trim().length > 0, '--host ' + host + ' 应打印错误信息')
  }
})

test('Python 侧车：配置 --token 时 POST 无/错 Bearer 401，正确 Bearer 正常响应', async (t) => {
  const py = findPython()
  if (!py) { t.skip('未找到 Python 解释器，跳过 Python 侧车测试'); return }
  const side = startSidecar(py, ['--token', 'test-sidecar-token'])
  try {
    const port = await side.portP
    const base = 'http://127.0.0.1:' + port
    await pollHealth(base)
    const body = JSON.stringify({ audio: wavB64() })
    const noAuth = await fetch(base + '/diarize', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    assert.equal(noAuth.status, 401)
    assert.equal((await noAuth.json()).code, 'E_UNAUTHORIZED')
    const wrong = await fetch(base + '/verify', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body })
    assert.equal(wrong.status, 401)
    const ok = await fetch(base + '/verify', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test-sidecar-token' }, body })
    assert.equal(ok.status, 200, '正确 Bearer 不应 401')
  } finally {
    await stopSidecar(side.child)
  }
})

test('Python 侧车：/health 降级或就绪、/verify 降级、405 JSON，4MB+10 超限 ×10 全 413 且服务存活（S3-03/07/08）', async (t) => {
  const py = findPython()
  if (!py) { t.skip('未找到 Python 解释器，跳过 Python 侧车测试'); return }
  const side = startSidecar(py)
  let base = ''
  try {
    const port = await side.portP
    base = 'http://127.0.0.1:' + port
    const health = await pollHealth(base)
    assert.equal(health.ok, true)
    assert.equal(typeof health.available, 'boolean', 'available 应为布尔：' + JSON.stringify(health))
    if (health.available === false) {
      assert.match(String(health.reason || ''), /missing_dependency|missing_model|no_enrollment|no_owner_enrollment|invalid_/, 'reason 应说明不可用原因：' + JSON.stringify(health))
    }

    const vRes = await fetch(base + '/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ audio: wavB64() }) })
    assert.equal(vRes.status, 200)
    const vJson = await vRes.json()
    if (health.available === false) {
      assert.equal(vJson.ok, false)
      assert.equal(vJson.code, 'E_SPEAKER_UNAVAILABLE')
    } else {
      assert.equal(typeof vJson.ok, 'boolean')
    }

    for (const method of ['PUT', 'PATCH', 'OPTIONS', 'DELETE']) {
      const mRes = await fetch(base + '/verify', { method })
      assert.equal(mRes.status, 405, method + ' 应返回 405')
      const mJson = await mRes.json()
      assert.equal(mJson.ok, false)
      assert.equal(mJson.code, 'E_METHOD_NOT_ALLOWED')
    }

    const bigBody = 'x'.repeat(4 * 1024 * 1024 + 10)
    for (let i = 0; i < 10; i += 1) {
      let r
      try {
        r = await fetch(base + '/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: bigBody })
      } catch (e) {
        assert.fail('超限请求第 ' + i + ' 次连接失败（ECONNRESET？）：' + String((e && e.message) || e))
      }
      const text = await r.text()
      assert.equal(r.status, 413, '超限#' + i + ' 应 413，实际 ' + r.status + ' ' + text.slice(0, 80))
      const j = JSON.parse(text)
      assert.equal(j.ok, false)
      assert.equal(j.code, 'E_BODY_TOO_LARGE')
    }
    const health2 = await pollHealth(base)
    assert.equal(health2.ok, true, '超限循环后服务应存活')
    assert.equal(health2.available, health.available)
  } finally {
    await stopSidecar(side.child)
  }
  // 进程已退出，端口应关闭
  assert.ok(side.child.exitCode !== null || side.child.signalCode !== null, 'Python 子进程应已退出（exitCode 或 signalCode 非空）')
  let reachable = false
  try {
    const r = await fetch(base + '/health', { signal: AbortSignal.timeout(800) })
    if (r.status === 200) reachable = true
  } catch { /* expected */ }
  assert.equal(reachable, false, '侧车进程停止后端口不得仍可访问')
})
