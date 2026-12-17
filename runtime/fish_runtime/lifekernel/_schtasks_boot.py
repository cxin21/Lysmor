import sys, os, time, runpy, faulthandler
_here = os.path.dirname(os.path.abspath(__file__))
_f = open(os.path.join(_here, "_schtasks_run.log"), "a", encoding="utf-8", buffering=1)
_f.write("\n==== boot %s pid=%s ====\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), os.getpid()))
sys.stdout = _f
sys.stderr = _f
faulthandler.enable(_f)
try:
    runpy.run_path(os.path.join(_here, "standalone_webchat.py"), run_name="__main__")
finally:
    try:
        _f.write("==== exit ====\n")
    except Exception:
        pass
