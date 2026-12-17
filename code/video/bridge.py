import json
import os
import time

try:
    import pending_store
except Exception:
    pending_store = None

ROOT = os.path.dirname(os.path.abspath(__file__))
# D-07：状态属于数据根，不属于代码目录。鱼脑读的是 data/video/video_recent.json，
# 而这里曾经写 code/video/video_recent.json —— 「她记得刚在视频里聊过什么」因此永久为空，
# 且读取失败被 LOG.debug 吞掉。统一走 paths.data_dir()（LYSMOR_DATA_DIR，缺省仓库 data/）。
from paths import data_dir as _data_dir

_STATE_DIR = os.path.join(_data_dir(), "video")
os.makedirs(_STATE_DIR, exist_ok=True)
VIDEO_PATH = os.path.join(_STATE_DIR, "video_recent.json")
LEGACY_CHAT_PATH = os.path.join(_STATE_DIR, "qq_recent.json")
PENDING_PATH = os.path.join(_STATE_DIR, "pending_memories.json")


def _migrate_old(legacy_basename: str, new_path: str) -> None:
    """旧位置的数据搬一次；新文件已存在则不覆盖（避免覆盖更新的记录）。"""
    old = os.path.join(ROOT, legacy_basename)
    try:
        if os.path.exists(old) and not os.path.exists(new_path):
            with open(old, encoding="utf-8") as f:
                data = json.load(f)
            items = data if isinstance(data, list) else []
            tmp = new_path + "." + str(os.getpid()) + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(items, f, ensure_ascii=False, indent=2)
            os.replace(tmp, new_path)
    except Exception:
        pass


_migrate_old("video_recent.json", VIDEO_PATH)
_migrate_old("qq_recent.json", LEGACY_CHAT_PATH)
_migrate_old("pending_memories.json", PENDING_PATH)


def _load(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save(path, items, keep=12):
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items[-keep:], f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


# 待处理队列要留得久一点：消费端偶尔卡住时，不能把还没总结的对话挤掉
PENDING_KEEP = 200


def load_video(n=6):
    return _load(VIDEO_PATH)[-n:]


def load_legacy(n=6):
    return _load(LEGACY_CHAT_PATH)[-n:]


def append_video(user, bot):
    items = _load(VIDEO_PATH)
    items.append({"time": time.time(), "user": user[:200], "bot": bot[:300]})
    _save(VIDEO_PATH, items)


def append_legacy(user, bot):
    items = _load(LEGACY_CHAT_PATH)
    items.append({"time": time.time(), "user": user[:200], "bot": bot[:300]})
    _save(LEGACY_CHAT_PATH, items)


def load_pending():
    if pending_store is not None:
        return pending_store.load(PENDING_PATH)
    return _load(PENDING_PATH)


def append_pending(summary, importance=0.6, source=None):
    items = _load(PENDING_PATH)
    item = {
        "time": time.time(),
        "summary": summary[:1500],
        "importance": max(0.0, min(1.0, float(importance))),
    }
    if source:
        item["source"] = str(source)[:40]
    if pending_store is not None:
        pending_store.append(item, PENDING_PATH)
        return
    if pending_store is not None:
        pending_store.append(item, PENDING_PATH)
        return
    items.append(item)
    _save(PENDING_PATH, items, PENDING_KEEP)


def append_pending_messages(messages, importance=0.5, source=None):
    items = _load(PENDING_PATH)
    clean = []
    for msg in messages:
        role = msg.get("role")
        content = (msg.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            clean.append({"role": role, "content": content[:500]})
    if not clean:
        return
    item = {
        "time": time.time(),
        "messages": clean,
        "importance": max(0.0, min(1.0, float(importance))),
    }
    if source:
        item["source"] = str(source)[:40]
    items.append(item)
    _save(PENDING_PATH, items, PENDING_KEEP)


def save_pending(items):
    if pending_store is not None:
        pending_store.save(items, PENDING_PATH)
        return
    _save(PENDING_PATH, items, PENDING_KEEP)


def format_recent(items, where, n=4):
    items = items[-n:]
    if not items:
        return ""
    lines = []
    for item in items:
        u = (item.get("user") or "").strip()
        b = (item.get("bot") or "").strip()
        if u:
            lines.append(f"你：{u[:120]}")
        if b:
            lines.append(f"TA：{b[:160]}")
    if not lines:
        return ""
    return f"【你们刚在{where}里聊过，只作参考，不要提同步】\n" + "\n".join(lines)
