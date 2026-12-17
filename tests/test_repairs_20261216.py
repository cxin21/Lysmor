# -*- coding: utf-8 -*-
"""2026-12-16 修复批次的回归护栏（静态/纯函数层面，不依赖服务在跑）。

覆盖：
  1. 健康门禁必须探现役聊天端口 8791，不得再探退役的 8001
  2. 出画后端路径来自插件配置（art 段）而非硬编码机器路径；产物落 DATA 根
  3. preflight 的 Python 下限与实际运行相符（3.11）
  4. open_entry 在缺根 config.json 时回落到插件配置端口
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _load(path, name):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class HealthGatePortTests(unittest.TestCase):
    def test_fullstack_health_probes_current_chat_port(self):
        src = (ROOT / 'tools' / 'fullstack_health.py').read_text(encoding='utf-8')
        self.assertIn('(8791, "/api/health")', src)
        self.assertNotIn('(8001, "/api/health")', src)

    def test_desktop_health_gate_probes_current_chat_port(self):
        src = (ROOT / 'desktop' / 'app.py').read_text(encoding='utf-8')
        self.assertIn('(8791, "/api/health")', src)
        self.assertNotIn('(8001, "/api/health")', src)


class ArtConfigTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self._old = {k: os.environ.get(k) for k in ('LYSMOR_COMPANION_DIR', 'LYSMOR_DATA_DIR', 'LYSMOR_GALLERY', 'LYSMOR_COMFY_ROOT')}
        cfg_dir = Path(self.tmp.name) / 'cfg'
        cfg_dir.mkdir()
        (cfg_dir / 'config.json').write_text(json.dumps({
            'art': {'comfyRoot': r'D:\\FakeComfy', 'model': 'x.safetensors'},
        }), encoding='utf-8')
        os.environ['LYSMOR_COMPANION_DIR'] = str(cfg_dir)
        os.environ['LYSMOR_DATA_DIR'] = self.tmp.name
        for k in ('LYSMOR_GALLERY', 'LYSMOR_COMFY_ROOT'):
            os.environ.pop(k, None)
        self.m = _load(ROOT / 'code' / 'art' / 'make_art.py', 'make_art_test_%d' % id(self))

    def tearDown(self):
        for k, v in self._old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def test_paths_come_from_plugin_config(self):
        self.assertEqual(str(self.m.COMFY_ROOT), r'D:\FakeComfy')
        self.assertEqual(self.m.COMFY_MAIN, Path(r'D:\FakeComfy') / 'ComfyUI' / 'main.py')
        self.assertEqual(self.m.MODEL, 'x.safetensors')

    def test_gallery_follows_data_root(self):
        # 产物与 8002 画廊、鱼脑 /art/<file> 同根（以前写死 code/art/gallery，永远不出现）
        self.assertEqual(self.m.GALLERY, Path(self.tmp.name) / 'art' / 'gallery')

    def test_missing_backend_is_readable_not_traceback(self):
        st = self.m.backend_status()
        self.assertFalse(st['ok'])
        self.assertIn('art.comfyRoot', st['hint'])


class PreflightFloorTests(unittest.TestCase):
    def test_min_py_matches_running_311(self):
        src = (ROOT / 'preflight.py').read_text(encoding='utf-8')
        self.assertIn('MIN_PY = (3, 11)', src)


class OpenEntryPluginFallbackTests(unittest.TestCase):
    def test_cfg_from_plugin_reads_panels_and_bridge(self):
        oe = _load(ROOT / 'open_entry.py', 'open_entry_test')
        tmp = tempfile.TemporaryDirectory()
        try:
            cfg = Path(tmp.name) / 'config.json'
            cfg.write_text(json.dumps({'bridge': {'port': 8791}, 'panels': {'gallery': 8002, 'hub': 8009}}), encoding='utf-8')
            old = oe.plugin_config_path
            oe.plugin_config_path = lambda: str(cfg)
            try:
                got = oe.cfg_from_plugin()
            finally:
                oe.plugin_config_path = old
            self.assertEqual(got['ports']['chat'], 8791)
            self.assertEqual(got['ports']['gallery'], 8002)
            self.assertEqual(got['ports']['hands'], 8010)
        finally:
            tmp.cleanup()


if __name__ == '__main__':
    unittest.main()