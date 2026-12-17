#!/usr/bin/env node
/**
 * dsh web 右侧面板六页签 DOM 实测探针（契约面：sidebar.right.pane.tab 注册的六个独立页签）
 *
 * 用法: node tests/gui-panes-probe.mjs <bskSessionId>
 * 前置: bsk daemon 运行中（BSK_AUTO_START=0）；该 session 已用带 token 的 URL 打开 dsh web；
 *       会话里点过「在右侧面板打开 Lysmor 工作台」按钮（右侧 tabStrip 出现六个页签）。
 * 判定: 对每个 [role=tab] 页签点击 -> 读其挂载的 .lysmor-wb 面板文本 -> 断言该页签的真实数据标记
 * 产出: tests/evidence/gui/panes.json + 每页签一张 PNG
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const session = process.argv[2];
if (!session) { console.error('usage: node tests/gui-panes-probe.mjs <bskSessionId>'); process.exit(2); }
const EV = path.resolve(import.meta.dirname, 'evidence', 'gui');
mkdirSync(EV, { recursive: true });

const ENV = { ...process.env, BSK_AUTO_START: '0' };
function bsk(args) {
  const out = execFileSync('bsk', args, { encoding: 'utf8', env: ENV, maxBuffer: 32 * 1024 * 1024 });
  const s = out.indexOf('{');
  return s === -1 ? out.trim() : out.slice(s).trim();
}
function ev(expr) { const raw = bsk(['evaluate', '--session', session, expr]); try { return JSON.parse(raw); } catch { return raw; } }

const TABS = [
  { pane: 'overview', label: '概览', must: [/桥|今日对话/, /记忆条目/] },
  { pane: 'life', label: '生命', must: [/8005\/api\/state/, /hunger/] },
  { pane: 'memory', label: '记忆', must: [/livingmemory\.db/, /条/] },
  { pane: 'house', label: '大平层', must: [/8007\/api\/house/, /场景时钟|clock/] },
  { pane: 'gallery', label: '画廊', must: [/data\\art\\gallery|data\/art\/gallery/, /张/] },
  { pane: 'config', label: '配置', must: [/config\.json/, /provider|provider 数|模型/i] },
];

const ACT = (label, click) => `(() => {
  const tabs = [...document.querySelectorAll('[role=tab]')];
  const t = tabs.find(e => (e.textContent || '').trim() === '${label}');
  if (!t) return JSON.stringify({ ok: false, reason: 'sidebar tab missing', have: tabs.map(e => (e.textContent || '').trim()) });
  ${click ? 't.click();' : ''}
  const panes = [...document.querySelectorAll('.lysmor-wb')];
  const pane = panes.map(p => ({ p, len: p.innerText.length })).sort((a, b) => b.len - a.len)[0];
  const rect = pane ? pane.p.getBoundingClientRect() : null;
  return JSON.stringify({
    ok: true, selected: t.getAttribute('aria-selected'),
    paneText: pane ? pane.p.innerText : '',
    rect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
    sideTabs: tabs.map(e => (e.textContent || '').trim()),
  });
})()`;

const results = [];
for (const [i, t] of TABS.entries()) {
  ev(ACT(t.label, true));
  await new Promise(r => setTimeout(r, 1200));
  const read = ev(ACT(t.label, false));
  const text = (read && read.paneText) || '';
  const missing = t.must.filter(re => !re.test(text)).map(String);
  const png = path.join(EV, `0${i + 1}-${t.pane}.png`);
  execFileSync('bsk', ['screenshot', '--session', session, '--out', png], { encoding: 'utf8', env: ENV });
  const pass = !!(read && read.ok) && read.selected === 'true' && missing.length === 0;
  results.push({ pane: t.pane, label: t.label, clicked: !!(read && read.ok), selected: (read && read.selected) || '',
    rect: (read && read.rect) || null, textLen: text.length, head: text.slice(0, 320), missing, pass, png });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${t.label} selected=${(read && read.selected) || '?'} len=${text.length} missing=${JSON.stringify(missing)}`);
}

const summary = { at: new Date().toISOString(), session, url: ev('location.href'),
  sideTabs: (ev("[...document.querySelectorAll('[role=tab]')].map(e=>((e.textContent||'').trim()+'='+e.getAttribute('aria-selected')))") || []),
  tabCount: results.filter(r => r.clicked).length, passed: results.filter(r => r.pass).length, results };
writeFileSync(path.join(EV, 'panes.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ sidebarTabs: summary.sideTabs, tabs: summary.tabCount, passed: summary.passed, out: path.join(EV, 'panes.json') }));
process.exit(summary.passed === TABS.length ? 0 : 1);
