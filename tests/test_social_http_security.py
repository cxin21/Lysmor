# -*- coding: utf-8 -*-
"""B-2: 社交 API/静态页面不能被跨站读取或写入。

真实 ThreadingHTTPServer + urllib + 临时 data_root；不触碰真实 data/。
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / "runtime" / "fish_runtime" / "lifekernel"
RT = ROOT / "runtime" / "fish_runtime"
TESTS_DIR = Path(__file__).resolve().parent
for _p in (str(LK), str(RT), str(TESTS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import mood_prompt_core as mpc  # noqa: E402
from social import migrate_from_legacy  # noqa: E402
from _isolation import isolated_webchat  # noqa: E402


def _header(headers, name):
    want = name.lower()
    for k, v in (headers or {}).items():
        if str(k).lower() == want:
            return v
    return None


class SocialHttpSecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="lysmor-social-http-security-")
        persona_dir = os.path.join(cls.tmp, "state", "persona")
        state_dir = os.path.join(cls.tmp, "lifekernel", "state")
        os.makedirs(persona_dir, exist_ok=True)
        os.makedirs(state_dir, exist_ok=True)
        with open(os.path.join(persona_dir, "identity.txt"), "w", encoding="utf-8") as f:
            f.write("小满是一个虚拟女孩。\n")
        with open(os.path.join(state_dir, "life_state.json"), "w", encoding="utf-8") as f:
            json.dump(dict(mpc.DEFAULTS), f, ensure_ascii=False)
        res = migrate_from_legacy(cls.tmp, apply=True)
        assert res.get("applied"), res
        cls._env_saved = {k: os.environ.get(k) for k in
                          ("FISH_DATA_ROOT", "FISH_API_TOKEN_REQUIRE", "FISH_API_TOKEN")}
        for k in cls._env_saved:
            os.environ.pop(k, None)
        cls._ctx = isolated_webchat(cls.tmp)
        cls.w = cls._ctx.__enter__()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), cls.w.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    @classmethod
    def tearDownClass(cls):
        try:
            cls.httpd.shutdown()
            cls.httpd.server_close()
            cls.thread.join(timeout=5)
        finally:
            cls._ctx.__exit__(None, None, None)
            for k, v in cls._env_saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            shutil.rmtree(cls.tmp, ignore_errors=True)

    def _req(self, method, path, headers=None, body=None):
        hdrs = dict(headers or {})
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=hdrs)
        try:
            with self.opener.open(req, timeout=10) as r:
                return r.status, dict(r.headers.items()), r.read()
        except urllib.error.HTTPError as e:
            try:
                payload = e.read()
            finally:
                e.close()
            return e.code, dict(e.headers.items()), payload

    def _assert_no_wildcard_cors(self, headers):
        self.assertNotEqual(_header(headers, "Access-Control-Allow-Origin"), "*")

    def _snapshot_text(self):
        code, headers, raw = self._req("GET", "/api/social/snapshot")
        self.assertEqual(code, 200, raw[:300])
        self._assert_no_wildcard_cors(headers)
        return raw.decode("utf-8")

    def test_evil_origin_options_get_post_rejected_without_cors(self):
        evil = "https://evil.example"
        code, headers, body = self._req("OPTIONS", "/api/social/address", {
            "Origin": evil,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, x-lysmor-owner",
        })
        self.assertEqual(code, 403, body[:200])
        self._assert_no_wildcard_cors(headers)
        self.assertIsNone(_header(headers, "Access-Control-Allow-Methods"))
        self.assertIsNone(_header(headers, "Access-Control-Allow-Headers"))

        code, headers, body = self._req("GET", "/api/social/snapshot", {"Origin": evil})
        self.assertEqual(code, 403, body[:200])
        self._assert_no_wildcard_cors(headers)
        self.assertNotIn(b"owner_id", body)
        self.assertIn(b"forbidden_origin", body)

        body_json = {"addressee": "p_owner", "direct": "被网页改称呼",
                     "intro": None, "layer": "confirmed"}
        code, headers, body = self._req("POST", "/api/social/address", {
            "Origin": evil, "X-Lysmor-Owner": "1",
        }, body_json)
        self.assertEqual(code, 403, body[:200])
        self._assert_no_wildcard_cors(headers)
        self.assertIn(b"forbidden_origin", body)
        self.assertNotIn("被网页改称呼", self._snapshot_text())

    def test_post_requires_owner_custom_header_even_same_origin(self):
        before = self._snapshot_text()
        payload = {"addressee": "p_owner", "direct": "无头改称呼",
                   "intro": None, "layer": "confirmed"}
        for hdrs in ({"Origin": self.base},
                     {"Origin": self.base, "X-Lysmor-Owner": "0"},
                     {"X-Lysmor-Owner": "yes"}):
            code, headers, body = self._req("POST", "/api/social/address", hdrs, payload)
            self.assertEqual(code, 403, body[:200])
            self._assert_no_wildcard_cors(headers)
            self.assertIn(b"owner_header_required", body)
        self.assertNotIn("无头改称呼", self._snapshot_text())
        self.assertEqual(before, self._snapshot_text())

    def test_same_origin_with_owner_header_post_succeeds(self):
        payload = {"addressee": "p_owner", "direct": "同源新称呼",
                   "intro": None, "layer": "confirmed"}
        code, headers, body = self._req("POST", "/api/social/address", {
            "Origin": self.base, "X-Lysmor-Owner": "1",
        }, payload)
        self.assertEqual(code, 200, body[:300])
        data = json.loads(body.decode("utf-8"))
        self.assertTrue(data.get("ok"), data)
        self._assert_no_wildcard_cors(headers)
        self.assertIn("同源新称呼", self._snapshot_text())

        # GET without Origin (local same-origin tool/browser fetch) is accepted
        # and still never gets wildcard CORS.
        code, headers, body = self._req("GET", "/api/social/snapshot")
        self.assertEqual(code, 200)
        self._assert_no_wildcard_cors(headers)

        # GET carrying the exact same Origin is accepted, still no ACAC:*.
        code, headers, body = self._req("GET", "/api/social/snapshot", {"Origin": self.base})
        self.assertEqual(code, 200)
        self._assert_no_wildcard_cors(headers)

    def test_host_must_be_loopback(self):
        code, headers, body = self._req("GET", "/api/social/snapshot",
                                       {"Host": "evil.example"})
        self.assertEqual(code, 403, body[:200])
        self._assert_no_wildcard_cors(headers)
        self.assertIn(b"forbidden_host", body)
        self.assertNotIn(b"owner_id", body)

        code, headers, body = self._req("POST", "/api/social/address", {
            "Host": "127.0.0.1.evil.example:%d" % self.port,
            "Origin": self.base, "X-Lysmor-Owner": "1",
        }, {"addressee": "p_owner", "direct": "坏 Host",
            "intro": None, "layer": "confirmed"})
        self.assertEqual(code, 403, body[:200])
        self._assert_no_wildcard_cors(headers)
        self.assertNotIn("坏 Host", self._snapshot_text())

        # localhost is loopback too, but Origin must match its Host.
        code, headers, body = self._req("GET", "/api/social/snapshot", {
            "Host": "localhost:%d" % self.port,
            "Origin": "http://localhost:%d" % self.port,
        })
        self.assertEqual(code, 200, body[:200])
        self._assert_no_wildcard_cors(headers)

        # bracketed IPv6 loopback Host/Origin parse correctly.
        code, headers, body = self._req("GET", "/api/social/snapshot", {
            "Host": "[::1]:%d" % self.port,
            "Origin": "http://[::1]:%d" % self.port,
        })
        self.assertEqual(code, 200, body[:200])
        self._assert_no_wildcard_cors(headers)

    def test_rejected_host_post_with_body_is_stable_repeatedly(self):
        # Regression for Windows ConnectionAbortedError: a rejected POST must
        # have its small body drained before the 403/close, otherwise closing
        # the socket with unread bytes resets the client before it reads 403.
        payload = {"addressee": "p_owner", "direct": "坏 Host 重复",
                   "intro": None, "layer": "confirmed"}
        before = self._snapshot_text()
        for _ in range(12):
            code, headers, body = self._req("POST", "/api/social/address", {
                "Host": "127.0.0.1.evil.example:%d" % self.port,
                "Origin": self.base, "X-Lysmor-Owner": "1",
            }, payload)
            self.assertEqual(code, 403, body[:200])
            self.assertIn(b"forbidden_host", body)
            self._assert_no_wildcard_cors(headers)
        self.assertEqual(before, self._snapshot_text())

    def test_origin_scheme_or_host_mismatch_rejected(self):
        for origin in ("https://127.0.0.1:%d" % self.port,
                       "http://localhost:%d" % self.port,
                       "http://127.0.0.1:%d" % (self.port + 1),
                       "null"):
            code, headers, body = self._req("GET", "/api/social/snapshot", {"Origin": origin})
            self.assertEqual(code, 403, (origin, body[:200]))
            self._assert_no_wildcard_cors(headers)
            self.assertIn(b"forbidden_origin", body)

    def test_social_static_pages_reject_evil_origin_and_emit_no_wildcard(self):
        for path in ("/social", "/social.html", "/social.js", "/social.css"):
            code, headers, body = self._req("GET", path, {"Origin": "https://evil.example"})
            self.assertEqual(code, 403, (path, body[:200]))
            self._assert_no_wildcard_cors(headers)
        code, headers, body = self._req("GET", "/social")
        self.assertEqual(code, 200)
        self.assertIn("text/html", (_header(headers, "Content-Type") or ""))
        self._assert_no_wildcard_cors(headers)
        code, headers, body = self._req("GET", "/social.js")
        self.assertEqual(code, 200)
        self._assert_no_wildcard_cors(headers)

    def test_non_social_endpoints_keep_legacy_cors(self):
        code, headers, body = self._req("GET", "/api/health", {"Origin": "https://evil.example"})
        self.assertEqual(code, 200)
        self.assertEqual(_header(headers, "Access-Control-Allow-Origin"), "*")
        code, headers, body = self._req("OPTIONS", "/api/turn", {
            "Origin": "https://evil.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        })
        self.assertEqual(code, 204)
        self.assertEqual(_header(headers, "Access-Control-Allow-Origin"), "*")
        self.assertEqual(_header(headers, "Access-Control-Allow-Headers"), "Content-Type")

    def test_prompt_fragment_is_protected_like_social_api(self):
        # H-7: /api/prompt-fragment 返回账本解析后的称呼/关系与 PAD/情绪状态，
        # 必须和 /api/social/* 同级保护：evil Origin 403 且无通配 CORS。
        evil = "https://evil.example"
        code, headers, body = self._req("GET", "/api/prompt-fragment?text=hello",
                                       {"Origin": evil})
        self.assertEqual(code, 403, body[:200])
        self._assert_no_wildcard_cors(headers)
        self.assertIsNone(_header(headers, "Access-Control-Allow-Origin"))
        self.assertIn(b"forbidden_origin", body)
        self.assertNotIn("称呼与关系".encode("utf-8"), body)
        self.assertNotIn(b"PAD", body)

        code, headers, body = self._req("OPTIONS", "/api/prompt-fragment", {
            "Origin": evil,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "content-type",
        })
        self.assertEqual(code, 403, body[:200])
        self.assertIsNone(_header(headers, "Access-Control-Allow-Origin"))
        self.assertIsNone(_header(headers, "Access-Control-Allow-Methods"))
        self.assertIsNone(_header(headers, "Access-Control-Allow-Headers"))

        # 非回环 Host 也拒绝且不泄漏内容。
        code, headers, body = self._req("GET", "/api/prompt-fragment?text=hello",
                                       {"Host": "evil.example"})
        self.assertEqual(code, 403, body[:200])
        self.assertIsNone(_header(headers, "Access-Control-Allow-Origin"))
        self.assertIn(b"forbidden_host", body)

        # 无 Origin 的 loopback 本机请求（DSH bridge / 本机页面）保持 200，内容正常，
        # 且成功响应同样不带通配 CORS；GET 不需要 X-Lysmor-Owner。
        code, headers, body = self._req("GET", "/api/prompt-fragment?text=hello")
        self.assertEqual(code, 200, body[:300])
        self.assertIsNone(_header(headers, "Access-Control-Allow-Origin"))
        data = json.loads(body.decode("utf-8"))
        self.assertTrue(data.get("ok"), data)
        self.assertIn("mood", data)
        self.assertIn("address", data)
        self.assertIn("【称呼与关系", data.get("address") or "")
        self.assertIn("PAD", data.get("mood") or "")

        # 精确同源 loopback 请求也 200，仍无通配 CORS。
        code, headers, body = self._req("GET", "/api/prompt-fragment?text=hello",
                                       {"Origin": self.base})
        self.assertEqual(code, 200, body[:300])
        self.assertIsNone(_header(headers, "Access-Control-Allow-Origin"))
        data = json.loads(body.decode("utf-8"))
        self.assertTrue(data.get("ok"), data)
        self.assertIn("【称呼与关系", data.get("address") or "")


if __name__ == "__main__":
    unittest.main()
