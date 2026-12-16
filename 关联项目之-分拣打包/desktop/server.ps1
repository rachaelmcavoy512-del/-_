# ============================================================
# 打包软件 桌面版 - 本地服务（Windows 自带 PowerShell 5.1+ / .NET Framework，零安装）
# 职责：托管前端页面；把自动备份直接写入固定文件（云盘/U盘）；心跳自动退出
# 仅监听 127.0.0.1，局域网其他电脑无法访问；token 防止本机其他网页伪造请求
# ============================================================
$ErrorActionPreference = 'Stop'
$script:WebRoot = Join-Path $PSScriptRoot 'web'
$script:ConfigPath = Join-Path $PSScriptRoot 'desktop-config.json'
$script:BackupName = '打包软件数据备份.json'
$script:LastBeat = Get-Date
# 启动宽限：老电脑首次拉起浏览器可能较慢，60秒内无请求也不退出；首个合法请求到达后转25秒心跳模式
$script:GraceUntil = (Get-Date).AddSeconds(60)
$script:Token = -join ((1..16) | ForEach-Object { '{0:x}' -f (Get-Random -Max 16) })
$script:Listener = $null
$script:Running = $true
# 空闲超时秒数（可用环境变量 DABAO_IDLE_SECONDS 覆盖，便于排障）
# 默认120秒：浏览器窗口最小化/切后台时，Chromium 会把页面定时器节流到约1分钟一次，阈值必须大于该节流周期，否则工人一切走窗口服务就被误杀
$script:IdleSeconds = 120
if ($env:DABAO_IDLE_SECONDS -match '^\d+$' -and [int]$env:DABAO_IDLE_SECONDS -ge 10) { $script:IdleSeconds = [int]$env:DABAO_IDLE_SECONDS }

# ---------- 日志（出问题时可查看同目录 desktop-server.log） ----------
function Write-Log($msg) {
  try { "$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss')) $msg" | Out-File -FilePath (Join-Path $PSScriptRoot 'desktop-server.log') -Append -Encoding UTF8 } catch {}
}

# ---------- 选一个空闲端口 ----------
function Find-FreePort($start) {
  for ($p = $start; $p -lt ($start + 50); $p++) {
    try {
      $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $p)
      $l.Start(); $l.Stop()
      return $p
    } catch { }
  }
  throw '没有找到可用端口（17891-17940 均被占用），请关闭占用程序后重试'
}

# ---------- 原生"选择文件夹"对话框 ----------
# 用一个不可见的置顶窗口做父窗口：对话框由浏览器页面按钮触发时也能弹在浏览器窗口之上，
# 否则工人可能找不到窗口（同机不同程序，焦点在浏览器上）。
function Show-FolderPicker($desc, $initial) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $owner = $null
  try {
    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost = $true
    $owner.ShowInTaskbar = $false
    $owner.FormBorderStyle = 'None'
    $owner.StartPosition = 'Manual'
    $owner.Location = New-Object System.Drawing.Point(-3000, -3000)
    $owner.Size = New-Object System.Drawing.Size(1, 1)
    $owner.Show()
  } catch { $owner = $null }

  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = $desc
  $dlg.ShowNewFolderButton = $true
  # 不要显式设置 RootFolder：FolderBrowserDialog 默认 RootFolder=Desktop（虚拟桌面节点），
  # 包含 WPS云盘、此电脑、用户文件等。显式改 DesktopDirectory / MyComputer 都会丢节点。
  # UNC 网络盘（\\Server\...）PS5.1 原生对话框不支持浏览，请用前端「直接输入路径」按钮。
  if ($initial -and (Test-Path $initial)) { try { $dlg.SelectedPath = $initial } catch {} }
  $r = $null
  try {
    if ($owner) { $r = $dlg.ShowDialog($owner) } else { $r = $dlg.ShowDialog() }
  } finally {
    if ($owner) { try { $owner.Close(); $owner.Dispose() } catch {} }
  }
  if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.SelectedPath) { return $dlg.SelectedPath }
  return $null
}

