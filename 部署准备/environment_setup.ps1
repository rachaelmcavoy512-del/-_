# 工厂管理系统 · 服务器环境一键准备脚本
# 用法：双击同目录的 一键环境准备.bat 即可（会自动请求管理员权限）
# 作用：安装 Node.js + Python(openpyxl)、建立系统目录、固定 IP、防火墙放行 8688、启动网络连通性测试服务
# 产物：桌面生成《服务器环境准备结果.txt》记录每一步结果
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# ---------- 自动请求管理员权限 ----------
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = New-Object Security.Principal.WindowsPrincipal($id)
if (-not $admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '需要管理员权限，正在弹出确认框（请点"是"）…' -ForegroundColor Yellow
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',"`"$PSCommandPath`""
  exit
}

$log = New-Object System.Collections.Generic.List[string]
function Log($m) { $script:log.Add($m); Write-Host $m }
function Step($n, $m) {
  Write-Host ''
  Write-Host ('========== 第 ' + $n + ' 步：' + $m + ' ==========') -ForegroundColor Cyan
  $script:log.Add('')
  $script:log.Add('===== 第 ' + $n + ' 步：' + $m + ' =====')
}
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
}

$desktop = [Environment]::GetFolderPath('Desktop')
$logFile = Join-Path $desktop '服务器环境准备结果.txt'
$sysRoot = 'D:\工厂管理系统'
if (-not (Test-Path 'D:\')) { $sysRoot = 'C:\工厂管理系统' }

Write-Host '工厂管理系统 · 服务器环境一键准备' -ForegroundColor Green
Write-Host ('程序目录将使用：' + $sysRoot)
Write-Host '整个过程约 3-8 分钟（主要在下载安装 Node.js 和 Python），请勿关机。'

# ---------- 第 1 步：Node.js ----------
Step 1 '检查/安装 Node.js'
Refresh-Path
if (Get-Command node -ErrorAction SilentlyContinue) {
  Log ('[OK] Node.js 已安装，版本：' + (& node -v))
} else {
  Log '未检测到 Node.js，开始安装…'
  $done = $false
  try {
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements --silent 2>$null
    if ($LASTEXITCODE -eq 0) { $done = $true }
  } catch { }
  if (-not $done) {
    Log 'winget 方式未成功，改用国内镜像直接下载安装…'
    try {
      $msi = Join-Path $env:TEMP 'node-install.msi'
      Invoke-WebRequest 'https://registry.npmmirror.com/-/binary/node/v22.20.0/node-v22.20.0-x64.msi' -OutFile $msi -UseBasicParsing
      Start-Process msiexec -ArgumentList '/i', $msi, '/qn' -Wait
      $done = $true
    } catch {
      Log ('[失败] 自动下载安装出错：' + $_.Exception.Message)
      Log '请按《部署准备-服务器开通步骤.md》第 1 步手动安装 Node.js 后重跑本脚本。'
    }
  }
  Refresh-Path
  if (Get-Command node -ErrorAction SilentlyContinue) {
    Log ('[OK] Node.js 安装完成，版本：' + (& node -v))
  } elseif ($done) {
    Log '[注意] Node.js 已安装但当前窗口还没认到，重跑本脚本即可确认。'
  }
}

# ---------- 第 2 步：Python + openpyxl ----------
Step 2 '检查/安装 Python（报价模块用）'
Refresh-Path
if (Get-Command python -ErrorAction SilentlyContinue) {
  Log ('[OK] Python 已安装，版本：' + (& python --version 2>&1))
} else {
  Log '未检测到 Python，开始安装…'
  $done = $false
  try {
    winget install --id Python.Python.3.12 -e --accept-source-agreements --accept-package-agreements --silent 2>$null
    if ($LASTEXITCODE -eq 0) { $done = $true }
  } catch { }
  if (-not $done) {
    Log 'winget 方式未成功，改用国内镜像直接下载安装…'
    try {
      $exe = Join-Path $env:TEMP 'python-install.exe'
      Invoke-WebRequest 'https://registry.npmmirror.com/-/binary/python/3.12.10/python-3.12.10-amd64.exe' -OutFile $exe -UseBasicParsing
      Start-Process $exe -ArgumentList '/quiet','InstallAllUsers=1','PrependPath=1' -Wait
      $done = $true
    } catch {
      Log ('[失败] 自动下载安装出错：' + $_.Exception.Message)
      Log '请按《部署准备-服务器开通步骤.md》第 2 步手动安装（记得勾选 Add to PATH）。'
    }
  }
  Refresh-Path
  if (Get-Command python -ErrorAction SilentlyContinue) {
    Log ('[OK] Python 安装完成，版本：' + (& python --version 2>&1))
  } elseif ($done) {
    Log '[注意] Python 已安装但当前窗口还没认到，重跑本脚本即可确认。'
  }
}
if (Get-Command python -ErrorAction SilentlyContinue) {
  Log '安装 openpyxl（报价转换工具的依赖）…'
  & python -m pip install openpyxl -i https://pypi.tuna.tsinghua.edu.cn/simple --quiet 2>$null
  if ($LASTEXITCODE -eq 0) { Log '[OK] openpyxl 安装成功' } else { Log '[注意] openpyxl 安装失败，不影响 Phase1，Phase3 前重跑本脚本即可' }
}

# ---------- 第 3 步：建立系统目录 ----------
Step 3 '建立系统目录结构'
foreach ($d in @('app','data','files','backup','tools','部署准备')) {
  $p = Join-Path $sysRoot $d
  New-Item -ItemType Directory -Force -Path $p | Out-Null
  Log ('[OK] ' + $p)
}

# ---------- 第 4 步：固定 IP ----------
Step 4 '固定本机 IP（建议改为 网段.240）'
$cfg = $null
foreach ($c in (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' })) {
  $cfg = $c; break
}
if ($cfg) {
  $name   = $cfg.NetAdapter.Name
  $curIp  = ($cfg.IPv4Address | Select-Object -First 1).IPAddress
  $prefix = ($curIp -split '\.')[0..2] -join '.'
  $mask   = ($cfg.IPv4Address | Select-Object -First 1).PrefixLength
  $gw     = $cfg.IPv4DefaultGateway.NextHop
  $newIp  = $prefix + '.240'
  # 前缀长度转掩码
  $maskStr = if ($mask -eq 24) { '255.255.255.0' } elseif ($mask -eq 23) { '255.255.254.0' } elseif ($mask -eq 16) { '255.255.0.0' } else { '255.255.255.0' }
  Log ('当前：网卡「' + $name + '」 IP=' + $curIp + ' 网关=' + $gw)
  Log ('目标：IP 固定为 ' + $newIp + '（网关、DNS 不变）')
  if ($curIp -eq $newIp) {
    Log '[OK] IP 已是固定地址，跳过'
  } else {
    $ans = Read-Host ('是否把 IP 从 ' + $curIp + ' 改为 ' + $newIp + ' ？(Y=改 / N=跳过)')
    if ($ans -eq 'Y' -or $ans -eq 'y') {
      netsh interface ip set address name="$name" static $newIp $maskStr $gw
      netsh interface ip set dns name="$name" static $gw
      Start-Sleep 2
      $check = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -eq $newIp })
      if ($check) { Log ('[OK] IP 已固定为 ' + $newIp + '，这就是服务器在全厂局域网的门牌号') }
      else { Log '[失败] 固定 IP 未生效，请按部署指南第 4 步手动设置' }
    } else {
      Log '[跳过] 未固定 IP（提醒：IP 会变，届时其它电脑要连新地址；建议以后再做）'
    }
  }
} else {
  Log '[失败] 没找到可用的网络连接（网线/WiFi 没连？），请联网后重跑'
}

# ---------- 第 5 步：防火墙放行 8688 ----------
Step 5 '防火墙放行端口 8688'
netsh advfirewall firewall delete rule name="GongChangSystem8688" 2>$null | Out-Null
$r = netsh advfirewall firewall add rule name="GongChangSystem8688" dir=in action=allow protocol=TCP localport=8688
if ($LASTEXITCODE -eq 0) { Log '[OK] 端口 8688 已放行（规则名 GongChangSystem8688）' } else { Log ('[失败] ' + ($r -join ' ')) }

# ---------- 第 6 步：启动连通性测试服务 ----------
Step 6 '启动网络连通性测试服务'
Refresh-Path
$jsSrc = Join-Path $PSScriptRoot '网络连通性测试.js'
$jsDst = Join-Path $sysRoot '部署准备\网络连通性测试.js'
Copy-Item $jsSrc $jsDst -Force
Log ('[OK] 测试脚本已放到 ' + $jsDst)
if (Get-Command node -ErrorAction SilentlyContinue) {
  $old = Get-NetTCPConnection -LocalPort 8688 -State Listen -ErrorAction SilentlyContinue
  if ($old) { Log '[注意] 8688 端口已有服务在跑（可能之前启动过测试服务），直接用即可' }
  else {
    Start-Process -FilePath 'node' -ArgumentList "`"$jsDst`"" -WindowStyle Hidden
    Start-Sleep 3
  }
  # 确定访问地址
  $tip = $null
  if ($newIp -and (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -eq $newIp })) { $tip = $newIp }
  else {
    $c2 = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
    if ($c2) { $tip = ($c2.IPv4Address | Select-Object -First 1).IPAddress }
  }
  try { $resp = Invoke-WebRequest ('http://127.0.0.1:8688') -UseBasicParsing -TimeoutSec 5 } catch { $resp = $null }
  if ($resp) {
    Log '[OK] 测试服务已在本机启动并自检通过'
    if ($tip) {
      Log ('请拿厂里其它电脑的浏览器打开：  http://' + $tip + ':8688')
      Log '看到「测试成功」页 = 全厂环境就绪；多试几台常用电脑更稳。'
      Log '（测试服务重启电脑后不会自动运行——正式系统交付后会有自启，现阶段重跑本脚本即可再启动）'
    }
  } else {
    Log '[失败] 测试服务没起来，重跑本脚本或按部署指南第 6 步手动测试'
  }
} else {
  Log '[失败] Node.js 不可用，先解决第 1 步'
}

# ---------- 结果落盘 ----------
Step 7 '完成'
$log.Add('')
$log.Add('完成时间：' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
$log | Out-File $logFile -Encoding utf8
Log ('全部步骤执行完毕，结果已保存到桌面：《服务器环境准备结果.txt》')
Log '把这个 txt 发给我，我来核对每一项是否达标。'
Write-Host ''
Read-Host '按回车键关闭窗口'
