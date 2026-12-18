# -*- coding: utf-8 -*-
"""每天 04:00 的维护链（原设计：巩固→反思→护栏→自我情绪→疤痕→状态→覆盖率）。

2026-12-16 修复（审计 a #9 相关）：
  1) 原来用硬编码 `data\\tools\\` 拼路径，而脚本早已搬到 `code/tools/` ——
     整条链**从来没跑起来过**（data/tools 不存在）。现在按 __file__ 找同目录。
  2) 原链里的 persona_consolidate / persona_reflect / she_state **全仓已不存在**
     （巩固/反思现在由常驻进程里的 _memory_consolidate 等承担）。
     这里**不假装它们跑过**：缺失的步骤明确打印 SKIP 并计入 missing。

用法：
    python persona_daily.py            # 跑所有还存在的步骤
    python persona_daily.py --check    # 只检查哪些步骤可用，不执行（安全）
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

STEPS = (
    ("persona_consolidate.py", ["--all"]),   # 已不存在（由常驻进程承担）
    ("persona_reflect.py", []),              # 已不存在
    ("persona_guard.py", []),
    ("self_emotion.py", []),
    ("scar_upgrade.py", []),
    ("she_state.py", []),                    # 已不存在
    ("social_daily.py", []),                 # 真实记忆/对话 → 社交提案（仅提案）
    ("check_snapshot_coverage.py", []),
)


def plan():
    """返回 (runnable, missing)：只按文件是否存在判断，不执行任何东西。"""
    runnable, missing = [], []
    for name, args in STEPS:
        path = os.path.join(HERE, name)
        (runnable if os.path.exists(path) else missing).append((name, args))
    return runnable, missing


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    runnable, missing = plan()
    if missing:
        print("SKIP（脚本不存在，不计入执行）：" + ", ".join(n for n, _ in missing))
    if "--check" in argv:
        print("可用 %d 步 / 缺失 %d 步" % (len(runnable), len(missing)))
        return 0 if runnable else 2
    if not runnable:
        print("没有任何可执行步骤——检查无效")
        return 2
    # 有些步骤「非 0 退出」是**报告**而非崩溃：check_snapshot_coverage 用 rc=1 表示 GAP。
    # 把它当失败会让整条链永远 rc=1（然后被周期维护每 10 分钟重试一次，白跑护栏）。
    REPORT_ONLY = {"check_snapshot_coverage.py"}
    failed, warned = [], []
    for name, args in runnable:
        cmd = [sys.executable, "-X", "utf8", os.path.join(HERE, name)] + args
        r = subprocess.run(cmd, capture_output=True, text=True,
                           encoding="utf-8", errors="replace")
        print("[%s] rc=%s" % (name, r.returncode))
        print(((r.stdout or "") + (r.stderr or ""))[-800:])
        if r.returncode != 0:
            if name in REPORT_ONLY:
                warned.append(name)
            else:
                failed.append(name)
    if warned:
        print("警告（报告类退出码，不算链失败）：" + ", ".join(warned))
    if failed:
        print("失败：" + ", ".join(failed))
        return 1
    print("完成：%d 步全部成功，%d 步缺失（已注明）" % (len(runnable), len(missing)))
    return 0


if __name__ == "__main__":
    sys.exit(main())