# ---------- 保存备份目录（校验可写 → 写配置 → 立即生效） ----------
function Save-BackupDir($dir) {
  if (-not $dir) { return $false }
  $dir = ([string]$dir).Trim().Trim('"').TrimEnd('\')
  # UNC 路径（\\server\share\...）必须原样保留，不能用 IsPathRooted——它对 UNC 不总是返回 True
  $isUnc = $dir -match '^\\\\'
  if (-not $isUnc -and -not [System.IO.Path]::IsPathRooted($dir)) { return $false }
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  # 真实写一次探针文件：U盘写保护/网络盘只读/权限不足在此时就暴露，而不是等到打捆才发现备份失败
  $probe = Join-Path $dir ('.dabao-write-test-' + (Get-Random) + '.tmp')
  try {
    [System.IO.File]::WriteAllText($probe, 'ok', (New-Object System.Text.UTF8Encoding($false)))
    Remove-Item $probe -Force
  } catch {
    Write-Log ("备份目录不可写: " + $_.Exception.Message)
    return $false
  }
  @{ backupDir = $dir } | ConvertTo-Json | Out-File -FilePath $script:ConfigPath -Encoding UTF8
  $script:BackupDir = $dir
  Write-Log "备份目录已更改: $dir"
  return $true
}

# ---------- 备份目录：读取配置；无效则弹原生选择框 ----------
function Get-BackupDir {
  $dir = $null
  if (Test-Path $script:ConfigPath) {
    try { $cfg = Get-Content $script:ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json; $dir = $cfg.backupDir } catch { $dir = $null }
  }
  if ($dir -and (Test-Path $dir)) { return $dir }

  # 首次启动或目录失效（如换电脑后U盘盘符变化）：弹窗选择
  $initial = $null
  foreach ($cand in @("$env:USERPROFILE\WPSDrive", "$env:USERPROFILE\WPS Cloud Files", "$env:USERPROFILE\Documents")) {
    if (Test-Path $cand) { $initial = $cand; break }
  }
  $dir = Show-FolderPicker '请选择打包数据的自动备份位置（建议选择 WPS云盘同步文件夹 或 U盘文件夹，选定后永久生效，每次打完捆自动保存，无需再操作）' $initial
  if (-not $dir) {
    $dir = Join-Path $env:USERPROFILE 'Documents\打包软件备份'
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  }
  try { @{ backupDir = $dir } | ConvertTo-Json | Out-File -FilePath $script:ConfigPath -Encoding UTF8 } catch {}
  Write-Log "备份目录: $dir"
  return $dir
}

# ---------- HTTP 工具 ----------
function Send-Json($ctx, $obj, $code = 200) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 8 -Compress))
  $ctx.Response.StatusCode = $code
  $ctx.Response.ContentType = 'application/json; charset=utf-8'
  $ctx.Response.ContentLength64 = $bytes.Length
  $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  $ctx.Response.OutputStream.Close()
}
function Send-Text($ctx, $text, $code = 200) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
  $ctx.Response.StatusCode = $code
  $ctx.Response.ContentType = 'text/plain; charset=utf-8'
  $ctx.Response.ContentLength64 = $bytes.Length
  $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  $ctx.Response.OutputStream.Close()
}

$Mime = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'application/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'
  '.png' = 'image/png'; '.jpg' = 'image/jpeg'; '.gif' = 'image/gif'
  '.svg' = 'image/svg+xml'; '.ico' = 'image/x-icon'; '.woff' = 'font/woff'; '.woff2' = 'font/woff2'
  '.map' = 'application/json; charset=utf-8'
}

function Serve-Static($ctx, $relPath) {
  if ([string]::IsNullOrEmpty($relPath) -or $relPath.EndsWith('/')) { $relPath = ($relPath + 'index.html') }
  $relPath = [System.Uri]::UnescapeDataString($relPath)
  $full = [System.IO.Path]::GetFullPath((Join-Path $script:WebRoot ($relPath -replace '^/', '')))
  $rootFull = [System.IO.Path]::GetFullPath($script:WebRoot)
  if (-not $full.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $full -PathType Leaf)) {
    Send-Text $ctx '404 Not Found' 404; return
  }
  $ext = [System.IO.Path]::GetExtension($full).ToLower()
  $ctx.Response.ContentType = if ($Mime.ContainsKey($ext)) { $Mime[$ext] } else { 'application/octet-stream' }
  $bytes = [System.IO.File]::ReadAllBytes($full)
  $ctx.Response.ContentLength64 = $bytes.Length
  # no-store：页面每次都取最新，避免软件更新后浏览器仍用缓存的旧页面（本地服务、文件很小，无性能代价）
  $ctx.Response.AddHeader('Cache-Control', 'no-store')
  $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  $ctx.Response.OutputStream.Close()
}

