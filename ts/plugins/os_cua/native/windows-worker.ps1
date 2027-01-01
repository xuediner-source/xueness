# Windows worker for OS Computer Use. One request on stdin (JSON), one reply on stdout (JSON), then exit; or, with
# -Serve, one JSON request per stdin line answered by one JSON line, until stdin closes.
# Commands: windows | screenshot | snapshot | input | apps | running_apps | open_app | access.
# It never runs anything from the request: the request only names a window and one bounded action, or an installed application.
# Windows PowerShell 5.1 compatible; the C# in windows-cua.cs and windows-tree.cs (one class in two files) targets C# 5.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

# Start-menu applications (the AppsFolder shell namespace): display name and the id Explorer launches it by.
function Get-InstalledApps {
  $shell = $null
  $folder = $null
  $items = $null
  try {
    $shell = New-Object -ComObject Shell.Application
    $folder = $shell.NameSpace('shell:::{4234d49b-0245-4df3-b780-3893943456e1}')
    if ($null -eq $folder) { throw (New-Object CuaError 'unsupported', 'The Start-menu application list is unavailable.') }
    $items = $folder.Items()
    $apps = @()
    foreach ($item in $items) {
      try {
        $name = [string]$item.Name; $id = [string]$item.Path
        if ($name -and $id) { $apps += [pscustomobject]@{ name = $name; id = $id } }
      } finally {
        if ($null -ne $item -and [System.Runtime.InteropServices.Marshal]::IsComObject($item)) {
          [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($item)
        }
      }
    }
    return @($apps | Sort-Object name -Unique)
  } finally {
    foreach ($comObj in @($items, $folder, $shell)) {
      if ($null -ne $comObj -and [System.Runtime.InteropServices.Marshal]::IsComObject($comObj)) {
        [void][System.Runtime.InteropServices.Marshal]::FinalReleaseComObject($comObj)
      }
    }
  }
}

# Open by exact name (case-insensitive) through Explorer, so the application is not a child of this helper, then
# report the windows it brought up.
# `reuse`: a program that is open already is brought to the front instead of being started once more, and the list of names is
# taken as it was for a while.
$script:startMenu = $null; $script:startMenuAt = [DateTime]::MinValue
function Open-InstalledApp([string]$name, [bool]$reuse) {
  $wanted = $name.Trim()
  if (-not $wanted -or $wanted.Length -gt 200) { throw (New-Object CuaError 'invalid_request', 'An application name is required.') }
  if ($reuse) { $there = [Cua]::Raise($wanted); if ($null -ne $there) { return @{ name = $wanted; windows = @($there); already = $true } } }
  $apps = if ($reuse -and $script:startMenuAt -gt [DateTime]::UtcNow.AddMinutes(-10)) { $script:startMenu } else { Get-InstalledApps }
  $match = @($apps | Where-Object { $_.name -ieq $wanted })
  # Something may have been installed since the list was made.
  if ($match.Count -eq 0 -and $script:startMenuAt -lt [DateTime]::UtcNow.AddSeconds(-5) -and $null -ne $script:startMenu) { $apps = Get-InstalledApps; $match = @($apps | Where-Object { $_.name -ieq $wanted }); $script:startMenuAt = [DateTime]::MinValue }
  if (-not [object]::ReferenceEquals($apps, $script:startMenu)) { $script:startMenu = $apps; $script:startMenuAt = [DateTime]::UtcNow }
  if ($match.Count -eq 0) {
    $near = @($apps | Where-Object { $_.name -ilike ('*' + [WildcardPattern]::Escape($wanted) + '*') } | Select-Object -First 8 | ForEach-Object { '"' + $_.name + '"' })
    $hint = if ($near.Count) { ' Close names: ' + ($near -join ', ') + '.' } else { ' Use os_apps list to see the names.' }
    throw (New-Object CuaError 'app_not_found', ('No installed application is named "' + $wanted + '".' + $hint))
  }
  $app = $match[0]
  $before = @([Cua]::Windows() | ForEach-Object { [string]$_['id'] }); $front = [Cua]::Front()
  $explorer = Join-Path $env:SystemRoot 'explorer.exe'
  Start-Process -FilePath $explorer -ArgumentList ('shell:AppsFolder\' + $app.id)
  $windows = @(if ($reuse) { [Cua]::Came([string[]]$before, 7000, $front) } else { [Cua]::NewWindows([string[]]$before, 10000) })
  return @{ name = $app.name; windows = $windows }
}

# The plugin's action as the C# side takes it; absent fields stay empty or zero.
function ConvertTo-CuaAction($action) {
  $a = New-Object CuaAction
  $a.Type = [string]$action.type; $a.WindowId = [string]$action.windowId; $a.Button = [string]$action.button; $a.Key = [string]$action.key
  $a.Text = [string]$action.text; $a.Rid = [string]$action.rid; $a.Option = [string]$action.option; $a.ToRid = [string]$action.toRid; $a.Strategy = [string]$action.strategy
  $a.Format = [string]$action.format; $a.Prefix = [string]$action.prefix; $a.Suffix = [string]$action.suffix
  $a.SelectionType = [string]$action.selectionType; $a.ActionName = [string]$action.action; $a.Direction = [string]$action.direction; $a.Label = [string]$action.label
  foreach ($pair in @(@('X', 'x'), @('Y', 'y'), @('DeltaY', 'deltaY'), @('DeltaX', 'deltaX'), @('ToX', 'toX'), @('ToY', 'toY'), @('Count', 'count'), @('Repeat', 'repeat'), @('HoldMs', 'holdMs'))) {
    $value = $action.($pair[1]); if ($null -ne $value) { $a.($pair[0]) = [int]$value }
  }
  if ($null -ne $action.pages) { $a.Pages = [double]$action.pages }
  if ($null -ne $action.holdSeconds) { $a.HoldMs = [int][Math]::Round([double]$action.holdSeconds * 1000) }
  if ($null -ne $action.seconds) { $a.WaitMs = [int][Math]::Round([double]$action.seconds * 1000) }
  if ($null -ne $action.waitMs) { $a.WaitMs = [int]$action.waitMs }
  $a.HasPoint = ($null -ne $action.x -and $null -ne $action.y) -or -not [string]::IsNullOrEmpty($action.rid)
  if ($null -ne $action.modifiers) { $a.Modifiers = [string[]]@($action.modifiers | ForEach-Object { [string]$_ }) }
  if ($null -ne $action.expect) {
    $a.HasExpect = $true; $a.ExpectX = [int]$action.expect.x; $a.ExpectY = [int]$action.expect.y; $a.ExpectW = [int]$action.expect.w; $a.ExpectH = [int]$action.expect.h
  }
  return $a
}

# The reader for a caller that acts at once (windows-sight.cs) is loaded when one comes. Without it windows are read the other way.
$script:sight = $null
function Test-Sight {
  if ($null -eq $script:sight) { $script:sight = $false; try { Import-Engine 'windows-sight' @('windows-sight.cs'); $script:sight = $true } catch { } }
  return $script:sight
}

# Words from the picture of a window, for programs that say nothing of themselves.
. (Join-Path $PSScriptRoot 'windows-words.ps1')

# One request in, one reply out. The reply is a single JSON line (ConvertTo-Json -Compress escapes newlines).
function Get-Reply([string]$raw) {
  try {
    $raw = $raw.TrimStart([char]0xFEFF)
    if ($raw.Length -gt 65536) { throw (New-Object System.InvalidOperationException 'request too large') }
    $request = $raw | ConvertFrom-Json
    switch ($request.command) {
      'windows' {
        $appFilter = if ($null -ne $request.app) { [string]$request.app } else { $null }
        $incMin = $request.includeMinimized -eq $true
        return '{"ok":true,"value":' + [Cua]::Json([Cua]::Windows($appFilter, $incMin)) + '}'
      }
      'screenshot' {
        if ($request.quick -eq $true -and $null -eq $request.region -and (Test-Sight)) {
          # For a model that is to act at once: off the screen and small.
          $at = if ($request.windowId) { [Cua]::Frame([string]$request.windowId).window.bounds } else { @([Cua]::Screens() | Where-Object { if ($request.displayId) { $_.id -eq $request.displayId } else { $_.primary } })[0].bounds }
          $seen = if ($null -ne $at) { [XnSight]::Picture([IntPtr][long]"0$($request.windowId)", $at.x, $at.y, $at.w, $at.h, 1440) } else { '' }
          if ($seen -and $seen.Length -lt 1500000) { return '{"ok":true,"value":{"bounds":' + ($at | ConvertTo-Json -Compress) + ',' + $seen.Replace('"png":', '"pngBase64":') + '}}' }
        }
        $did = if ($null -ne $request.displayId) { [string]$request.displayId } else { $null }
        $reg = $request.region
        $hasReg = $null -ne $reg
        $rx = if ($hasReg -and $null -ne $reg.x) { [int]$reg.x } else { 0 }
        $ry = if ($hasReg -and $null -ne $reg.y) { [int]$reg.y } else { 0 }
        $rw = if ($hasReg -and $null -ne $reg.width) { [int]$reg.width } else { 0 }
        $rh = if ($hasReg -and $null -ne $reg.height) { [int]$reg.height } else { 0 }
        $value = [Cua]::Screenshot([string]$request.windowId, $did, $hasReg, $rx, $ry, $rw, $rh)
      }
      'displays' { return (ConvertTo-Json -InputObject @{ ok = $true; value = @([Cua]::Screens()) } -Depth 6 -Compress) }
      'cursor' { $value = [Cua]::CursorPos() }
      'clipboard_read' { $value = [Cua]::ReadClipboard() }
      'clipboard_write' { $value = [Cua]::WriteClipboard([string]$request.text) }
      'snapshot' {
        # For the one that works windows for the person: all that can be seen, and nothing that cannot.
        if ($request.boxes -eq $true -and (Test-Sight)) {
          $frame = [Cua]::Frame([string]$request.windowId); $at = $frame.window.bounds
          $seen = [XnSight]::Read([IntPtr][long]$request.windowId, [int]$request.maxNodes, '.', $at.x, $at.y, $at.w, $at.h)
          # "window":{...} and "dialog":{...} as they are, then the nodes.
          if ($seen -match '"role":"(?!Window|Text|Image|Document)') { return '{"ok":true,"value":' + ($frame | ConvertTo-Json -Depth 4 -Compress).TrimEnd('}') + '},' + $seen + '}}' }
        }
        $value = [Cua]::Look([string]$request.windowId, [string]$request.filter, ($request.boxes -eq $true), [string]$request.query, [string]$request.rid)
      }
      'words' { $value = Read-Words ([string]$request.windowId) }
      'input' {
        if ($null -eq $request.action) { throw (New-Object CuaError 'invalid_request', 'An input action is required.') }
        $action = ConvertTo-CuaAction $request.action
        $action.Browsers = $request.browsers -eq $true
        [Cua]::Quick = $request.quick -eq $true
        $value = [Cua]::Input($action)
      }
      'apps' { return (ConvertTo-Json -InputObject @{ ok = $true; value = @(Get-InstalledApps | ForEach-Object { @{ name = $_.name } }) } -Depth 4 -Compress) }
      'running_apps' { return (ConvertTo-Json -InputObject @{ ok = $true; value = @([Cua]::RunningApps()) } -Depth 5 -Compress) }
      'open_app' { $value = Open-InstalledApp ([string]$request.name) ($request.reuse -eq $true) }
      'access' { $value = [Cua]::AccessStatus() }
      default { throw (New-Object CuaError 'invalid_request', 'Unknown Windows computer-use command.') }
    }
    return '{"ok":true,"value":' + [Cua]::Json($value) + '}'
  } catch {
    $inner = $_.Exception
    while ($null -ne $inner -and -not ($inner.GetType().Name -eq 'CuaError') -and $null -ne $inner.InnerException) { $inner = $inner.InnerException }
    if ($null -ne $inner -and $inner.GetType().Name -eq 'CuaError') { $reply = @{ ok = $false; code = $inner.Code; message = $inner.Message } }
    elseif ($env:XUENESS_OS_CUA_DEBUG -eq '1') { $reply = @{ ok = $false; code = 'os_cua_execution_failed'; message = [string]$_.Exception } }
    else { $reply = @{ ok = $false; code = 'os_cua_execution_failed'; message = 'Windows did not complete the requested desktop action.' } }
    return ($reply | ConvertTo-Json -Depth 8 -Compress)
  }
}

# The package brings the C# compiled (build.mjs), under a name that holds the sum of its source; a checkout compiles it here.
function Import-Engine([string]$name, [string[]]$files, [string]$build) {
  $source = -join @($files | ForEach-Object { [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot $_), $utf8) })
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $sum = -join @($sha.ComputeHash($utf8.GetBytes($source))[0..11] | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
  $made = Join-Path $PSScriptRoot ('built\' + $name + '-' + $sum + '.dll')
  $parts = @('System.Drawing', 'System.Windows.Forms', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase')
  if ($build) { [void](New-Item -ItemType Directory -Force -Path $build); Add-Type -TypeDefinition $source -ReferencedAssemblies $parts -OutputAssembly (Join-Path $build ($name + '-' + $sum + '.dll')); return }
  if (Test-Path -LiteralPath $made) { try { Add-Type -Path $made; return } catch { } }
  Add-Type -TypeDefinition $source -ReferencedAssemblies $parts
}
if ($args.Count -eq 2 -and $args[0] -eq '-Build') {
  Import-Engine 'windows-cua' @('windows-cua.cs', 'windows-tree.cs') $args[1]
  Import-Engine 'windows-sight' @('windows-sight.cs') $args[1]
  Import-Engine 'windows-words' @('windows-words.cs') $args[1]
  exit 0
}
try {
  Import-Engine 'windows-cua' @('windows-cua.cs', 'windows-tree.cs')
  [Cua]::Init()
} catch {
  [Console]::Out.Write((@{ ok = $false; code = 'os_cua_execution_failed'; message = 'The Windows helper could not prepare its interop layer.' } | ConvertTo-Json -Compress))
  exit 1
}
if ($args -contains '-Serve') {
  # Long-lived mode: the interop layer is compiled once; each stdin line is one request, answered by one line.
  # The plugin keeps one such process per session of the plugin and ends it on cancel, timeout or disable.
  [Console]::Out.WriteLine('{"ready":true}'); [Console]::Out.Flush()
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    if (-not $line.Trim()) { continue }
    [Console]::Out.WriteLine((Get-Reply $line)); [Console]::Out.Flush()
  }
} else {
  [Console]::Out.Write((Get-Reply ([Console]::In.ReadToEnd())))
}
