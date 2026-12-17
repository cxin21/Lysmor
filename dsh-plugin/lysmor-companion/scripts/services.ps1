<#
  Lysmor 后端服务守护脚本（脱离宿主进程树，dsh web / 桌面端重启都不会带走这些进程）

  用法：
    pwsh -File services.ps1 status     # 只探测端口，不启停
    pwsh -File services.ps1 start      # 启动未在监听的服务（幂等）
    pwsh -File services.ps1 restart    # 先停再启（只停本脚本登记的端口占用进程）
    pwsh -File services.ps1 stop       # 停止监听这些端口的进程

  为什么用 Win32_Process.Create 而不是 Start-Process / cmd start：
    后者创建的子进程仍在调用者的 Job Object 里，dsh 宿主退出/重启会整树终止（本项目实测过），
    服务就随宿主一起没了。Win32_Process.Create 由 WMI 服务创建进程，不在宿主 Job 树内。
#>
param([ValidateSet('status','start','stop','restart')][string]$Action = 'status')

$ErrorActionPreference = 'Stop'
# 从脚本目录向上找仓库根（特征：同时有 runtime\fish_runtime 与 code 目录），不写死层级
$RepoRoot = $PSScriptRoot
while ($RepoRoot -and -not ((Test-Path (Join-Path $RepoRoot 'runtime\fish_runtime')) -and (Test-Path (Join-Path $RepoRoot 'code')))) {
  $parent = Split-Path -Parent $RepoRoot
  if ($parent -eq $RepoRoot -or -not $parent) { throw "找不到仓库根：从 $PSScriptRoot 向上没有同时包含 code 与 runtime\fish_runtime 的目录" }
  $RepoRoot = $parent
}

$Services = @(
  @{ Name='gallery'; Port=8002; Dir='code\art';                      Script='gallery_server.py' },
  @{ Name='lifeviz'; Port=8005; Dir='code\lifeviz';                  Script='server.py' },
  @{ Name='brainviz';Port=8006; Dir='code\brainviz';                 Script='server.py' },
  @{ Name='houseviz';Port=8007; Dir='code\houseviz';                 Script='server.py' },
  @{ Name='hub';     Port=8009; Dir='code\hub';                      Script='server.py' },
  @{ Name='hands';   Port=8010; Dir='code\lab\hands';                Script='hands_server.py' },
  @{ Name='video';   Port=8003; Dir='code\video';                    Script='server.py' },
  # 两根分离（standalone_webchat.py 的 DATA_ROOT 契约）：
  #   FISH_ROOT   = 代码根（找 lifekernel/mood_prompt_core.py、tools、lab），必须是 runtime\fish_runtime
  #   LYSMOR_DATA_DIR = 数据根（人格 data/state/persona、生命状态 data/lifekernel/state、记忆 data/livingmemory）
  # 以前把 FISH_ROOT 指到 data 会直接报 mood_prompt_core.py 找不到；不设则读 runtime 下的空库、召回恒 0。
  # D-05：主动消息的「后果学习」以前整条链默认关闭（LYSMOR_OUTCOME_* 没有任何启动方注入），
  # 于是标记 pending / 被忽略收敛 / 反馈事件全是 no-op，「被忽略就少说点」永远不生效。
  # 依据 docs/research-c-emotion-proactive.md §3.3.5（连续未回应必须降频，而不是继续打扰）。
  # OUTCOME_APPLY 额外把 proactive_feedback 写进 house 事件流，供面板与复盘取证。
  @{ Name='fish';    Port=8791; Dir='runtime\fish_runtime\lifekernel'; Script='standalone_webchat.py'; Env=('set FISH_ROOT=' + (Join-Path $RepoRoot 'runtime\fish_runtime') + '&& set LYSMOR_OUTCOME_ENABLED=1&& set LYSMOR_OUTCOME_APPLY=1') }
)

function Resolve-Python {
  # Windows 上 python.exe 常被 Microsoft Store 的「应用执行别名」占位：调用只打印
  # "Python was not found"、退出码非 0。所以必须实跑一次校验，不能只看命令是否存在。
  function Test-RealPython([string]$exe) {
    if (-not $exe -or -not (Test-Path $exe)) { return $false }
    if ($exe -like '*\WindowsApps\*') { return $false }
    try {
      $v = & $exe -c "import sys;print(sys.executable)" 2>$null
      if ($LASTEXITCODE -eq 0 -and $v -and ($v.Trim() -match 'python(\.exe)?$')) { return $true }
    } catch { }
    return $false
  }
  $candidates = New-Object System.Collections.ArrayList
  if ($env:LYSMOR_PYTHON) { [void]$candidates.Add($env:LYSMOR_PYTHON) }
  $cmd = Get-Command python.exe -ErrorAction SilentlyContinue
  if ($cmd) { [void]$candidates.Add($cmd.Source) }
  $py = Get-Command py.exe -ErrorAction SilentlyContinue
  if ($py) {
    $real = & $py.Source -3 -c "import sys;print(sys.executable)" 2>$null
    if ($LASTEXITCODE -eq 0 -and $real) { [void]$candidates.Add($real.Trim()) }
  }
  # 从别的宿主（如 run_code 的空 env）调用时 LOCALAPPDATA 可能是 null，
  # Join-Path 会直接抛错把整个脚本打断；这里退回 USERPROFILE 约定路径。
  $localAppData = $env:LOCALAPPDATA
  if (-not $localAppData) { $localAppData = Join-Path $env:USERPROFILE 'AppData\Local' }
  $pydir = Join-Path $localAppData 'Programs\Python'
  if ($localAppData -and (Test-Path $pydir)) {
    Get-ChildItem $pydir -Filter python.exe -Recurse -ErrorAction SilentlyContinue |
      Sort-Object FullName -Descending | ForEach-Object { [void]$candidates.Add($_.FullName) }
  }
  foreach ($c in $candidates) { if (Test-RealPython $c) { return (Resolve-Path $c).Path } }
  throw '找不到可用的 Python 解释器：请设置 LYSMOR_PYTHON 指向真实 python.exe（不要用 WindowsApps 的 Store 占位）'
}

