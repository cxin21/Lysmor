// build.mjs — bundle src/*.js into lib/index.js (simple concat-less ESM copy; no bundler deps).
import { mkdirSync, copyFileSync, readdirSync } from 'node:fs'
mkdirSync(new URL('./lib/', import.meta.url), { recursive: true })
for (const f of readdirSync(new URL('./src/', import.meta.url))) {
  copyFileSync(new URL('./src/' + f, import.meta.url), new URL('./lib/' + f, import.meta.url))
}
console.log('built lib/')
