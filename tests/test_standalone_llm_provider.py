"""LLM provider 选择回归测试。"""
from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

LK = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

from standalone_llm import default_provider_id, resolve  # noqa: E402


class ProviderSelectionTests(unittest.TestCase):
    def test_uses_configured_first_provider(self):
        cfg = {
            "provider": [{"id": "user-api", "provider_source_id": "user-source",
                          "model": "user-model"}],
            "provider_sources": [{"id": "user-source", "api_base": "https://example.invalid/v1",
                                  "key": []}],
        }
        self.assertEqual(default_provider_id(cfg), "user-api")

    def test_prefers_deepseek_when_present(self):
        cfg = {"provider": [{"id": "other"}, {"id": "deepseek/deepseek-flash"}]}
        self.assertEqual(default_provider_id(cfg), "deepseek/deepseek-flash")

    def test_env_override(self):
        cfg = {"provider": [{"id": "user-api"}]}
        with mock.patch.dict(os.environ, {"LYSMOR_LLM_PROVIDER": "user-api"}, clear=False):
            self.assertEqual(default_provider_id(cfg), "user-api")

    def test_missing_provider_raises(self):
        with self.assertRaises(KeyError):
            default_provider_id({"provider": []})

    def test_external_https_requires_consent_before_usable(self):
        """D-23 修正：旧名 test_generic_open_source_config_resolves 只断言 resolve() 能把
        外部 https + 有 key 的配置解析出来，等于把 D-16 之前的「外部 https 可解析即可用」
        写成期望（给 D-16 上反保险）。现行行为：resolve() 只做结构映射（provider/source
        与 api_base 合法性），能不能用由 _usable() 决定——外部 https 必须显式
        allow_external is True；没有同意时配置不可用（load_config 走 _usable）。
        """
        import standalone_llm

        cfg = {
            "provider": [{"id": "user-api", "provider_source_id": "user-source",
                          "model": "user-model"}],
            "provider_sources": [{"id": "user-source",
                                  "api_base": "https://llm.example.com/v1",
                                  "key": ["test-key"]}],
        }
        self.assertFalse(standalone_llm._usable(cfg), "无 allow_external 的外部 https 不可用")
        cfg["provider_sources"][0]["allow_external"] = True
        self.assertTrue(standalone_llm._usable(cfg), "显式 allow_external=True 后才可用")
        info = resolve(cfg, default_provider_id(cfg))
        self.assertEqual(info["provider_id"], "user-api")
        self.assertEqual(info["source_id"], "user-source")


class ExternalEndpointConsentTests(unittest.TestCase):
    """D-16：外部 https 端点必须显式 allow_external=True 才可用。

    以前任何 https + 有 key 都算可用 —— 文件被改/回落读到别的 config.json 就会把对话发到外网。
    """

    @staticmethod
    def _cfg(base, allow="unset"):
        src = {"id": "s", "api_base": base, "key": ["k"], "enable": True}
        if allow != "unset":
            src["allow_external"] = allow
        return {"default_provider": "p", "provider": [], "provider_sources": [src]}

    def setUp(self):
        import sys
        from pathlib import Path
        root = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime"
        for p in (str(root / "lifekernel"), str(root)):
            if p not in sys.path:
                sys.path.insert(0, p)
        import standalone_llm
        self.sl = standalone_llm

    def test_loopback_proxy_is_usable_without_consent(self):
        self.assertTrue(self.sl._usable(self._cfg("http://127.0.0.1:51049/__lysmor-companion/llm/v1")))

    def test_external_https_without_consent_is_rejected(self):
        self.assertFalse(self.sl._usable(self._cfg("https://api.deepseek.com/v1")))

    def test_external_https_with_consent_is_usable(self):
        self.assertTrue(self.sl._usable(self._cfg("https://api.deepseek.com/v1", True)))

    def test_truthy_non_bool_is_not_consent(self):
        for val in ("yes", 1, "true", [1]):
            self.assertFalse(self.sl._usable(self._cfg("https://api.deepseek.com/v1", val)),
                             "只有布尔 True 才算同意：%r" % (val,))

    def test_derive_from_plain_requires_consent(self):
        import json, os, tempfile
        with tempfile.TemporaryDirectory() as td:
            root = os.path.join(td, "a", "b")
            os.makedirs(root)
            with open(os.path.join(td, "config.json"), "w", encoding="utf-8") as f:
                json.dump({"llm": {"api_key": "sk-x", "base_url": "https://api.deepseek.com/v1", "model": "m"}}, f)
            target = os.path.join(root, "llm_config.json")
            self.assertIsNone(self.sl._derive_from_plain(target), "无 allow_external 不得回落外部端点")
            with open(os.path.join(td, "config.json"), "w", encoding="utf-8") as f:
                json.dump({"llm": {"api_key": "sk-x", "base_url": "https://api.deepseek.com/v1", "model": "m",
                                   "allow_external": True}}, f)
            got = self.sl._derive_from_plain(target)
            self.assertIsNotNone(got)
            self.assertEqual(got["provider_sources"][0]["api_base"], "https://api.deepseek.com/v1")


if __name__ == "__main__":
    unittest.main()