function Test-Port([int]$Port) {
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(600)) { return $false }
    $client.EndConnect($iar)
    return $true
  } catch { return $false } finally { $client.Close() }
}

function Get-ListenerPid([int]$Port) {
  $line = (netstat -ano | Select-String -Pattern (":$Port\s") | Select-String -Pattern 'LISTENING' | Select-Object -First 1)
  if (-not $line) { return $null }
  $parts = ($line.ToString().Trim() -split '\s+')
  return [int]$parts[-1]
}

function Start-Detached($svc, [string]$Python) {
  $dir = Join-Path $RepoRoot $svc.Dir
  if (-not (Test-Path $dir)) { return "skip($($svc.Name)): 目录不存在 $dir" }
  $scriptPath = Join-Path $dir $svc.Script
  if (-not (Test-Path $scriptPath)) { return "skip($($svc.Name)): 脚本不存在 $scriptPath" }
  # 用 cmd 承载 cd + 环境变量，再由 WMI 服务创建进程：脱离调用者 Job 树
  $logDir = Join-Path $RepoRoot '.logs'
  if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
  $log = Join-Path $logDir ($svc.Name + '.log')
  # 输出重定向到 .logs\<name>.log：WMI 创建的进程拿不到调用方控制台，没日志就等于瞎跑
  # 所有服务统一注入数据根：面板与鱼脑必须读同一份 data/，否则各读一份、互相看不见。
  $envPart = 'set LYSMOR_DATA_DIR=' + (Join-Path $RepoRoot 'data') + '&& '
  if ($svc.Env) { $envPart += $svc.Env + '&& ' }
  $inner = 'cd /d "' + $dir + '" && set PYTHONUTF8=1&& set PYTHONIOENCODING=utf-8&& ' + $envPart + '"' + $Python + '" -X utf8 "' + $svc.Script + '" >> "' + $log + '" 2>&1'
  $cmdLine = 'cmd.exe /c ' + $inner
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmdLine }
  if ($r.ReturnValue -ne 0) { return "fail($($svc.Name)): ReturnValue=$($r.ReturnValue)" }
  return "start($($svc.Name)): pid=$($r.ProcessId)"
}

$python = $null
if ($Action -in @('start','restart')) { $python = Resolve-Python }

if ($Action -eq 'stop' -or $Action -eq 'restart') {
  foreach ($svc in $Services) {
    $pidOnPort = Get-ListenerPid $svc.Port
    if ($pidOnPort) {
      try { Stop-Process -Id $pidOnPort -Force -ErrorAction Stop; "stop($($svc.Name)): killed pid=$pidOnPort" }
      catch { "stop($($svc.Name)): 失败 $($_.Exception.Message)" }
    } else { "stop($($svc.Name)): 未在监听" }
  }
  Start-Sleep -Milliseconds 800
}

if ($Action -eq 'start' -or $Action -eq 'restart') {
  foreach ($svc in $Services) {
    if (Test-Port $svc.Port) { "ok($($svc.Name)): 端口 $($svc.Port) 已在监听，跳过"; continue }
    Start-Detached $svc $python
    Start-Sleep -Milliseconds 250
  }
  # 子进程要时间初始化（video 栈加载 faiss 最慢），给 20 秒收敛窗口
  $deadline = (Get-Date).AddSeconds(20)
  do {
    Start-Sleep -Milliseconds 1000
    $pending = @($Services | Where-Object { -not (Test-Port $_.Port) })
  } while ($pending.Count -gt 0 -and (Get-Date) -lt $deadline)
}

foreach ($svc in $Services) {
  $up = Test-Port $svc.Port
  $pidOnPort = if ($up) { Get-ListenerPid $svc.Port } else { $null }
  $state = if ($up) { 'UP' } else { 'DOWN' }
  "{0,-9} {1,-5} {2,-4} {3}" -f $svc.Name, $svc.Port, $state, ($(if ($pidOnPort) { "pid=$pidOnPort" } else { '' }))
}
