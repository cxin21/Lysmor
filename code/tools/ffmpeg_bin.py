# -*- coding: utf-8 -*-
"""ffmpeg 定位：PATH 找不到时再查常见安装位置。

2026-12-16：winget 装完 ffmpeg 只往 PATH 里加了「命令别名」（WinGet\\Links），
已在运行的进程与旧 shell 的 PATH 不含它 —— 于是 local_tts.available() 仍判 False、
视频语音继续降级成纯文字，而磁盘上 ffmpeg 明明存在。这里把「只认 PATH」
升级成「PATH + 常见安装位置」。
"""
from __future__ import annotations

import glob
import os
import shutil


def find_ffmpeg():
    """返回可用的 ffmpeg 可执行文件路径；找不到返回 None（调用方自己决定降级）。"""
    env = os.environ.get("LYSMOR_FFMPEG")
    if env and os.path.isfile(env):
        return env
    hit = shutil.which("ffmpeg")
    if hit:
        return hit
    cands = []
    local = os.environ.get("LOCALAPPDATA") or ""
    if local:
        cands.append(os.path.join(local, "Microsoft", "WinGet", "Links", "ffmpeg.exe"))
        cands += sorted(glob.glob(os.path.join(
            local, "Microsoft", "WinGet", "Packages", "Gyan.FFmpeg*", "**", "bin", "ffmpeg.exe"),
            recursive=True), reverse=True)
    pf = os.environ.get("ProgramFiles") or r"C:\Program Files"
    cands += [os.path.join(pf, "ffmpeg", "bin", "ffmpeg.exe"), r"C:\ffmpeg\bin\ffmpeg.exe"]
    for c in cands:
        if c and os.path.isfile(c):
            return c
    return None


FFMPEG = find_ffmpeg()
