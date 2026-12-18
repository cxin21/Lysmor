# -*- coding: utf-8 -*-
"""长期记忆固化：从 DSH 真实用户发言抽取资料/偏好/计划事实，幂等、与原文同事务同时间，并通过 FTS 检索。"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import memory_consolidate as mc  # noqa: E402
import memory_writer as mw  # noqa: E402


class MemoryLongtermExtractTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.tmp.name, 'mem.db')
        con = sqlite3.connect(self.db)
        con.execute('CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)')
        con.commit(); con.close()

    def tearDown(self):
        self.tmp.cleanup()

    def _turns(self, records):
        path = os.path.join(self.tmp.name, 'dsh_turns.jsonl')
        with open(path, 'w', encoding='utf-8') as f:
            for rec in records:
                f.write(json.dumps(rec, ensure_ascii=False) + '\n')
        return path

    def test_extract_rules_only_explicit_user_facts(self):
        facts = mc.extract_durable_memories('我叫小明。我最喜欢吃苹果。我明天要去面试。', '好呀')
        kinds = [f['kind'] for f in facts]
        self.assertEqual(kinds, ['profile', 'preference', 'plan'], facts)
        self.assertTrue(facts[0]['pinned'], '个人资料应 pinned 保底')
        self.assertGreater(facts[0]['importance'], facts[2]['importance'])
        self.assertTrue(all(f['text'].startswith('我：') for f in facts))
        self.assertEqual(mc.extract_durable_memories('嗯', '好的'), [], '附和短句不抽事实')
        self.assertEqual(mc.extract_durable_memories('今天有点累', '那早点歇着'), [], '不含明确自述的句子不当作资料')
        # 单句多事实（逗号并列）不得只保留第一个类别
        combo = mc.extract_durable_memories('我叫小明，我喜欢吃苹果，我明天要去面试。', '')
        self.assertEqual([x['kind'] for x in combo], ['profile', 'preference', 'plan'], combo)
        # 相同事实再次抽取 doc_id 一致（幂等去重）
        again = mc.extract_durable_memories('我叫小明。', '')
        self.assertEqual(again[0]['doc_id'], facts[0]['doc_id'])

    def test_sensitive_facts_are_not_extracted(self):
        facts = mc.extract_durable_memories('我的银行卡密码是123456。我喜欢蓝色。', '好的')
        self.assertEqual([f['kind'] for f in facts], ['preference'], facts)
        self.assertTrue(all('123456' not in f['text'] for f in facts))
        self.assertEqual(mc.extract_durable_memories('我的 api_key 是 sk-abc，帮我记住。', ''), [])

    def test_forget_permanently_deletes_row_and_fts(self):
        tools_dir = str(ROOT / 'runtime' / 'fish_runtime' / 'tools')
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import memory_correct as mc2  # noqa: E402
        old_db = mc2.DB
        try:
            mc2.DB = self.db
            mw.write({'op': 'insert', 'db': self.db, 'runId': 'r-forget',
                      'row': {'doc_id': 'forget-1', 'text': '我：一段应该被遗忘的旧记忆',
                              'metadata': {'source': 'test', 'importance': 0.7, 'status': 'active'}}})
            con = sqlite3.connect(self.db)
            rid = con.execute("SELECT id FROM documents WHERE doc_id='forget-1'").fetchone()[0]
            con.close()
            res = mc2.forget(rid, '用户要求忘掉')
            self.assertTrue(res.get('ok'), res)
            self.assertTrue(res.get('forgotten'))
            con = sqlite3.connect(self.db)
            n = con.execute('SELECT COUNT(*) FROM documents').fetchone()[0]
            con.close()
            self.assertEqual(n, 0, '遗忘后不得再能在记忆库中读到')
            self.assertTrue(mw.verify_fts(self.db)['ok'])
            again = mc2.forget(rid, '')
            self.assertFalse(again.get('ok'))
        finally:
            mc2.DB = old_db

    def test_consume_dsh_turns_writes_raw_and_facts_idempotently(self):
        iso = '2026-12-18T10:00:00.000Z'
        epoch = mw.parse_iso_utc_to_epoch(iso)
        turns = self._turns([
            {'user': '我叫小明。我最喜欢吃苹果。我明天要去面试。', 'assistant': '记住啦，加油。', 'created_at': iso, 'idempotencyKey': 'k1'},
            {'user': '好的', 'assistant': '嗯嗯。', 'created_at': iso, 'idempotencyKey': 'k2'},
        ])
        cursor = os.path.join(self.tmp.name, 'cursor.json')
        r = mc.consume_dsh_turns(turns, cursor, self.db)  # noqa: F841
        self.assertTrue(r.get('ok'), r)
        self.assertEqual(r.get('written'), 2, r)
        self.assertEqual(r.get('facts_written'), 3, r)
        self.assertEqual(r.get('facts_duplicates'), 0, r)
        con = sqlite3.connect(self.db)
        rows = con.execute('SELECT doc_id, text, metadata, created_at FROM documents').fetchall()
        con.close()
        self.assertEqual(len(rows), 5, '2 轮原文 + 3 条事实')
        facts = []
        for doc_id, text, meta_raw, created in rows:
            md = json.loads(meta_raw)
            if md.get('source') == 'dsh_memory':
                facts.append((doc_id, text, md, created))
                self.assertEqual(md.get('status'), 'active')
                self.assertTrue(md.get('derived_from', '').startswith('dsh-'))
                self.assertNotIn('T', created, 'created_at 必须是本地格式')
                self.assertLess(abs(float(md['create_time']) - epoch), 1.0)
        self.assertEqual({f[2]['kind'] for f in facts}, {'profile', 'preference', 'plan'})
        self.assertTrue(mw.verify_fts(self.db)['ok'])
        self.assertTrue(mw.verify_timestamps(self.db)['ok'])
        # 重放（清游标）不重复写原文或事实
        os.remove(cursor)
        r2 = mc.consume_dsh_turns(turns, cursor, self.db)
        self.assertTrue(r2.get('ok'), r2)
        self.assertEqual(r2.get('written'), 0, r2)
        self.assertEqual(r2.get('facts_written'), 0, r2)
        self.assertEqual(r2.get('facts_duplicates'), 3, r2)
        con = sqlite3.connect(self.db)
        n = con.execute('SELECT COUNT(*) FROM documents').fetchone()[0]
        con.close()
        self.assertEqual(n, 5)
        # 事实已同步进 FTS 索引（供召回层 FTS + LIKE 使用；中文分词由召回层的 LIKE/内容词兜底）
        con = sqlite3.connect(self.db)
        hit = con.execute("SELECT content FROM livingmemory_memories_fts WHERE instr(lower(content), '苹果') > 0 LIMIT 3").fetchall()
        con.close()
        self.assertTrue(any('苹果' in h[0] for h in hit), hit)


    def test_precision_questions_third_party_and_sensitive_address(self):
        for text in ('我叫什么名字？', '我来自哪里？', '我明天要做什么？', '我喜欢你',
                     '他说明天提醒我交作业', '我今年好累', '我住在幸福路123号。'):
            self.assertEqual(mc.extract_durable_memories(text, ''), [], text)
        self.assertEqual([f['kind'] for f in mc.extract_durable_memories('我叫小明。', '')], ['profile'])

    def test_new_preference_supersedes_old_and_raw_secrets_redacted(self):
        iso = '2026-12-18T10:00:00.000Z'
        turns = self._turns([
            {'user': '我喜欢蓝色。', 'assistant': '好', 'created_at': iso, 'idempotencyKey': 'p1'},
            {'user': '我不喜欢蓝色了。', 'assistant': '好', 'created_at': iso, 'idempotencyKey': 'p2'},
            {'user': '我的银行卡密码是123456。', 'assistant': '不会保存', 'created_at': iso, 'idempotencyKey': 'p3'},
        ])
        cursor = os.path.join(self.tmp.name, 'cursor.json')
        r = mc.consume_dsh_turns(turns, cursor, self.db)
        self.assertTrue(r.get('ok'), r)
        con = sqlite3.connect(self.db)
        rows = con.execute("SELECT doc_id, text, metadata FROM documents WHERE json_extract(metadata,'$.source')='dsh_memory' AND json_extract(metadata,'$.kind')='preference'").fetchall()
        raw = con.execute("SELECT text FROM documents WHERE json_extract(metadata,'$.source')='dsh_turn'").fetchall()
        fts = con.execute("SELECT content FROM livingmemory_memories_fts WHERE instr(content,'123456') > 0").fetchall()
        con.close()
        active = [row for row in rows if json.loads(row[2]).get('status') == 'active']
        self.assertEqual(len(active), 1, rows)
        self.assertIn('不喜欢蓝色', active[0][1])
        self.assertTrue(any(json.loads(row[2]).get('status') == 'superseded' for row in rows), rows)
        self.assertFalse(any('123456' in (row[0] or '') for row in raw), raw)
        self.assertTrue(any('[已隐去敏感信息]' in (row[0] or '') for row in raw), raw)
        self.assertEqual(fts, [], '敏感信息不得进入 FTS')

    def test_forget_tombstone_survives_replay_and_correction_archives_derived(self):
        tools_dir = str(ROOT / 'runtime' / 'fish_runtime' / 'tools')
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import memory_correct as mc2  # noqa: E402
        old_db = mc2.DB
        try:
            mc2.DB = self.db
            iso = '2026-12-18T10:00:00.000Z'
            turns = self._turns([{'user': '我叫小明。我喜欢苹果。', 'assistant': '记住啦', 'created_at': iso, 'idempotencyKey': 'f1'}])
            cursor = os.path.join(self.tmp.name, 'cursor.json')
            r = mc.consume_dsh_turns(turns, cursor, self.db)
            self.assertTrue(r.get('ok'), r)
            con = sqlite3.connect(self.db)
            facts = con.execute("SELECT id, doc_id, json_extract(metadata,'$.kind') FROM documents WHERE json_extract(metadata,'$.source')='dsh_memory'").fetchall()
            by_kind = {row[2]: row for row in facts}
            forget_id, fact_doc = by_kind['preference'][0], by_kind['preference'][1]
            keep_doc = by_kind['profile'][1]
            raw_id, raw_doc = con.execute("SELECT id, doc_id FROM documents WHERE json_extract(metadata,'$.source')='dsh_turn' LIMIT 1").fetchone()
            con.close()
            forgot = mc2.forget(forget_id, '用户要求遗忘')
            self.assertTrue(forgot.get('ok'), forgot)
            os.remove(cursor)
            r2 = mc.consume_dsh_turns(turns, cursor, self.db)
            self.assertTrue(r2.get('ok'), r2)
            con = sqlite3.connect(self.db)
            self.assertEqual(con.execute('SELECT COUNT(*) FROM documents WHERE doc_id=?', (fact_doc,)).fetchone()[0], 0, '遗忘的事实不得被回放复活')
            self.assertEqual(con.execute('SELECT COUNT(*) FROM memory_tombstones WHERE doc_id=?', (fact_doc,)).fetchone()[0], 1)
            con.close()
            # 纠正原始轮次：派生事实一并归档，并从纠正文本重新抽取
            fixed = mc2.apply_fix(raw_id, '我叫小刚。', '用户纠正姓名')
            self.assertTrue(fixed.get('ok'), fixed)
            con = sqlite3.connect(self.db)
            old_fact = con.execute("SELECT json_extract(metadata,'$.status'), json_extract(metadata,'$.archived_reason') FROM documents WHERE doc_id=?", (keep_doc,)).fetchone()
            new_fact = con.execute("SELECT text FROM documents WHERE json_extract(metadata,'$.derived_from')=? AND json_extract(metadata,'$.status')='active'", (fixed['new_id'],)).fetchall()
            con.close()
            self.assertEqual(old_fact, ('archived', 'memory_correct_parent'))
            self.assertTrue(any('小刚' in (x[0] or '') for x in new_fact), new_fact)
        finally:
            mc2.DB = old_db

    def test_correct_rejects_inactive_and_find_escapes_wildcards(self):
        tools_dir = str(ROOT / 'runtime' / 'fish_runtime' / 'tools')
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import memory_correct as mc2  # noqa: E402
        old_db = mc2.DB
        try:
            mc2.DB = self.db
            mw.write({'op': 'insert', 'db': self.db, 'runId': 'pct', 'row': {'doc_id': 'pct', 'text': '折扣100%', 'metadata': {'status': 'active', 'source': 'test'}}})
            mw.write({'op': 'insert', 'db': self.db, 'runId': 'plain', 'row': {'doc_id': 'plain', 'text': '普通内容', 'metadata': {'status': 'active', 'source': 'test'}}})
            self.assertEqual([x['id'] for x in mc2.find('%')], [1], 'LIKE 通配符必须按字面转义')
            self.assertEqual(mc2.find('_'), [], '下划线必须按字面匹配')
            rid = mc2.find('普通')[0]['id']
            first = mc2.apply_fix(rid, '第一次纠正', '测试')
            self.assertTrue(first.get('ok'), first)
            again = mc2.apply_fix(rid, '第二次纠正', '测试')
            self.assertFalse(again.get('ok'), '已归档的旧记忆不得再次被纠正')
        finally:
            mc2.DB = old_db


if __name__ == '__main__':
    unittest.main()
