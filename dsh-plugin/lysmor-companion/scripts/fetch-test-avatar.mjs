#!/usr/bin/env node
/** 下载临时测试用 DeepSeek-chan（大肥鱼）Live2D 模型到本地（不提交、不对外分发）。
 *
 * 按上游原作者须知：本模型仅供个人学习/展示/个人二创，禁止二次销售模型文件；
 * 禁止擅自重新分发完整模型文件。下载目录已在仓库 .gitignore 中忽略；
 * 若要商业使用或公开发布，请先联系原作者取得授权（见 assets/live2d/NOTICE.md）。
 *
 * 用法：node scripts/fetch-test-avatar.mjs [--force]
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dest = path.resolve(here, '..', 'assets', 'live2d', 'model', 'deepseek-chan')
const force = process.argv.includes('--force')
const upstream = 'https://raw.githubusercontent.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR/main/assets/model'
const files = [
  'idle.motion3.json', 'model.moc3', 'physics.json',
  'tex_00.png', 'tex_01.png', 'tex_02.png', 'tex_03.png', 'tex_04.png',
  ...['blush', 'dark', 'dizzy', 'heart', 'loading', 'smug', 'squint', 'sweat', 'tears'].map((e) => 'exp/' + e + '.exp3.json'),
]
const cdiUrl = 'https://raw.githubusercontent.com/YJackie-Li/DeepSeek-chan/main/' + encodeURIComponent('大肥鱼.cdi3.json')
// 固定内容校验（与上游模型/本仓库已下载的临时文件逐一对应）；不匹配即拒绝落盘，避免静默接受上游改动或损坏文件。
const SHA256 = {
  'exp/blush.exp3.json': 'c763bb15e2cc6273f736011ab0630004054730f045b627cc9f91aba37b1352de',
  'exp/dark.exp3.json': '1e229c657f659ca12d5dfff24bdf8302ecb9d6939717bb767db994b5ae1c8753',
  'exp/dizzy.exp3.json': 'ac2b985137b68a783e20cad714efc19792701128c4a9b45b507011d1a5431a69',
  'exp/heart.exp3.json': '23caee9addb86b60df81de8f57cd6ecb01e19350ad3289258c6bb5f580a6fb89',
  'exp/loading.exp3.json': '051656600ad97eb8b390cc4c57ca9b62d65a278582b96910c47d32d34cab9d7f',
  'exp/smug.exp3.json': '5dad811717ed3ef8cb26aa4b7b0cc96de5cb03623a5d389434867b82123eaf17',
  'exp/squint.exp3.json': '7d1b391c27d00af64820295026b50a168ecc776b5b91f4f4acce1e498f1a9c11',
  'exp/sweat.exp3.json': 'adca6558c134883cb76e7eaa64c49f1727d7776c2c1d20a2ef62c6ae3ba4a760',
  'exp/tears.exp3.json': '69c88091fcde8048cfb5183aef2783ce8ac76d70f375a40ed5a2f9e2f6e92642',
  'idle.motion3.json': 'f0729db1dcd5792429501bbd683d90eb3155f2f7995b4907c92db6ca1a45f29e',
  'model.cdi3.json': '24d1a66f530153b2b4c0c528b4bdf305f18ce6aa790d5b8d2612dbb641b0d746',
  'model.moc3': 'b708e7953db9deeb5bf783643255dee1f3bf20d24786bc287e72d07e1b1052e6',
  'physics.json': 'ce5c00d5938a45f46ac9650f94fa0df81af68ab0bae3e79a84fd19d556da2c7c',
  'tex_00.png': '52b381fa58c08586b87afd8669ca49a1021b2f79c4209397b99935a3a1ac76b5',
  'tex_01.png': 'a068b2caa124ae96467bf8440acb6a128d6788c8b4b521e32c628a380aae1372',
  'tex_02.png': '0ede493f1676987309db25db574cd4e165bbe73394ce4589307e508190203e8f',
  'tex_03.png': '2f82b9f918c0734bee7f4f3c38012c59c410a06cfe040d7cd7e3c41a5907dd70',
  'tex_04.png': '3e29f3302ca9240a9070d9aedca86de3383151a6c82dfde84871785f4838fa75',
}
function sha256(buf) { return createHash('sha256').update(buf).digest('hex') }

async function existsNonEmpty(file) {
  try { const st = await fs.stat(file); return st.isFile() && st.size > 0 } catch { return false }
}
async function download(url, file, rel) {
  const expected = SHA256[rel]
  if (!force && await existsNonEmpty(file)) {
    const old = await fs.readFile(file)
    if (!expected || sha256(old) === expected) { console.log('skip', rel); return }
    console.log('checksum mismatch, re-downloading', rel)
  }
  const res = await fetch(url)
  if (!res.ok) throw new Error('下载失败 HTTP ' + res.status + '：' + url)
  const buf = Buffer.from(await res.arrayBuffer())
  if (expected && sha256(buf) !== expected) throw new Error('SHA-256 校验失败（上游内容已变化或文件损坏）：' + rel)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, buf)
  console.log('saved', rel, buf.length, 'sha256 ok')
}

await fs.mkdir(path.join(dest, 'exp'), { recursive: true })
for (const rel of files) await download(upstream + '/' + rel, path.join(dest, rel), rel)
await download(cdiUrl, path.join(dest, 'model.cdi3.json'), 'model.cdi3.json')
const model3 = {
  Version: 3,
  FileReferences: {
    Moc: 'model.moc3',
    Textures: ['tex_00.png', 'tex_01.png', 'tex_02.png', 'tex_03.png', 'tex_04.png'],
    Physics: 'physics.json',
    Motions: { idle: [{ File: 'idle.motion3.json', FadeInTime: 0.5, FadeOutTime: 0.5 }] },
    Expressions: ['blush', 'dark', 'dizzy', 'heart', 'loading', 'smug', 'squint', 'sweat', 'tears'].map((e) => ({ Name: e, File: 'exp/' + e + '.exp3.json' })),
  },
  Groups: [
    { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeROpen', 'ParamEyeLOpen'] },
    { Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] },
  ],
}
await fs.writeFile(path.join(dest, 'model.model3.json'), JSON.stringify(model3, null, 2))
console.log('适配清单已写入 model.model3.json（LipSync=ParamMouthOpenY，Expressions 9 个）')
console.log('注意：该目录为本地临时测试形象，已被 .gitignore 忽略，请勿对外分发完整模型；商业/公开发布前联系原作者。')
