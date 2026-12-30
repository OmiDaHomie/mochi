# Runs the scripts that psWorker.ts sends, one at a time, so an action doesn't have to start PowerShell first.
# Requests and replies are base64 of UTF-8 JSON, one per line, so no console code page can change the text.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = [System.Text.Encoding]::UTF8

[Console]::Out.WriteLine('MOCHI_PS_READY')
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $reply = @{ ok = $true; out = '' }
  $names = @()
  try {
    $request = $utf8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    foreach ($p in $request.env.PSObject.Properties) {
      [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value)
      $names += $p.Name
    }
    $result = & ([scriptblock]::Create($request.script))
    $reply.out = @($result | ForEach-Object { [string]$_ }) -join "`n"
  } catch {
    $reply = @{ ok = $false; error = $_.Exception.Message }
  }
  # The values can be private, so they don't stay around for the next script.
  foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $null) }
  $json = $reply | ConvertTo-Json -Compress
  [Console]::Out.WriteLine('MOCHI_PS:' + [Convert]::ToBase64String($utf8.GetBytes($json)))
  [Console]::Out.Flush()
}
