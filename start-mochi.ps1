$ErrorActionPreference = 'SilentlyContinue'
$Root = $PSScriptRoot
$ServerDir = Join-Path $Root 'server'
$DistIndex = Join-Path $Root 'dist\index.html'
$ServerModules = Join-Path $ServerDir 'node_modules'
$TokenFile = Join-Path $ServerDir '.device-token'

if (-not (Test-Path $DistIndex) -or -not (Test-Path $ServerModules)) {
  Write-Host 'Mochi setup needed: missing built PWA (dist/index.html) or server dependencies (server/node_modules).' -ForegroundColor Yellow
  Write-Host 'Run "npm run setup" first.' -ForegroundColor Cyan
  exit 1
}

function Test-PortOpen([int]$Port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(250, $false)
    if ($ok -and $client.Connected) { $client.EndConnect($iar); return $true }
    return $false
  } finally {
    $client.Close()
  }
}

# 1. Start unified Mochi server (serves both API + built PWA on single port 8787)
if (-not (Test-PortOpen 8787)) {
  $env:OLLAMA_URL = if ($env:OLLAMA_URL) { $env:OLLAMA_URL } else { 'http://127.0.0.1:11434' }
  $env:MODEL = if ($env:MODEL) { $env:MODEL } else { 'qwen3:14b' }
  $env:BIND = '127.0.0.1'
  $env:PORT = '8787'
  Start-Process -FilePath 'npx.cmd' -ArgumentList 'tsx', 'src/main.ts' -WorkingDirectory $ServerDir -WindowStyle Hidden
}

# 2. Wait up to 8s for server & .device-token
for ($i = 0; $i -lt 32; $i++) {
  if ((Test-PortOpen 8787) -and (Test-Path $TokenFile)) { break }
  Start-Sleep -Milliseconds 250
}

$token = if (Test-Path $TokenFile) { (Get-Content $TokenFile -Raw).Trim() } else { '' }
$url = if ($token) { "http://127.0.0.1:8787/#token=$token" } else { 'http://127.0.0.1:8787/' }

# 3. Open Mochi in standalone app window (Edge or Chrome)
$edge = @(
  "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

$chrome = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles(x86)\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

$browser = if ($edge) { $edge } elseif ($chrome) { $chrome } else { $null }
if ($browser) {
  Start-Process -FilePath $browser -ArgumentList "--app=$url", '--window-size=430,880'
} else {
  Start-Process $url
}