# ---------- 单个请求 ----------
function Handle-Request($ctx) {
  try {
    $raw = $ctx.Request.Url
    $path = $raw.AbsolutePath
    $q = [System.Web.HttpUtility]::ParseQueryString($raw.Query)
    $tk = $q.Get('t')
    if ($path -eq '/api/ping') { Send-Text $ctx 'pong'; return }

    # 静态页面资源（GET 且非 /api/）直接服务：HTML/JS/CSS 不含业务数据，且服务仅绑定 127.0.0.1
    # 不带 token 也允许——主页面 URL 上的 token 无法传递给 <script>/<link> 等子资源；数据接口仍严格校验
    # 注意：静态请求不更新心跳，防止任意网页靠轮询静态文件保活
    if ($ctx.Request.HttpMethod -eq 'GET' -and -not $path.StartsWith('/api/')) {
      Serve-Static $ctx $path
      return
    }

    # 以下 /api/ 接口全部校验 token（防本机其他网页伪造请求读写备份）
    if ($tk -ne $script:Token) { Send-Text $ctx 'forbidden' 403; return }
    $script:LastBeat = Get-Date
    $script:GraceUntil = $null

    if ($ctx.Request.HttpMethod -eq 'POST' -and $path -eq '/api/backup') {
      # 必须按 Content-Length 精确读取：keep-alive 下流不会关闭，ReadToEnd 会无限等待把服务卡死
      $body = ''
      $len = [int64]$ctx.Request.ContentLength64
      if ($len -gt 0) {
        $buf = New-Object byte[] $len
        $off = 0
        while ($off -lt $len) {
          $n = $ctx.Request.InputStream.Read($buf, $off, [int]($len - $off))
          if ($n -le 0) { break }
          $off += $n
        }
        $body = [System.Text.Encoding]::UTF8.GetString($buf, 0, $off)
      }
      if (-not $body) { Send-Json $ctx @{ ok = $false } 400; return }
      $target = Join-Path $script:BackupDir $script:BackupName
      # 覆盖前把旧备份滚存到 backup-history（5分钟内的重复写入不另存，只保留最近10份），任何错误覆盖都能回滚
      try {
        if (Test-Path $target) {
          $histDir = Join-Path $script:BackupDir 'backup-history'
          if (-not (Test-Path $histDir)) { New-Item -ItemType Directory -Path $histDir -Force | Out-Null }
          $lastHist = Get-ChildItem $histDir -Filter '*.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
          if (-not $lastHist -or ((Get-Date) - $lastHist.LastWriteTime).TotalMinutes -ge 5) {
            $histFile = Join-Path $histDir ("打包软件备份-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".json")
            Copy-Item $target $histFile -Force
            (Get-Item $histFile).LastWriteTime = Get-Date  # Copy-Item 会继承源文件时间，显式刷新为滚存时刻，保证节流判断准确
            $allHist = @(Get-ChildItem $histDir -Filter '*.json' | Sort-Object LastWriteTime)
            if ($allHist.Count -gt 10) { $allHist | Select-Object -First ($allHist.Count - 10) | Remove-Item -Force }
          }
        }
      } catch { Write-Log ("历史版本滚存失败: " + $_.Exception.Message) }
      $tmp = $target + '.tmp'
      [System.IO.File]::WriteAllText($tmp, $body, (New-Object System.Text.UTF8Encoding($false)))
      if (Test-Path $target) { Remove-Item $target -Force }
      # Move-Item 在 UNC/跨卷上可能失败（"网络资源不再可用"等），fallback 到 Copy+Delete
      try { Move-Item $tmp $target -Force -ErrorAction Stop } catch {
        Copy-Item $tmp $target -Force
        Remove-Item $tmp -Force -ErrorAction SilentlyContinue
      }
      $orderCount = 0
      try { $orderCount = ([regex]::Matches($body, '"id"')).Count } catch {}
      Write-Log ("备份写入 来源=" + $ctx.Request.UserAgent + " 字节=" + $body.Length)
      Send-Json $ctx @{ ok = $true }
      return
    }
    if ($ctx.Request.HttpMethod -eq 'GET' -and $path -eq '/api/config') {
      $target = Join-Path $script:BackupDir $script:BackupName
      $hasBk = Test-Path $target
      $expAt = ''
      if ($hasBk) {
        try {
          $bj = Get-Content $target -Raw -Encoding UTF8 | ConvertFrom-Json
          if ($bj.exportedAt) { $expAt = [string]$bj.exportedAt }
        } catch {}
      }
      Send-Json $ctx @{ ok = $true; backupDir = $script:BackupDir; backupFile = $script:BackupName; hasBackup = $hasBk; backupExportedAt = $expAt }
      return
    }
    if ($ctx.Request.HttpMethod -eq 'GET' -and $path -eq '/api/backup-read') {
      $target = Join-Path $script:BackupDir $script:BackupName
      if (Test-Path $target) {
        $bytes = [System.IO.File]::ReadAllBytes($target)
        $ctx.Response.ContentType = 'application/json; charset=utf-8'
        $ctx.Response.ContentLength64 = $bytes.Length
        $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        $ctx.Response.OutputStream.Close()
      } else { Send-Json $ctx @{ ok = $false } 404 }
      return
    }
    if ($ctx.Request.HttpMethod -eq 'POST' -and $path -eq '/api/pick-dir') {
      # 页面点"更改位置"触发：弹原生文件夹选择框。弹窗期间主循环被阻塞，
      # 必须放宽空闲退出宽限（否则工人还在找U盘，服务就自杀了）
      $script:GraceUntil = (Get-Date).AddMinutes(30)
      $picked = $null
      try {
        $picked = Show-FolderPicker '请选择打包数据的自动备份位置（建议选 WPS云盘同步文件夹 或 U盘文件夹，选定后永久生效）' $script:BackupDir
      } catch {
        Write-Log ("选择备份目录失败: " + $_.Exception.Message)
        Send-Json $ctx @{ ok = $false; error = $_.Exception.Message } 500
        return
      } finally {
        $script:LastBeat = Get-Date
        $script:GraceUntil = $null
      }
      if (-not $picked) { Send-Json $ctx @{ ok = $false; cancelled = $true }; return }
      try {
        if (-not (Save-BackupDir $picked)) { Send-Json $ctx @{ ok = $false; error = '该目录不可用或不可写' }; return }
      } catch {
        Write-Log ("更改备份目录失败: " + $_.Exception.Message)
        Send-Json $ctx @{ ok = $false; error = ('该目录不可写：' + $_.Exception.Message) }
        return
      }
      $target = Join-Path $script:BackupDir $script:BackupName
      $hasBk = Test-Path $target
      $expAt = ''
      if ($hasBk) {
        try {
          $bj = Get-Content $target -Raw -Encoding UTF8 | ConvertFrom-Json
          if ($bj.exportedAt) { $expAt = [string]$bj.exportedAt }
        } catch {}
      }
      Send-Json $ctx @{ ok = $true; backupDir = $script:BackupDir; backupFile = $script:BackupName; hasBackup = $hasBk; backupExportedAt = $expAt }
      return
    }
    if ($ctx.Request.HttpMethod -eq 'POST' -and $path -eq '/api/set-dir') {
      # 前端直接粘贴路径（本地盘或 UNC 网络共享），不弹对话框
      $raw = ''
      $len = [int64]$ctx.Request.ContentLength64
      if ($len -gt 0) {
        $buf = New-Object byte[] $len
        $off = 0
        while ($off -lt $len) { $n = $ctx.Request.InputStream.Read($buf, $off, [int]($len - $off)); if ($n -le 0) { break }; $off += $n }
        $raw = [System.Text.Encoding]::UTF8.GetString($buf, 0, $off)
      }
      $dir = ''
      try {
        $m = [regex]::Match($raw, '"dir"\s*:\s*"([^"]*)"')
        if ($m.Success) { $dir = [System.Text.RegularExpressions.Regex]::Unescape($m.Groups[1].Value) }
      } catch {}
      if (-not $dir) { Send-Json $ctx @{ ok = $false; error = '路径不能为空' }; return }
      if (-not (Save-BackupDir $dir)) { Send-Json $ctx @{ ok = $false; error = '该目录不可用：路径无效、不存在、无写权限或网络盘未连接' }; return }
      $target = Join-Path $script:BackupDir $script:BackupName
      $hasBk = Test-Path $target
      $expAt = ''
      if ($hasBk) { try { $bj = Get-Content $target -Raw -Encoding UTF8 | ConvertFrom-Json; if ($bj.exportedAt) { $expAt = [string]$bj.exportedAt } } catch {} }
      Send-Json $ctx @{ ok = $true; backupDir = $script:BackupDir; backupFile = $script:BackupName; hasBackup = $hasBk; backupExportedAt = $expAt }
      return
    }
    if ($path -eq '/api/heartbeat' -or $path -eq '/api/bye') {
      # bye 不立即退出：页面刷新（含恢复数据后的自动刷新）也会触发关闭信号，
      # 给15秒重连宽限——新页面连上即取消退出；真关闭/真离开才会在宽限后退出
      if ($path -eq '/api/bye') { $script:GraceUntil = (Get-Date).AddSeconds(15) }
      Send-Json $ctx @{ ok = $true }
      return
    }
    Send-Text $ctx 'not found' 404
  } catch {
    Write-Log ("请求处理错误: " + $_.Exception.Message)
    try { Send-Text $ctx 'server error' 500 } catch {}
  }
}

# ---------- 主流程 ----------
try {
  Add-Type -AssemblyName System.Web
  $script:BackupDir = Get-BackupDir
  $port = Find-FreePort 17891

  $script:Listener = New-Object System.Net.HttpListener
  $script:Listener.Prefixes.Add("http://127.0.0.1:$port/")
  $script:Listener.Start()
  # 宽限从"真正开始监听"重新计时：首启选文件夹的弹窗可能阻塞几分钟（工人找U盘/询问），不能把弹窗时间算进宽限
  $script:GraceUntil = (Get-Date).AddSeconds(60)
  $script:LastBeat = Get-Date
  Write-Log "服务已启动 端口=$port 备份目录=$script:BackupDir"

  $url = "http://127.0.0.1:$port/index.html?desk=1&t=$script:Token"
  Write-Log "访问地址: $url"
  # 写一份纯 URL 文件供 bat 读取：比 findstr + for/f 解析日志稳健得多，
  # 绕开 cmd token 拆分、编码、反引号转义等坑
  try { [System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'desktop-url.txt'), $url + "`r`n", (New-Object System.Text.UTF8Encoding($false))) } catch {}
  if ($env:DABAO_NO_BROWSER -ne '1') { Start-Process $url | Out-Null }

  # 正确的异步接收模式：任意时刻只保留一个挂起的 BeginGetContext，
  # 完成处理后再发起下一个（绝不能在旧的未结束时重复 Begin，否则句柄堆积、服务卡死）
  $ar = $script:Listener.BeginGetContext($null, $null)
  while ($script:Running) {
    if ($ar.AsyncWaitHandle.WaitOne(1000)) {
      $ctx = $script:Listener.EndGetContext($ar)
      Handle-Request $ctx
      $ar = $script:Listener.BeginGetContext($null, $null)
    }
    # 心跳保活：
    #  - 宽限期内（启动60秒 / 收到bye后15秒）：到点仍无任何合法请求则退出
    #  - 正常期：空闲超过设定秒数无请求则认为软件已关闭
    $now = Get-Date
    if ($null -ne $script:GraceUntil) {
      if ($now -gt $script:GraceUntil) {
        Write-Log '重连宽限到期，服务自动退出'
        $script:Running = $false
      }
    } elseif (($now - $script:LastBeat).TotalSeconds -gt $script:IdleSeconds) {
      Write-Log "心跳超时（$($script:IdleSeconds)秒），服务自动退出"
      $script:Running = $false
    }
  }
} catch {
  Write-Log ('致命错误: ' + $_.Exception.Message)
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show("桌面版启动失败：`n$($_.Exception.Message)`n`n请联系技术支持并查看 desktop 文件夹下的 desktop-server.log", '打包软件桌面版') | Out-Null
  } catch {}
} finally {
  try { if ($script:Listener) { $script:Listener.Stop(); $script:Listener.Close() } } catch {}
}
