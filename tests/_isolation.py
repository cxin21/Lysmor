# -*- coding: utf-8 -*-
"""测试隔离：把 standalone_webchat 里**在 import 时就绑定**的路径常量重绑到临时目录。

为什么必须有（2026-12-16 真实事故）：
  那些常量是 `os.path.join(DATA_ROOT, ...)` 在模块 import 时求值的。
  discover 模式下**第一个** import standalone_webchat 的测试模块决定了它们的值；
  其它测试再设 LYSMOR_DATA_DIR 已经晚了 —— 于是：
    · `_log_chat_appraisal` 把 112 条假事件（t=1000.0）写进真实 `data/state/mood_events.jsonl`；
    · 现役 8791 反复消费这些假事件 → 她的效价被拉到 **-0.989**、多巴胺/皮质醇顶到 1.0。

用法（测试 setUpClass 里）：
    from _isolation import rebind_paths
    cls._saved = rebind_paths(w, cls.tmp.name)
tearDownClass 里：
    restore_paths(w, cls._saved)
"""
from __future__ import annotations

import contextlib
import os

#: 需要重绑的模块级路径常量（不存在于模块里的会自动跳过）
PATH_CONSTANTS = (
    "STATE",
    "MEMDB",
    "HOUSE_EVENTS",
    "MOOD_EVENTS_CURSOR",
    "RUNTIME_EVENTS_LOG",
    "PROACTIVE_LOG",
    "BEHAVIOR_LOG",
    "OUTCOME_LOG",
    "OUTCOME_PENDING",
    "FIELD_BASELINE",
    "MAINT_STATE",
    "LIFE_HEALTH_FILE",
    "KERNEL_QUEUE_CURSOR",
)


def rebind_paths(module, root):
    """把所有路径常量搬到 root 下（**保留相对 DATA_ROOT 的子目录结构**）。

    例：data/state/mood_events.jsonl -> <root>/state/mood_events.jsonl
    返回 {name: old_value} 供还原。
    """
    saved = {}
    data_root = str(getattr(module, "DATA_ROOT", "") or "")
    for name in PATH_CONSTANTS:
        if not hasattr(module, name):
            continue
        old = getattr(module, name)
        if not isinstance(old, str):
            continue
        saved[name] = old
        if data_root:
            try:
                rel = os.path.relpath(old, data_root)
            except ValueError:
                rel = os.path.basename(old)
            if rel.startswith(".."):
                rel = os.path.basename(old)
        else:
            rel = os.path.basename(old)
        setattr(module, name, os.path.join(root, rel))
    return saved


def restore_paths(module, saved):
    """还原 rebind_paths 保存的旧值。"""
    for name, value in (saved or {}).items():
        setattr(module, name, value)

#: 快照/还原时一并覆盖的模块级“根”常量（DATA_ROOT 改了等于所有路径都漂）
SNAPSHOT_EXTRA = ("DATA_ROOT",)


def snapshot_module(module):
    """在 reload 之前采集模块的根常量 + 全部路径常量。"""
    snap = {}
    for name in SNAPSHOT_EXTRA + PATH_CONSTANTS:
        if hasattr(module, name):
            snap[name] = getattr(module, name)
    return snap


def restore_module(module, snap):
    """还原 snapshot_module 的结果（reload 会就地改同一个模块对象，直接回写属性即可）。"""
    for name, value in (snap or {}).items():
        try:
            setattr(module, name, value)
        except Exception:  # noqa: BLE001
            pass


def _is_under(path, root):
    """path 是否在 root 之下（用 commonpath，避免 startswith 把 /tmp-evil 误判成 /tmp）。"""
    try:
        # Windows 下盘符/目录名大小写不敏感：两边都 normcase 再比（蓝军 batch20：
        # 之前只给 root 做了 lower()，realpath 保留大小写 → 判等恒 False）
        return os.path.normcase(os.path.commonpath([os.path.realpath(path), os.path.realpath(root)])) == os.path.normcase(os.path.realpath(root))
    except (OSError, ValueError):
        return False

@contextlib.contextmanager
def isolated_webchat(root, fish_root=None):
    """把 standalone_webchat 整体切到临时数据根，**退出时 reload 回真实状态**。

    为什么不是「挨个还原属性」（蓝军 batch18 判 FAILED 的那条）：
      模块里由 DATA_ROOT 派生出来的路径常量有 31 个，还有绑定了路径的对象
      （OUTCOME_TRACKER 之类）——枚举还原永远漏。正确做法是：
        进入时设好 env → reload（所有派生常量按新 DATA_ROOT 重建）
        退出时还原 env → **再 reload**（所有派生常量按真实 DATA_ROOT 重建）
    这样不需要知道有哪些派生量。

    用法：
        with isolated_webchat(tmpdir) as w:
            w._auto_sleep(now)
            ...
    """
    import importlib
    keys = ('LYSMOR_DATA_DIR', 'FISH_ROOT')
    saved = {k: os.environ.get(k) for k in keys}
    # 自己保证模块可见（测试可能从任意 cwd 跑，不能依赖调用方先插 sys.path）
    import sys as _sys_iso
    _root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for _p in (os.path.join(_root, 'runtime', 'fish_runtime', 'lifekernel'),
               os.path.join(_root, 'runtime', 'fish_runtime')):
        if _p not in _sys_iso.path:
            _sys_iso.path.insert(0, _p)
    import standalone_webchat as w   # noqa: F401  （先确保模块存在）
    try:
        os.environ['LYSMOR_DATA_DIR'] = str(root)
        if fish_root:
            os.environ['FISH_ROOT'] = str(fish_root)
        w = importlib.reload(w)
        yield w
    finally:
        import tempfile as _tempfile
        _tmp_root = os.path.realpath(_tempfile.gettempdir())   # 保持原大小写（normcase 交给 _is_under）
        for k, v in saved.items():
            # 防守（蓝军 batch18 的连锁泄漏）：要还原的值可能是**更早的测试留下的脏值**
            # （指向已删除的临时目录）。直接还原会让 reload 后的 DATA_ROOT 仍停在临时目录，
            # 于是下一个测试继承脏状态。这里校验：目录不存在、或在系统临时目录下 → 丢弃，
            # 让模块回到默认的真实数据根。
            drop = False
            if v is None:
                drop = True
            elif k == 'LYSMOR_DATA_DIR':
                try:
                    if (not os.path.isdir(v)) or _is_under(os.path.realpath(v), _tmp_root):
                        drop = True
                except (OSError, ValueError):
                    drop = True
            if drop:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        importlib.reload(w)   # 关键：按（已净化的）env 重建全部派生常量

