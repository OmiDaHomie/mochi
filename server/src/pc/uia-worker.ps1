# Without this, window and button names lose accented letters.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MochiUiaWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
"@

$script:lastElements = @{}

$types = @(
  [System.Windows.Automation.ControlType]::Button,
  [System.Windows.Automation.ControlType]::TabItem,
  [System.Windows.Automation.ControlType]::MenuItem,
  [System.Windows.Automation.ControlType]::Hyperlink,
  [System.Windows.Automation.ControlType]::Edit,
  [System.Windows.Automation.ControlType]::CheckBox,
  [System.Windows.Automation.ControlType]::ComboBox,
  [System.Windows.Automation.ControlType]::ListItem
)
$conds = $types | ForEach-Object {
  New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $_)
}
$orCond = New-Object System.Windows.Automation.OrCondition($conds)

$script:items = New-Object System.Collections.ArrayList
$script:classicControls = $false

# Without its own helper assembly, PowerShell sees the buttons of many classic programs as nameless panes.
# Loaded only when a window seems empty, because newer programs don't need it. True when it is new.
function Enable-ClassicControls {
  if ($script:classicControls) { return $false }
  $script:classicControls = $true
  try {
    $helper = [System.Reflection.Assembly]::Load('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
    [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($helper.GetName())
    return $true
  } catch {
    return $false
  }
}

function Read-Elements($root) {
  $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)
  $script:items = New-Object System.Collections.ArrayList
  $script:lastElements = @{}
  $idx = 1

  foreach ($el in $found) {
    if ($script:items.Count -ge 40) { break }
    $cur = $el.Current
    if ($cur.IsOffscreen -or $cur.IsPassword) { continue }
    $name = ($cur.Name -replace '\s+', ' ').Trim()
    if (-not $name) { continue }
    $r = $cur.BoundingRectangle
    if ([double]::IsInfinity($r.Width) -or [double]::IsInfinity($r.Height) -or $r.Width -le 0 -or $r.Height -le 0) { continue }

    $val = $null
    try {
      $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp) -and $vp) {
        $rawVal = ($vp.Current.Value -replace '\s+', ' ').Trim()
        if ($rawVal) {
          $val = if ($rawVal.Length -gt 80) { $rawVal.Substring(0, 80) } else { $rawVal }
        }
      }
    } catch {}

    $role = ($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '')
    $obj = [PSCustomObject]@{
      id = $idx
      role = $role
      controlType = $role
      name = $name
      enabled = [bool]$cur.IsEnabled
      x = [int][Math]::Round($r.Left + ($r.Width / 2))
      y = [int][Math]::Round($r.Top + ($r.Height / 2))
      width = [int][Math]::Round($r.Width)
      height = [int][Math]::Round($r.Height)
    }
    if ($null -ne $val) {
      $obj | Add-Member -NotePropertyName value -NotePropertyValue $val
    }
    $script:lastElements[$idx] = $el
    [void]$script:items.Add($obj)
    $idx++
  }
}

function Invoke-Inspect([long]$handle = 0) {
  $hwnd = if ($handle -ne 0) { [IntPtr]$handle } else { [MochiUiaWin]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) {
    return '{"ok":false,"elements":[],"error":"No active window"}'
  }
  [uint32]$wpid = 0
  [MochiUiaWin]::GetWindowThreadProcessId($hwnd, [ref]$wpid) | Out-Null
  $proc = Get-Process -Id $wpid -ErrorAction SilentlyContinue
  $appName = if ($proc) { $proc.ProcessName } else { "" }
  $winTitle = if ($proc) { $proc.MainWindowTitle } else { "" }

  $elevated = $false
  if ($proc) {
    try {
      $null = $proc.Handle
    } catch {
      $elevated = $true
    }
  }

  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if (-not $winTitle -and $root) { $winTitle = $root.Current.Name }

  Read-Elements $root
  if ($script:items.Count -eq 0 -and (Enable-ClassicControls)) {
    Read-Elements ([System.Windows.Automation.AutomationElement]::FromHandle($hwnd))
  }

  $out = [PSCustomObject]@{
    ok = $true
    hwnd = [string]$hwnd.ToInt64()
    app = $appName
    title = $winTitle
    elevated = $elevated
    elements = $script:items.ToArray()
  }
  return ($out | ConvertTo-Json -Compress -Depth 4)
}

function Invoke-UiElementById([int]$id) {
  if (-not $script:lastElements.ContainsKey($id)) {
    return '{"ok":false,"fallback":true,"error":"Element not cached"}'
  }
  $el = $script:lastElements[$id]
  try {
    $ip = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip) -and $ip) {
      $ip.Invoke()
      return '{"ok":true,"pointerFree":true}'
    }
  } catch {}
  return '{"ok":false,"fallback":true}'
}

function Invoke-CursorInspect {
  $pos = [System.Windows.Forms.Cursor]::Position
  $pt = New-Object System.Windows.Point($pos.X, $pos.Y)
  $el = [System.Windows.Automation.AutomationElement]::FromPoint($pt)
  if (-not $el) {
    return (@{ ok = $false; x = $pos.X; y = $pos.Y; error = "No UI element under cursor" } | ConvertTo-Json -Compress)
  }
  $cur = $el.Current
  $proc = Get-Process -Id $cur.ProcessId -ErrorAction SilentlyContinue
  $appName = if ($proc) { $proc.ProcessName } else { "" }
  $winTitle = if ($proc) { $proc.MainWindowTitle } else { "" }
  $isPw = [bool]$cur.IsPassword
  $role = ($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '')
  $name = if ($isPw) { "" } else { ($cur.Name -replace '\s+', ' ').Trim() }
  $val = ""
  if (-not $isPw) {
    try {
      $vp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp) -and $vp) {
        $rawVal = ($vp.Current.Value -replace '\s+', ' ').Trim()
        if ($rawVal) {
          $val = if ($rawVal.Length -gt 120) { $rawVal.Substring(0, 120) } else { $rawVal }
        }
      }
    } catch {}
  }
  $out = [PSCustomObject]@{
    ok = $true
    x = [int]$pos.X
    y = [int]$pos.Y
    app = $appName
    title = $winTitle
    role = $role
    name = $name
    value = $val
    isPassword = $isPw
  }
  return ($out | ConvertTo-Json -Compress)
}

[Console]::Out.WriteLine("MOCHI_UIA_READY")
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -eq "quit") { break }
  try {
    if ($line -match '^inspect(?:\s+(\d+))?$') {
      $json = Invoke-Inspect ([long]$Matches[1])
      [Console]::Out.WriteLine("MOCHI_UIA_JSON:$json")
    } elseif ($line -match '^invoke\s+(\d+)$') {
      $json = Invoke-UiElementById ([int]$Matches[1])
      [Console]::Out.WriteLine("MOCHI_UIA_JSON:$json")
    } elseif ($line -eq "cursor") {
      $json = Invoke-CursorInspect
      [Console]::Out.WriteLine("MOCHI_UIA_JSON:$json")
    }
  } catch {
    $msg = ($_.Exception.Message -replace '["\r\n]', ' ')
    [Console]::Out.WriteLine("MOCHI_UIA_JSON:{`"ok`":false,`"elements`":[],`"error`":`"$msg`"}")
  }
  [Console]::Out.Flush()
}
