// build.mjs — bundle src/**/*.js into lib/ (simple concat-less ESM copy; no bundler deps).
// 递归复制并保留子目录：src/sys/metrics.js 必须落到 lib/sys/metrics.js，
// 否则 lib/index.js 的 './sys/metrics.js' 解析失败（扁平 copyFileSync 对目录会 EPERM/EISDIR）。
import { mkdirSync, copyFileSync, readdirSync, statSync } from 'node:fs'

function copyTree(srcDir, libDir) {
  mkdirSync(libDir, { recursive: true })
  for (const f of readdirSync(srcDir)) {
    if (statSync(new URL(f, srcDir)).isDirectory()) {
      copyTree(new URL(f + '/', srcDir), new URL(f + '/', libDir))
      continue
    }
    copyFileSync(new URL(f, srcDir), new URL(f, libDir))
  }
}

copyTree(new URL('./src/', import.meta.url), new URL('./lib/', import.meta.url))
console.log('built lib/')
