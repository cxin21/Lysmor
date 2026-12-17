// 召回口语别名扩展：确定性、离线可用，与 LLM 改写互补。
// 直接调用鱼脑 standalone_webchat._alias_terms，不 mock、不连库。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const lk = path.join(repoRoot, 'runtime', 'fish_runtime', 'lifekernel');

function aliases(q) {
  const code = "import sys,json;sys.path.insert(0,'.');sys.path.insert(0,'..');import standalone_webchat as W;print(json.dumps(W._alias_terms(sys.argv[1]),ensure_ascii=False))";
  const r = spawnSync('py', ['-3', '-c', code, q], {
    cwd: lk, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('召回别名：在不在类口语命中「在吗/在的/在呢」', () => {
  for (const q of ['现在在不在', '我叫你你答应吗', '我问她在不在她怎么答']) {
    const got = aliases(q);
    for (const t of ['在吗', '在不在', '在的', '在呢']) assert.ok(got.includes(t), q + ' 缺 ' + t);
  }
});

test('召回别名：没反应/卡住类不混入「在吗」，命中「卡住/刚才」', () => {
  const got = aliases('怎么刚才没反应');
  assert.ok(got.includes('卡住'));
  assert.ok(got.includes('刚才'));
  assert.ok(!got.includes('在吗'), '不该把「没反应」当成「在吗」');
});

test('召回别名：想她类命中「想我/想你」', () => {
  assert.ok(aliases('她问我是不是想她了').includes('想我'));
});
