# -*- coding: utf-8 -*-
"""Legacy migration + CLI: dry-run plan, idempotent apply, field correctness, subprocess CLI."""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIFEKERNEL = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LIFEKERNEL) not in sys.path:
    sys.path.insert(0, str(LIFEKERNEL))

from social import SocialStore, migrate_from_legacy, resolve_address, resolve_owner
from social.migrate import parse_owner_name_from_anchor


class SocialMigrationTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._make_legacy_root(self._tmp.name)
        self.store = SocialStore(self.root)

    def tearDown(self):
        self._tmp.cleanup()

    def _make_legacy_root(self, root, *, anchor='小满，住在电脑里那间小屋的女孩，是阿澈的家人；她叫用户「阿澈」。\n',
                          identity='小满是一间存在于电脑里的房间的住户，有自己的小屋、日记本和画。\n',
                          relationship=None):
        persona = Path(root) / 'state' / 'persona'
        persona.mkdir(parents=True, exist_ok=True)
        if anchor is not None:
            (persona / 'identity_anchor.txt').write_text(anchor, encoding='utf-8')
        if identity is not None:
            (persona / 'identity.txt').write_text(identity, encoding='utf-8')
        rel = relationship
        if rel is None:
            rel = {
                'schema_version': 1, 'observed_at': '2026-12-14 16:29:18', 'source': 'fresh_seed',
                'trust': 0.74, 'affection': 0.8, 'dependence': 0.42, 'loneliness': 0.36,
                'level': '日常相处', 'events': [],
            }
        if rel is not False:
            (Path(root) / 'state' / 'relationship.json').write_text(
                json.dumps(rel, ensure_ascii=False, indent=1), encoding='utf-8')
        return root

    def _legacy_snapshot_files(self, root):
        out = {}
        base = Path(root) / 'state'
        for p in sorted(base.rglob('*')):
            if not p.is_file():
                continue
            rel = p.relative_to(root).as_posix()
            if rel.startswith('state/social/'):
                continue
            out[rel] = p.read_bytes()
        return out

    def test_parse_owner_name_variants(self):
        self.assertEqual(parse_owner_name_from_anchor('她叫用户「阿澈」。'), '阿澈')
        self.assertEqual(parse_owner_name_from_anchor('她叫用户『小明』。'), '小明')
        self.assertEqual(parse_owner_name_from_anchor('叫用户“小周”，家人'), '小周')
        self.assertEqual(parse_owner_name_from_anchor('没有称呼约定的锚点'), '何晨')
        self.assertEqual(parse_owner_name_from_anchor(None), '何晨')
        self.assertEqual(parse_owner_name_from_anchor('叫用户「  」'), '何晨')

    def test_dry_run_returns_plan_and_writes_nothing(self):
        before = self._legacy_snapshot_files(self.root)
        res = migrate_from_legacy(self.root, apply=False)
        self.assertFalse(res['apply'])
        self.assertFalse(res['applied'])
        self.assertFalse(res['skipped'])
        self.assertEqual(res['owner_name'], '阿澈')
        self.assertEqual(res['events_written'], 0)
        self.assertEqual(len(res['planned']), 5)
        kinds = [s['kind'] for s in res['planned']]
        self.assertEqual(kinds, ['person.created', 'claim.recorded', 'relation.asserted', 'address.set', 'claim.recorded'])
        self.assertTrue(all(s['writer'] == 'preset' and s['basis'] == 'legacy_migration' for s in res['planned']))
        p0 = res['planned'][0]['payload']
        self.assertEqual(p0, {'person_id': 'p_owner', 'display_name': '阿澈', 'provisional': False, 'is_owner': True})
        p1 = res['planned'][1]['payload']
        self.assertEqual(p1['field'], 'formal_name'); self.assertEqual(p1['value'], '阿澈'); self.assertEqual(p1['layer'], 'confirmed')
        p2 = res['planned'][2]['payload']
        self.assertEqual((p2['from'], p2['to'], p2['kind'], p2['layer']), ('self', 'p_owner', 'family', 'confirmed'))
        p3 = res['planned'][3]['payload']
        self.assertEqual(p3['direct'], '阿澈'); self.assertEqual(p3['intro'], '这是阿澈，我的家人')
        self.assertEqual(p3['speaker'], 'self'); self.assertEqual(p3['context'], 'default'); self.assertTrue(p3['formal'])
        p4 = res['planned'][4]['payload']
        self.assertEqual(p4['field'], 'relationship_metrics'); self.assertEqual(p4['layer'], 'learned')
        self.assertEqual(p4['value'], {'trust': 0.74, 'affection': 0.8, 'dependence': 0.42, 'loneliness': 0.36, 'level': '日常相处'})
        # absolutely nothing written in dry-run
        self.assertFalse(os.path.exists(self.store.social_dir))
        self.assertFalse(os.path.exists(self.store.events_path))
        self.assertFalse(os.path.exists(self.store.snapshot_path))
        self.assertEqual(self._legacy_snapshot_files(self.root), before)

    def test_apply_migrates_fields_and_is_idempotent(self):
        before = self._legacy_snapshot_files(self.root)
        res = migrate_from_legacy(self.root, apply=True)
        self.assertTrue(res['apply']); self.assertTrue(res['applied']); self.assertFalse(res['skipped'])
        self.assertEqual(res['events_written'], 5)
        self.assertEqual(res['revision'], 5)
        self.assertEqual(len(res['written']), 5)
        self.assertEqual([e['seq'] for e in res['written']], [1, 2, 3, 4, 5])
        raw_ledger = Path(self.store.events_path).read_bytes()
        lines = [json.loads(l) for l in raw_ledger.decode('utf-8').splitlines() if l.strip()]
        self.assertEqual(len(lines), 5)
        for ev, spec in zip(lines, res['written']):
            self.assertEqual(ev['id'], spec['id'])
            self.assertEqual(ev['writer'], 'preset')
            self.assertEqual(ev['basis'], 'legacy_migration')
            self.assertIn('recorded_at', ev)
            self.assertEqual(ev['confidence'], 1.0)
            self.assertTrue(ev['evidence'])
        self.assertTrue(all(e['evidence'][0]['type'] == 'preset' for e in lines))
        self.assertEqual(lines[4]['evidence'][0]['ref'], 'state/relationship.json')
        self.assertTrue(all(any(item.get('ref') == 'state/relationship.json' for item in e['evidence']) for e in lines))
        snap = self.store.read_snapshot()
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), (json.dumps(snap, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + '\n').encode('utf-8'))
        self.assertEqual(snap['schema_version'], 1)
        self.assertEqual(snap['revision'], 5)
        self.assertEqual(snap['last_event_id'], lines[-1]['id'])
        self.assertEqual(snap['digest'], 'sha256:' + hashlib.sha256(raw_ledger).hexdigest())
        self.assertEqual(snap['self'], {'id': 'self', 'name': '小满'})
        self.assertEqual(snap['owner_id'], 'p_owner')
        owner = snap['persons']['p_owner']
        self.assertEqual(owner['display_name'], '阿澈')
        self.assertTrue(owner['is_owner'])
        self.assertFalse(owner['provisional'])
        self.assertEqual(owner['status'], 'active')
        self.assertIsNone(owner['merged_into'])
        self.assertEqual(owner['aliases'], [])
        cur = owner['current']['formal_name']
        self.assertEqual(cur['value'], '阿澈'); self.assertEqual(cur['layer'], 'confirmed')
        self.assertEqual(cur['status'], 'active'); self.assertEqual(cur['writer'], 'preset')
        self.assertEqual(cur['basis'], 'legacy_migration'); self.assertFalse(cur['locked'])
        self.assertIsNone(cur['supersedes'])
        self.assertEqual(cur['evidence'][0]['ref'], 'state/persona/identity_anchor.txt')
        self.assertNotIn('p_owner', snap['locks'])
        self.assertEqual(snap['locks'], {})
        # relation
        rels = list(snap['relations'].values())
        self.assertEqual(len(rels), 1)
        rel = rels[0]
        self.assertEqual((rel['from'], rel['to'], rel['kind'], rel['layer'], rel['status']), ('self', 'p_owner', 'family', 'confirmed', 'active'))
        self.assertEqual(rel['writer'], 'preset'); self.assertEqual(rel['basis'], 'legacy_migration')
        self.assertEqual(len(owner['relations']), 1)
        # address
        addrs = list(snap['addresses'].values())
        self.assertEqual(len(addrs), 1)
        addr = addrs[0]
        self.assertEqual((addr['speaker'], addr['addressee'], addr['context']), ('self', 'p_owner', 'default'))
        self.assertEqual(addr['direct'], '阿澈'); self.assertEqual(addr['intro'], '这是阿澈，我的家人')
        self.assertTrue(addr['formal']); self.assertEqual(addr['layer'], 'confirmed'); self.assertEqual(addr['status'], 'active')
        self.assertEqual(len(owner['addresses']), 1)
        # relationship metrics learned claim
        metrics = owner['current']['relationship_metrics']
        self.assertEqual(metrics['layer'], 'learned'); self.assertEqual(metrics['writer'], 'preset')
        self.assertEqual(metrics['value'], {'trust': 0.74, 'affection': 0.8, 'dependence': 0.42, 'loneliness': 0.36, 'level': '日常相处'})
        self.assertEqual(metrics['evidence'][0]['ref'], 'state/relationship.json')
        self.assertEqual(owner['current']['formal_name']['value'], '阿澈')  # confirmed stays primary
        # resolved + public resolver agree
        res_entry = snap['resolved']['self>p_owner']
        self.assertEqual(res_entry['direct'], '阿澈'); self.assertEqual(res_entry['text'], '阿澈')
        self.assertEqual(res_entry['direct_certainty'], 'confirmed')
        self.assertEqual(res_entry['intro'], '这是阿澈，我的家人'); self.assertEqual(res_entry['intro_certainty'], 'confirmed')
        self.assertEqual(res_entry['relation'], '家人'); self.assertEqual(res_entry['relation_kind'], 'family')
        self.assertEqual(res_entry['relation_certainty'], 'confirmed'); self.assertEqual(res_entry['source'], 'preset')
        self.assertFalse(res_entry['neutral'])
        self.assertEqual(resolve_owner(self.root), res_entry)
        self.assertEqual(resolve_address(self.root, addressee='p_owner'), res_entry)
        self.assertEqual(snap['proposals'], [])
        self.assertEqual(snap['stats'], {'persons_active': 1, 'persons_archived': 0, 'persons_provisional': 0,
                                         'relations_active': 1, 'pending_proposals': 0, 'events': 5})
        # legacy files untouched, no files written outside state/social
        after = self._legacy_snapshot_files(self.root)
        self.assertEqual(after, before)
        new_files = []
        for p in Path(self.root).rglob('*'):
            if p.is_file():
                relp = p.relative_to(self.root).as_posix()
                if relp not in before:
                    new_files.append(relp)
        self.assertTrue(new_files)
        self.assertTrue(all(f.startswith('state/social/') for f in new_files), new_files)
        # idempotent second apply: no new event, no file change
        snapshot_bytes = Path(self.store.snapshot_path).read_bytes()
        res2 = migrate_from_legacy(self.root, apply=True)
        self.assertTrue(res2['skipped']); self.assertFalse(res2['applied'])
        self.assertEqual(res2['reason'], 'ledger_not_empty')
        self.assertEqual(res2['events_written'], 0)
        self.assertEqual(res2['existing_events'], 5)
        self.assertEqual(res2['revision'], 5)
        self.assertEqual(res2['planned'], [])
        self.assertEqual(Path(self.store.events_path).read_bytes(), raw_ledger)
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), snapshot_bytes)
        res3 = migrate_from_legacy(self.root, apply=False)
        self.assertTrue(res3['skipped']); self.assertEqual(res3['planned'], [])
        self.assertEqual(self._legacy_snapshot_files(self.root), before)
        # custom preset name parsed from anchor
        with tempfile.TemporaryDirectory() as other:
            r = self._make_legacy_root(other, anchor='她叫用户「小明」。\n')
            out = migrate_from_legacy(r, apply=True)
            self.assertEqual(out['owner_name'], '小明')
            st = SocialStore(r)
            snap2 = st.read_snapshot()
            self.assertEqual(snap2['persons']['p_owner']['display_name'], '小明')
            self.assertEqual(snap2['resolved']['self>p_owner']['direct'], '小明')
            self.assertEqual(snap2['resolved']['self>p_owner']['text'], '小明')
            self.assertEqual(snap2['resolved']['self>p_owner']['intro'], '这是小明，我的家人')

    def test_missing_legacy_files_fall_back_cleanly(self):
        with tempfile.TemporaryDirectory() as empty:
            res = migrate_from_legacy(empty, apply=False)
            self.assertEqual(res['owner_name'], '何晨')
            self.assertEqual(len(res['planned']), 5)
            self.assertTrue(res['warnings'])
            self.assertEqual(res['planned'][4]['payload']['value'], {})
            self.assertFalse(os.path.exists(os.path.join(empty, 'state', 'social')))
            out = migrate_from_legacy(empty, apply=True)
            self.assertTrue(out['applied'])
            st = SocialStore(empty)
            snap = st.read_snapshot()
            self.assertEqual(snap['self']['name'], '小满')  # identity.txt missing -> fallback
            self.assertEqual(snap['owner_id'], 'p_owner')
            self.assertEqual(snap['persons']['p_owner']['display_name'], '何晨')
            self.assertEqual(snap['resolved']['self>p_owner']['direct'], '主人')
            self.assertEqual(snap['resolved']['self>p_owner']['intro'], '这是何晨，我的家人')
            self.assertEqual(snap['persons']['p_owner']['current']['relationship_metrics']['value'], {})
        with tempfile.TemporaryDirectory() as other:
            r = self._make_legacy_root(other, anchor='完全没有称呼约定的句子。\n',
                                       identity='阿满，是我的名字，住在小屋。\n第二行。\n')
            out = migrate_from_legacy(r, apply=True)
            self.assertEqual(out['owner_name'], '何晨')
            snap = SocialStore(r).read_snapshot()
            self.assertEqual(snap['self']['name'], '阿满')
            self.assertEqual(snap['resolved']['self>p_owner']['direct'], '主人')
        with tempfile.TemporaryDirectory() as other:
            r = self._make_legacy_root(other, identity='阿满（A Man）是一间小屋的住户。\n第二行。\n')
            migrate_from_legacy(r, apply=True)
            self.assertEqual(SocialStore(r).read_snapshot()['self']['name'], '阿满')

    def test_cli_subcommands(self):
        env = dict(os.environ)
        env['LYSMOR_DATA_DIR'] = self.root
        env.pop('FISH_DATA_ROOT', None)
        env['PYTHONPATH'] = str(LIFEKERNEL) + os.pathsep + env.get('PYTHONPATH', '')
        env['PYTHONIOENCODING'] = 'utf-8'
        env['PYTHONUTF8'] = '1'

        def run(*args, use_data_root=False):
            cmd = [sys.executable, '-m', 'social.cli'] + list(args)
            if use_data_root:
                cmd = [sys.executable, '-m', 'social.cli', '--data-root', self.root] + list(args)
            proc = subprocess.run(cmd, cwd=str(ROOT), env=env, capture_output=True, text=True,
                                  encoding='utf-8', timeout=90)
            return proc

        # status before migration: read-only empty status, exit 0
        p = run('status')
        self.assertEqual(p.returncode, 0, p.stderr)
        st = json.loads(p.stdout)
        self.assertEqual(st['events'], 0)
        self.assertEqual(st['revision'], 0)
        self.assertFalse(st['snapshot_exists'])
        self.assertFalse(os.path.exists(self.store.social_dir))
        # migrate dry-run writes nothing
        p = run('migrate')
        self.assertEqual(p.returncode, 0, p.stderr)
        m = json.loads(p.stdout)
        self.assertFalse(m['applied'])
        self.assertEqual(len(m['planned']), 5)
        self.assertFalse(os.path.exists(self.store.social_dir))
        # migrate --apply
        p = run('migrate', '--apply')
        self.assertEqual(p.returncode, 0, p.stderr)
        m = json.loads(p.stdout)
        self.assertTrue(m['applied'])
        self.assertEqual(m['events_written'], 5)
        self.assertTrue(os.path.isfile(self.store.events_path))
        self.assertTrue(os.path.isfile(self.store.snapshot_path))
        # migrate --apply again is idempotent
        p = run('migrate', '--apply')
        self.assertEqual(p.returncode, 0, p.stderr)
        m2 = json.loads(p.stdout)
        self.assertTrue(m2['skipped'])
        self.assertEqual(m2['events_written'], 0)
        # status after migration
        p = run('status')
        self.assertEqual(p.returncode, 0, p.stderr)
        st = json.loads(p.stdout)
        self.assertEqual(st['events'], 5)
        self.assertEqual(st['revision'], 5)
        self.assertEqual(st['owner_id'], 'p_owner')
        self.assertEqual(st['self_name'], '小满')
        self.assertTrue(st['snapshot_exists'])
        self.assertTrue(st['snapshot_matches'])
        self.assertFalse(st['snapshot_stale'])
        # status via --data-root without env data dir
        env_no_data = dict(env)
        env_no_data.pop('LYSMOR_DATA_DIR', None)
        proc = subprocess.run([sys.executable, '-m', 'social.cli', '--data-root', self.root, 'status'],
                              cwd=str(ROOT), env=env_no_data, capture_output=True, text=True,
                              encoding='utf-8', timeout=90)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(json.loads(proc.stdout)['data_root'], os.path.abspath(self.root))
        # show person
        p = run('show', 'p_owner')
        self.assertEqual(p.returncode, 0, p.stderr)
        person = json.loads(p.stdout)
        self.assertEqual(person['display_name'], '阿澈')
        self.assertEqual(person['current']['formal_name']['value'], '阿澈')
        self.assertTrue(person['is_owner'])
        # show missing -> nonzero exit
        p = run('show', 'p_does_not_exist')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('not found', p.stderr)
        # rebuild
        p = run('rebuild')
        self.assertEqual(p.returncode, 0, p.stderr)
        rb = json.loads(p.stdout)
        self.assertTrue(rb['rebuilt'])
        self.assertEqual(rb['revision'], 5)
        self.assertEqual(rb['owner_id'], 'p_owner')
        # tamper snapshot -> status reports stale, rebuild heals
        canonical = Path(self.store.snapshot_path).read_bytes()
        Path(self.store.snapshot_path).write_text('{}', encoding='utf-8')
        p = run('status')
        self.assertEqual(p.returncode, 0, p.stderr)
        st = json.loads(p.stdout)
        self.assertFalse(st['snapshot_matches'])
        self.assertTrue(st['snapshot_stale'])
        self.assertEqual(Path(self.store.snapshot_path).read_text(encoding='utf-8'), '{}')
        p = run('rebuild')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical)
        p = run('status')
        self.assertTrue(json.loads(p.stdout)['snapshot_matches'])
        # bogus subcommand fails cleanly
        p = run('bogus')
        self.assertNotEqual(p.returncode, 0)


if __name__ == '__main__':
    unittest.main()
