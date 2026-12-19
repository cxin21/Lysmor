# -*- coding: utf-8 -*-
"""E5: 生命面板 /api/state 的跨源读取防护（真实 HTTP，非 mock）。

- 恶意 Origin / 跨站 Sec-Fetch-Site / Origin: null / DNS rebinding Host -> 403，且响应不带 ACAO；
- 同源、本机跨端口回环 Origin、无 Origin 的本机服务调用 -> 200，且只有回环 Origin 才被回显（绝不通配 *）；
- 全程临时目录 + 临时 gate token，不读真实 data/。
"""
from __future__ import annotations

import http.client
import importlib.util
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GATE_SOURCE = ROOT / "code" / "tools" / "gate.py"
LIFEVIZ_SOURCE = ROOT / "code" / "lifeviz" / "server.py"


class LifevizCorsHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="lysmor-lifeviz-cors-")
        cls._env_saved = {k: os.environ.get(k) for k in
                          ("LYSMOR_GATE_TOKEN_FILE", "LYSMOR_DATA_DIR")}
        os.environ["LYSMOR_GATE_TOKEN_FILE"] = os.path.join(cls.tmp.name, "gate_token.txt")
        os.environ["LYSMOR_DATA_DIR"] = os.path.join(cls.tmp.name, "data")

        # 隔离加载 gate：不写仓库 data/gate_token.txt，也不污染其它测试对 gate 的预期
        cls._saved_gate = sys.modules.get("gate")
        gate_spec = importlib.util.spec_from_file_location("gate", GATE_SOURCE)
        gate_mod = importlib.util.module_from_spec(gate_spec)
        assert gate_spec.loader is not None
        sys.modules["gate"] = gate_mod
        gate_spec.loader.exec_module(gate_mod)
        cls.gate = gate_mod

        # lifeviz 自己会 import gate，命中上面 sys.modules 里的隔离实例
        lv_spec = importlib.util.spec_from_file_location("lysmor_lifeviz_server_e5_test", LIFEVIZ_SOURCE)
        lv = importlib.util.module_from_spec(lv_spec)
        assert lv_spec.loader is not None
        lv_spec.loader.exec_module(lv)
        cls.lv = lv

        # 状态文件全部指向临时目录，绝不读真实 data/
        os.makedirs(os.path.join(cls.tmp.name, "data", "state"), exist_ok=True)
        lv.MOOD = os.path.join(cls.tmp.name, "data", "state", "mood_state.json")
        lv.LIFE_STATE = os.path.join(cls.tmp.name, "data", "lifekernel", "state", "life_state.json")
        lv.TOKEN = os.path.join(cls.tmp.name, "data", "token_status.json")
        with open(lv.MOOD, "w", encoding="utf-8") as f:
            json.dump({"hunger": 0.42, "emotion_level": "平静", "energy": 0.7}, f)
        lv._MOOD_CORE = None

        cls.httpd = lv._mk_server("127.0.0.1", 0, lv.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        try:
            cls.httpd.shutdown()
            cls.httpd.server_close()
            cls.thread.join(timeout=5)
        finally:
            if cls._saved_gate is not None:
                sys.modules["gate"] = cls._saved_gate
            else:
                sys.modules.pop("gate", None)
            for k, v in cls._env_saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            cls.tmp.cleanup()

    def _get(self, path="/api/state", headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("GET", path, headers=dict(headers or {}))
            resp = conn.getresponse()
            body = resp.read()
            out = {}
            for k, v in resp.getheaders():
                out.setdefault(k.lower(), []).append(v)
            return resp.status, out, body
        finally:
            conn.close()

    @staticmethod
    def _first(headers, name):
        values = headers.get(name.lower())
        return values[0] if values else None

    def assert_no_cors(self, headers):
        self.assertIsNone(self._first(headers, "access-control-allow-origin"))
        allow = self._first(headers, "access-control-allow-methods")
        self.assertIsNone(allow)

    def assert_vary_origin(self, headers):
        values = headers.get("vary") or []
        tokens = [t.strip().lower() for v in values for t in v.split(",")]
        self.assertIn("origin", tokens)

    def test_cross_origin_get_is_rejected_without_acao(self):
        status, headers, body = self._get(headers={
            "Origin": "https://evil.example",
            "Sec-Fetch-Site": "cross-site",
        })
        self.assertEqual(status, 403)
        self.assert_no_cors(headers)
        self.assertNotIn(b'"hunger"', body)
        self.assertNotIn(b'"emotion_level"', body)

    def test_cross_site_no_cors_get_without_origin_is_rejected(self):
        # <img>/<script>/no-cors fetch 不发 Origin，但浏览器会带 Sec-Fetch-Site: cross-site
        status, headers, body = self._get(headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(status, 403)
        self.assert_no_cors(headers)
        self.assertNotIn(b'"hunger"', body)

    def test_null_origin_is_rejected(self):
        status, headers, body = self._get(headers={"Origin": "null", "Sec-Fetch-Site": "cross-site"})
        self.assertEqual(status, 403)
        self.assert_no_cors(headers)
        self.assertNotIn(b'"hunger"', body)

    def test_dns_rebinding_host_is_rejected(self):
        # 攻击者域名解析到 127.0.0.1：Host/Origin 都是 evil.example 且 Sec-Fetch-Site: same-origin
        status, headers, body = self._get(headers={
            "Host": "evil.example:8005",
            "Origin": "http://evil.example:8005",
            "Sec-Fetch-Site": "same-origin",
        })
        self.assertEqual(status, 403)
        self.assert_no_cors(headers)
        self.assertNotIn(b'"hunger"', body)

    def test_same_origin_get_works_and_echoes_origin(self):
        origin = "http://127.0.0.1:%d" % self.port
        status, headers, body = self._get(headers={
            "Origin": origin,
            "Sec-Fetch-Site": "same-origin",
        })
        self.assertEqual(status, 200)
        data = json.loads(body.decode("utf-8"))
        self.assertAlmostEqual(data["hunger"], 0.42, places=3)
        self.assertEqual(self._first(headers, "access-control-allow-origin"), origin)
        self.assertNotEqual(self._first(headers, "access-control-allow-origin"), "*")
        self.assert_vary_origin(headers)
        self.assertEqual(self._first(headers, "cache-control"), "no-store")

    def test_same_origin_browser_get_without_origin_header_has_no_acao(self):
        # 同源 GET 浏览器通常不发 Origin，只发 Sec-Fetch-Site: same-origin
        status, headers, body = self._get(headers={"Sec-Fetch-Site": "same-origin"})
        self.assertEqual(status, 200)
        self.assertAlmostEqual(json.loads(body.decode("utf-8"))["hunger"], 0.42, places=3)
        self.assert_no_cors(headers)
        self.assert_vary_origin(headers)

    def test_loopback_cross_port_origin_is_echoed(self):
        # 本机视频页 http://127.0.0.1:8003 读 8005：同主机不同端口（same-site），只回显该回环 Origin
        origin = "http://127.0.0.1:8003"
        status, headers, body = self._get(headers={
            "Origin": origin,
            "Sec-Fetch-Site": "same-site",
        })
        self.assertEqual(status, 200)
        self.assertIn(b'"hunger"', body)
        self.assertEqual(self._first(headers, "access-control-allow-origin"), origin)
        self.assert_vary_origin(headers)

    def test_local_native_get_without_browser_headers_has_no_cors(self):
        # 本机服务端调用（插件/视频/健康检查的 urllib/aiohttp）不带浏览器来源头
        status, headers, body = self._get()
        self.assertEqual(status, 200)
        self.assertAlmostEqual(json.loads(body.decode("utf-8"))["hunger"], 0.42, places=3)
        self.assert_no_cors(headers)
        self.assert_vary_origin(headers)

    def test_error_response_never_has_wildcard_cors(self):
        status, headers, body = self._get(path="/__e5_not_found__")
        self.assertEqual(status, 404)
        self.assert_no_cors(headers)
        self.assertNotIn(b'"hunger"', body)

    def test_source_has_no_wildcard_acao(self):
        source = LIFEVIZ_SOURCE.read_text(encoding="utf-8")
        self.assertNotIn('"Access-Control-Allow-Origin", "*"', source)
        self.assertNotIn("'Access-Control-Allow-Origin', '*'", source)


if __name__ == "__main__":
    unittest.main()
