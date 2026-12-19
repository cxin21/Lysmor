// scripts/run-tests.mjs — 插件全量测试入口（E15）。
// 显式递归收集 tests/**/*.test.mjs 并逐个传给 node --test：
// 不依赖 `node --test tests/` 的目录入口（tests/index.js 曾漏掉未登记的测试文件）。
import { readdirSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testsDir = path.join(root, 'tests')

function collect(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) collect(full, out)
    else if (name.endsWith('.test.mjs')) out.push(full)
  }
  return out
}

const files = collect(testsDir).sort()
if (!files.length) {
  console.error('[lysmor test] no tests/**/*.test.mjs found under ' + testsDir)
  process.exit(1)
}
console.log('[lysmor test] explicit files: ' + files.length + ' (tests/**/*.test.mjs)')
const args = ['--test', '--test-force-exit', ...files]
const res = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env: process.env })
if (res.error) {
  console.error(res.error)
  process.exit(1)
}
process.exit(typeof res.status === 'number' ? res.status : 1)
