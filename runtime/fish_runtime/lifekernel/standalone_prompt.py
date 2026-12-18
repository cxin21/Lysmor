# -*- coding: utf-8 -*-
"""P2-1：独立 prompt 预览。

不依赖 旧聊天后端，不调 LLM，不写 state/记忆。
读取 canonical state，用纯 prompt core 生成 bridge 会注入的同一段 prompt。

失败判据：
- canonical state 不存在/不是 object
- prompt 生成异常
- 与 bridge 同 state 的 prompt hash 不一致（人工对比时）
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import random
import sys

ROOT = os.environ.get("FISH_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_DATA = (os.environ.get("LYSMOR_DATA_DIR") or os.environ.get("FISH_DATA_ROOT")
         or os.environ.get("FISH_ROOT") or ROOT)
DEFAULT_STATE = os.path.join(_DATA, "lifekernel", "state", "life_state.json")
CORE = os.path.join(ROOT, "lifekernel", "mood_prompt_core.py")


def load_core(path: str):
    spec = importlib.util.spec_from_file_location("fish_prompt_core", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _social_data_root_for_state(state_path: str):
    """数据根按标准布局 <root>/lifekernel/state/life_state.json 推导；显式 env 优先，不传则不猜。"""
    if any(os.environ.get(k) for k in ("LYSMOR_DATA_DIR", "FISH_DATA_ROOT", "FISH_ROOT")):
        return None
    try:
        state_dir = os.path.dirname(os.path.abspath(state_path))
        if os.path.basename(state_dir) == "state" and os.path.basename(os.path.dirname(state_dir)) == "lifekernel":
            return os.path.dirname(os.path.dirname(state_dir))
    except (OSError, ValueError):
        pass
    return None


def build_prompt(state_path: str) -> str:
    try:
        with open(state_path, encoding="utf-8-sig") as f:
            state = json.load(f)
    except FileNotFoundError:
        # 2026-12-13：首次运行还没有 canonical state。以前直接 FileNotFoundError，
        # /api/send 每条消息都在这里断连；现在按出厂默认值生成提示词。
        state = {}
    if not isinstance(state, dict):
        raise ValueError("state 不是 object")
    mod = load_core(CORE)
    obj = mod.DafeiyuMood.__new__(mod.DafeiyuMood)
    obj.state_path = state_path
    obj.conf = {}
    _root = _social_data_root_for_state(state_path)
    if _root:
        obj.social_data_root = _root
    st = obj._load()
    # A#1：状态必须随真实时间演化，而不是冻结在最后一次落盘。
    # 读时积分（纯函数、不写盘）：隔了 28 小时再见她，语气就该和刚分开五分钟不同。
    try:
        import life_tick as _lt
        if isinstance(st, dict) and st:
            st = _lt.integrate(st)
    except Exception:  # noqa: BLE001
        pass  # 积分失败退回落盘基线，不阻断对话
    v, e, c, i, l, _ = obj._derived(st)
    target = obj._pick_target(v, e, c, i, l, st)
    return obj._prompt(st, target)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", default=DEFAULT_STATE)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--seed", type=int, default=None)
    args = ap.parse_args()
    if args.seed is not None:
        random.seed(args.seed)
    try:
        prompt = build_prompt(args.state)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(exc), "state": args.state},
                         ensure_ascii=False))
        return 2
    payload = {
        "ok": True,
        "state": os.path.abspath(args.state),
        "len": len(prompt),
        "sha256": hashlib.sha256(prompt.encode("utf-8")).hexdigest(),
        "prefix": prompt[:24],
    }
    if args.json:
        print(json.dumps(payload, ensure_ascii=False))
    else:
        print(json.dumps(payload, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
