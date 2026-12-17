# -*- coding: utf-8 -*-
"""读 JSON 的小工具：显式关闭文件句柄。

为什么要有它（2026-12-16）：全仓有很多 `json.load(open(path, encoding="utf-8"))` 写法——
表达式求值后文件对象没有引用，只能等 GC 回收；在长跑服务里这是句柄泄漏面，
Windows 上尤其容易出现「文件删不掉/被锁」。这里统一成 with 语句。

语义与原来完全一致：文件不存在照样抛 FileNotFoundError，不吞异常。
"""
from __future__ import annotations

import json


def read_json(path, encoding="utf-8"):
    """读一个 JSON 文件（显式关闭）。失败照常抛，不返回假数据。"""
    with open(path, encoding=encoding) as f:
        return json.load(f)


def read_json_or(path, default=None, encoding="utf-8"):
    """读不到时返回 default（仅在调用方明确要「可选文件」时用）。"""
    try:
        return read_json(path, encoding=encoding)
    except (OSError, ValueError):
        return default