// build.mjs — bundle src/**/*.js into lib/ (simple concat-less ESM copy; no bundler deps).
// 递归复制并保留子目录：src/sys/metrics.js 必须落到 lib/sys/metrics.js，
// 否则 lib/index.js 的 './sys/metrics.js' 解析失败（扁平 copyFileSync 对目录会 EPERM/EISDIR）。
import { mkdirSync, copyFileSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs'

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

// 单源注入①：确定性采样核心（Node 直接 import，浏览器挂 window.__LYSMOR_SHARED_SAMPLING__）。
const coreSrc = readFileSync(new URL('./src/live2d-sampling-core.js', import.meta.url), 'utf8').replace(/^export\s+/gm, '')
// 单源注入②：纯 clip mixer 运行时（Node createClipMixer 与浏览器注入共用；挂 window.__LYSMOR_SHARED_MIXER__）。
const mixerRaw = readFileSync(new URL('./src/live2d-mixer-core.js', import.meta.url), 'utf8')
const mixerImportRe = /^import\s+\{[^}]*\}\s+from\s+['"]\.\/live2d-sampling-core\.js['"];?\s*$/m
if (!mixerImportRe.test(mixerRaw)) throw new Error('build: live2d-mixer-core.js 缺少对 live2d-sampling-core.js 的 import')
const mixerSrc = mixerRaw.replace(mixerImportRe, '').replace(/^export\s+/gm, '')
const clientUrl = new URL('./lib/client.js', import.meta.url)
const clientSrc = readFileSync(clientUrl, 'utf8')
const prelude =
  '/* generated from src/live2d-sampling-core.js by build.mjs; do not edit */\n' +
  ';(function(){\n' + coreSrc + '\nvar __api = { ease: ease, sampleKeys: sampleKeys };\n' +
  'if (typeof window !== "undefined") window.__LYSMOR_SHARED_SAMPLING__ = __api;\n' +
  'if (typeof globalThis !== "undefined") globalThis.__LYSMOR_SHARED_SAMPLING__ = __api;\n' +
  '})();\n' +
  '/* generated from src/live2d-mixer-core.js by build.mjs; do not edit */\n' +
  ';(function(){\n' +
  'var __sampling = (typeof window !== "undefined" && window.__LYSMOR_SHARED_SAMPLING__) || (typeof globalThis !== "undefined" && globalThis.__LYSMOR_SHARED_SAMPLING__);\n' +
  'if (!__sampling) throw new Error("shared sampling core missing");\n' +
  'var ease = __sampling.ease;\nvar sampleKeys = __sampling.sampleKeys;\n' +
  mixerSrc + '\nvar __mixer = { createClipMixer: createClipMixer, sampleMotionClip: sampleMotionClip, sampleClip: sampleClip, DEFAULT_STAGE: DEFAULT_STAGE, DEFAULT_CAMERA: DEFAULT_CAMERA, STAGE_RANGES: STAGE_RANGES, CAMERA_RANGES: CAMERA_RANGES };\n' +
  'if (typeof window !== "undefined") window.__LYSMOR_SHARED_MIXER__ = __mixer;\n' +
  'if (typeof globalThis !== "undefined") globalThis.__LYSMOR_SHARED_MIXER__ = __mixer;\n' +
  '})();\n'
writeFileSync(clientUrl, prelude + clientSrc)
console.log('built lib/')
