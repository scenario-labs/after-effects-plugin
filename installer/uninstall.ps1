# Scenario for After Effects: uninstaller for Windows (SPEC 9).
#
# One confirmation removes the bridge, the panel, the server and the client entries the installer added (each after a
# dated backup). It then asks, item by item, before removing what holds your work or your sign-in. Same steps, order
# and messages as "Uninstall Scenario for After Effects.command" on macOS.
#
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1               asks
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-Yes] [-All]
#       -Yes          removes the parts of the first list, answers no to every later question
#       -Yes -All     removes everything it lists
#
# Status: written, not run. No Windows machine was available during the build.

param(
  [switch]$Yes,
  [switch]$All,
  [switch]$Help
)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

$AeVersion = '27.0'
$PanelId = 'com.scenario.aftereffects.panel'
$BridgeFile = 'scenario_after_effects.jsx'
$LocalName = 'scenario-after-effects'
$HostedName = 'scenario'
$HostedUrl = 'https://mcp.scenario.com/mcp'
$KeyResource = 'com.scenario.aftereffects'

$Usage = 'Usage: powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-Yes] [-All]'

function Say([string]$Text = '') { Write-Host $Text }

function Die([string]$Text) {
  [Console]::Error.WriteLine('')
  [Console]::Error.WriteLine($Text)
  exit 1
}

function Ask([string]$Question) {
  # true for yes. With -Yes the answer is no, unless -All.
  if ($Yes) { return [bool]$All }
  Write-Host ($Question + ' [y/N] ') -NoNewline
  $a = [Console]::In.ReadLine()
  if ($null -eq $a) { $a = '' }
  return ($a -cin @('y', 'Y', 'yes', 'Yes', 'YES'))
}

function Test-ReparsePoint([string]$Path) {
  # The Windows form of "a link": a symbolic link, a junction or any other reparse point. Not followed.
  try { $a = [System.IO.File]::GetAttributes($Path) } catch { return $false }
  return (($a -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

function Test-Under([string]$Path, [string]$Root) {
  $p = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
  $r = [System.IO.Path]::GetFullPath($Root).TrimEnd('\')
  return $p.StartsWith($r + '\', [System.StringComparison]::OrdinalIgnoreCase)
}

function Remove-TreeNoFollow([string]$Dir) {
  # a link inside is removed as a link: what it points to is never entered.
  foreach ($e in [System.IO.Directory]::GetFileSystemEntries($Dir)) {
    $a = [System.IO.File]::GetAttributes($e)
    if (($a -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
      if (($a -band [System.IO.FileAttributes]::Directory) -ne 0) { [System.IO.Directory]::Delete($e, $false) } else { [System.IO.File]::Delete($e) }
    } elseif (($a -band [System.IO.FileAttributes]::Directory) -ne 0) {
      Remove-TreeNoFollow $e
    } else {
      if (($a -band [System.IO.FileAttributes]::ReadOnly) -ne 0) { [System.IO.File]::SetAttributes($e, [System.IO.FileAttributes]::Normal) }
      [System.IO.File]::Delete($e)
    }
  }
  $da = [System.IO.File]::GetAttributes($Dir)
  if (($da -band [System.IO.FileAttributes]::ReadOnly) -ne 0) { [System.IO.File]::SetAttributes($Dir, ($da -bxor [System.IO.FileAttributes]::ReadOnly)) }
  [System.IO.Directory]::Delete($Dir, $false)
}

function Remove-OwnedTree([string]$Path, [string]$Root) {
  # Every folder removal goes through here: an empty path, a path not under the given root (the data root, the CEP
  # extensions folder or the CEP cache folder), or a link on the way from the root to the folder is refused.
  if ([string]::IsNullOrEmpty($Path) -or [string]::IsNullOrEmpty($Root)) { Die 'A folder was to be removed with no path given. Nothing more was removed.' }
  if (-not (Test-Under $Path $Root)) { Die "$Path is not under $Root. It was not removed." }
  $stop = [System.IO.Path]::GetFullPath($Root).TrimEnd('\')
  $cur = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
  while ($cur.Length -gt $stop.Length) {
    if (Test-ReparsePoint $cur) { Die "$cur is a link. This uninstaller does not remove through a link." }
    $cur = Split-Path -Path $cur -Parent
  }
  if (Test-ReparsePoint $stop) { Die "$stop is a link. This uninstaller does not remove through a link." }
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return }
  Remove-TreeNoFollow ([System.IO.Path]::GetFullPath($Path))
}

function Invoke-Native([string]$Exe, [string[]]$ArgList) {
  # a command's standard output as lines, and its exit code. Its error output is dropped.
  # Arguments go as an array so that each one reaches the command as written.
  $ErrorActionPreference = 'Continue'
  $out = & $Exe @ArgList 2>$null
  $code = $LASTEXITCODE
  return New-Object PSObject -Property @{ Code = $code; Lines = @($out) }
}

function Invoke-Helper([string[]]$ArgList) {
  # the helper prints one line of JSON: that line, parsed, and the exit code
  $r = Invoke-Native $Py (@('-I', $Helper) + $ArgList)
  $json = $null
  $line = @($r.Lines | Where-Object { ([string]$_).StartsWith('{') }) | Select-Object -Last 1
  if ($line) {
    try { $json = ConvertFrom-Json -InputObject ([string]$line) } catch { $json = $null }
  }
  return New-Object PSObject -Property @{ Code = $r.Code; Json = $json }
}

function Get-Field($Object, [string]$Name) {
  if ($null -eq $Object) { return '' }
  $p = $Object.PSObject.Properties[$Name]
  if ($null -eq $p -or $null -eq $p.Value) { return '' }
  return $p.Value
}

function Find-Cli([string]$Name) {
  $c = Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $c) { return $null }
  return $c.Path
}

function Contains-Text([string]$Haystack, [string]$Needle) {
  return ($Haystack.IndexOf($Needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
}

function Test-Recorded([string]$Line) {
  if (-not (Test-Path -LiteralPath $Record -PathType Leaf)) { return $false }
  return (@(Get-Content -LiteralPath $Record) -ccontains $Line)
}

if ($Help) { Say $Usage; exit 0 }

if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { Die 'This uninstaller is for Windows. On macOS, use Uninstall Scenario for After Effects.command.' }
$AppData = $env:APPDATA
$LocalAppData = $env:LOCALAPPDATA
$UserProfile = $env:USERPROFILE
if ([string]::IsNullOrEmpty($AppData) -or [string]::IsNullOrEmpty($LocalAppData) -or [string]::IsNullOrEmpty($UserProfile) -or -not (Test-Path -LiteralPath $UserProfile -PathType Container)) { Die 'No user profile folder.' }

$ScenarioDir = Join-Path $AppData 'Scenario'
$Data = Join-Path $ScenarioDir 'After Effects'
$App = Join-Path $Data 'app'
$Py = Join-Path $App 'server\.venv\Scripts\python.exe'
$Helper = Join-Path $App 'lib\scenario_install.py'
$Record = Join-Path $App 'clients-installed.txt'
# [to measure on Windows] the user Startup scripts folder of After Effects 27.0
$Startup = Join-Path $AppData "Adobe\After Effects\$AeVersion\Scripts\Startup"
$Cep = Join-Path $AppData 'Adobe\CEP\extensions'
# [to measure on Windows] where CEP keeps the panel's cache
$CepCache = Join-Path $LocalAppData 'Temp\cep_cache'
$CursorFile = Join-Path $UserProfile '.cursor\mcp.json'
$DesktopFile = Join-Path $AppData 'Claude\claude_desktop_config.json'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

# This script may run from app\, which it removes: work from the profile folder so no folder of the plugin is in use.
Set-Location -LiteralPath $UserProfile

if ((Test-ReparsePoint $ScenarioDir) -or (Test-ReparsePoint $Data)) { Die "$Data is reached through a link. This uninstaller does not remove through a link. Nothing was removed." }

while ($null -ne (Get-Process -Name AfterFX -ErrorAction SilentlyContinue)) {
  if ($Yes) { Die 'After Effects is running. Quit it, then run this uninstaller again.' }
  Write-Host 'Quit After Effects, then press Enter. ' -NoNewline
  if ($null -eq [Console]::In.ReadLine()) { Die 'Stopped.' }
}

try {

  # ---- the first list: one confirmation

  $bridge = Join-Path $Startup $BridgeFile
  $panelDir = Join-Path $Cep $PanelId
  Say 'Scenario for After Effects: uninstall'
  Say ''
  Say 'This removes:'
  if ((Test-Path -LiteralPath $bridge) -or (Test-ReparsePoint $bridge)) { Say "  the bridge       $bridge" }
  if ((Test-Path -LiteralPath $panelDir) -or (Test-ReparsePoint $panelDir)) { Say "  the panel        $panelDir\" }
  if (Test-Path -LiteralPath $App -PathType Container) { Say "  the server       $App\ (uv, Python, packages)" }
  $hasRecord = (Test-Path -LiteralPath $Record -PathType Leaf) -and ((Get-Item -LiteralPath $Record).Length -gt 0)
  if ($hasRecord) {
    foreach ($line in @(Get-Content -LiteralPath $Record)) {
      switch -CaseSensitive ($line) {
        'claude_code local' { Say "  a client entry   Claude Code: this plugin's entry" }
        'claude_code hosted' { Say '  a client entry   Claude Code: hosted Scenario MCP' }
        'codex local' { Say "  a client entry   Codex: this plugin's entry" }
        'codex hosted' { Say '  a client entry   Codex: hosted Scenario MCP' }
        'cursor local' { Say "  a client entry   Cursor: this plugin's entry (after a dated backup of its file)" }
        'cursor hosted' { Say '  a client entry   Cursor: hosted Scenario MCP (after a dated backup of its file)' }
        'claude_desktop local' { Say "  a client entry   Claude Desktop: this plugin's entry (after a dated backup of its file)" }
      }
    }
  }
  Say ''
  if (-not $Yes) {
    if (-not (Ask 'Remove these?')) { Die 'Nothing was removed.' }
  }

  # ---- client entries, while the plugin's Python is still there (every helper call comes before app\ is removed)

  function Remove-CliEntry([string]$Client, [string]$Label, [string]$Bin, [string]$Name) {
    # removes the entry; on a failure, says so and gives the command to run later
    if ($Client -eq 'claude_code') { $cliArgs = @('mcp', 'remove', '--scope', 'user', $Name) } else { $cliArgs = @('mcp', 'remove', $Name) }
    if ((Invoke-Native $Bin $cliArgs).Code -eq 0) {
      Say "  ${Label}: removed $Name."
    } else {
      Say ("  ${Label}: $Name could not be removed. To remove it later, run in a Command Prompt: `"$Bin`" " + ($cliArgs -join ' '))
    }
  }

  function Remove-WithCli([string]$Client, [string]$Label, [string]$Name) {
    $bin = Find-Cli $Name
    if ($null -eq $bin) {
      Say "  ${Label}: its command ($Name) was not found. Remove the server named $LocalName in $Label yourself."
      return
    }
    if (Test-Recorded "$Client local") {
      $shown = ((Invoke-Native $bin @('mcp', 'get', $LocalName)).Lines -join "`n")
      if ($shown -eq '') {
        Say "  ${Label}: no server named $LocalName. Nothing to remove."
      } elseif (Contains-Text $shown $Py) {
        Remove-CliEntry $Client $Label $bin $LocalName
      } else {
        Say "  ${Label}: the server named $LocalName is not the one this plugin added. It was left as it is."
      }
    }
    if (Test-Recorded "$Client hosted") {
      $shown = ((Invoke-Native $bin @('mcp', 'get', $HostedName)).Lines -join "`n")
      if ((Contains-Text $shown 'header') -or (Contains-Text $shown 'Authorization') -or (Contains-Text $shown 'Bearer')) {
        # the address with headers is an entry the person rebuilt, often with their own key: not the one this plugin added
        Say "  ${Label}: $HostedName has headers, so it is not the entry this plugin added. It was left as it is."
      } elseif (@($shown -split "`n" | Where-Object { $_ -cmatch ('^\s*([A-Za-z_]+:\s+)?' + [regex]::Escape($HostedUrl) + '\s*$') }).Count -gt 0) {
        # the address must be a line of its own, after an optional label ("URL: ", "url: "), with nothing else on it
        if (Ask "  ${Label}: also remove hosted Scenario MCP ($HostedName)? Other tools of yours may use it.") {
          Remove-CliEntry $Client $Label $bin $HostedName
        } else {
          Say "  ${Label}: $HostedName was kept."
        }
      } else {
        Say "  ${Label}: $HostedName is not the entry this plugin added, or is gone. Nothing was changed."
      }
    }
  }

  $Noted = New-Object System.Collections.ArrayList

  function Write-BackupNote([string]$Label, $Json) {
    # a backup of a file with headers or env values may hold a key or a token: say where it is, once
    $b = [string](Get-Field $Json 'backup')
    $cred = Get-Field $Json 'credentials'
    if (($cred -is [bool]) -and $cred -and $b -ne '' -and -not ($Noted -ccontains $b)) {
      [void]$Noted.Add($b)
      Say "  ${Label}: the backup $b may hold a key or a token (the file has a headers or env value). Remove it when you no longer need it."
    }
  }

  function Remove-WithFile([string]$Client, [string]$Label, [string]$File) {
    if (-not (Test-Path -LiteralPath $Py -PathType Leaf) -or -not (Test-Path -LiteralPath $Helper -PathType Leaf)) {
      Say "  ${Label}: the plugin's Python is gone, so $File was not edited. Remove the server named $LocalName from it yourself."
      return
    }
    if (Test-Recorded "$Client local") {
      $r = Invoke-Helper @('client-remove', '--file', $File, '--name', $LocalName, '--stamp', $Stamp, '--command', $Py)
      $res = [string](Get-Field $r.Json 'result')
      if ($res -eq 'removed') { Say ("  ${Label}: removed $LocalName from $File (backup: " + [string](Get-Field $r.Json 'backup') + ')'); Write-BackupNote $Label $r.Json }
      elseif ($res -eq 'absent') { Say "  ${Label}: no server named $LocalName in $File." }
      elseif ($res -eq 'kept') { Say "  ${Label}: the server named $LocalName in $File is not the one this plugin added. It was left as it is." }
      else { Say ("  ${Label}: $File was not changed. " + [string](Get-Field $r.Json 'reason')) }
    }
    if (Test-Recorded "$Client hosted") {
      if (Ask "  ${Label}: also remove hosted Scenario MCP ($HostedName) from ${File}? Other tools of yours may use it.") {
        $r = Invoke-Helper @('client-remove', '--file', $File, '--name', $HostedName, '--stamp', $Stamp, '--url', $HostedUrl)
        $res = [string](Get-Field $r.Json 'result')
        if ($res -eq 'removed') { Say ("  ${Label}: removed $HostedName from $File (backup: " + [string](Get-Field $r.Json 'backup') + ')'); Write-BackupNote $Label $r.Json }
        elseif ($res -eq 'kept') { Say "  ${Label}: $HostedName in $File is not exactly the entry this plugin added (another address, headers or env). It was kept." }
        elseif ($res -eq 'absent') { Say "  ${Label}: no server named $HostedName in $File. Nothing was changed." }
        else { Say ("  ${Label}: $File was not changed. " + [string](Get-Field $r.Json 'reason')) }
      } else {
        Say "  ${Label}: $HostedName was kept."
      }
    }
  }

  if ($hasRecord) {
    if ((Test-Recorded 'claude_code local') -or (Test-Recorded 'claude_code hosted')) { Remove-WithCli 'claude_code' 'Claude Code' 'claude' }
    if ((Test-Recorded 'codex local') -or (Test-Recorded 'codex hosted')) { Remove-WithCli 'codex' 'Codex' 'codex' }
    if ((Test-Recorded 'cursor local') -or (Test-Recorded 'cursor hosted')) { Remove-WithFile 'cursor' 'Cursor' $CursorFile }
    if (Test-Recorded 'claude_desktop local') { Remove-WithFile 'claude_desktop' 'Claude Desktop' $DesktopFile }
  }

  # ---- the bridge, the panel, the server

  # the folders on the way, from the roaming profile down: the installer never writes through a link in them
  $bridgeLinked = @((Join-Path $AppData 'Adobe'), (Join-Path $AppData 'Adobe\After Effects'), (Join-Path $AppData "Adobe\After Effects\$AeVersion"),
    (Join-Path $AppData "Adobe\After Effects\$AeVersion\Scripts"), $Startup) | Where-Object { Test-ReparsePoint $_ } | Select-Object -First 1
  $panelLinked = @((Join-Path $AppData 'Adobe'), (Join-Path $AppData 'Adobe\CEP'), $Cep) | Where-Object { Test-ReparsePoint $_ } | Select-Object -First 1
  if ($null -ne $bridgeLinked -and ((Test-Path -LiteralPath $bridge) -or (Test-ReparsePoint $bridge))) {
    Say "  The bridge was left as it is: $bridgeLinked is a link. This uninstaller does not remove through a link."
  } elseif (Test-ReparsePoint $bridge) {
    Say "  The bridge at $bridge is a link (a development install). It was left as it is."
  } elseif (Test-Path -LiteralPath $bridge -PathType Leaf) {
    Remove-Item -LiteralPath $bridge -Force
    Say '  Removed the bridge.'
  }
  if ($null -ne $panelLinked -and ((Test-Path -LiteralPath $panelDir) -or (Test-ReparsePoint $panelDir))) {
    Say "  The panel was left as it is: $panelLinked is a link. This uninstaller does not remove through a link."
  } elseif (Test-ReparsePoint $panelDir) {
    Say "  The panel at $panelDir is a link (a development install). It was left as it is."
  } elseif (Test-Path -LiteralPath $panelDir -PathType Container) {
    Remove-OwnedTree $panelDir $Cep
    Say '  Removed the panel.'
  }
  # [to measure on Windows] that PowerShell does not hold this script file open while it runs from app\
  if (Test-ReparsePoint $App) {
    Say "  $App is a link. It was left as it is."
  } elseif (Test-Path -LiteralPath $App -PathType Container) {
    Remove-OwnedTree $App $Data
    Say '  Removed the server.'
  }

  # ---- then, item by item

  Say ''
  $jobDirs = @('inbox', 'running', 'outbox', 'done', 'failed', 'work', 'clients')
  $hasMailbox = $false
  foreach ($d in $jobDirs) {
    $p = Join-Path $Data $d
    if ((Test-Path -LiteralPath $p -PathType Container) -and -not (Test-ReparsePoint $p)) { $hasMailbox = $true }
  }
  $status = Join-Path $Data 'status.json'
  if ($hasMailbox -or (Test-Path -LiteralPath $status -PathType Leaf)) {
    if (Ask "Remove the job folders, with the frames and sheets the tools captured (in ${Data}: the folders inbox, running, outbox, done, failed, work and clients, and the file status.json)?") {
      foreach ($d in $jobDirs) {
        $p = Join-Path $Data $d
        if ((Test-Path -LiteralPath $p -PathType Container) -and -not (Test-ReparsePoint $p)) { Remove-OwnedTree $p $Data }
      }
      foreach ($f in @($status, (Join-Path $Data 'status.json.tmp'))) {
        if ((Test-Path -LiteralPath $f -PathType Leaf) -and -not (Test-ReparsePoint $f)) { Remove-Item -LiteralPath $f -Force }
      }
      Say '  Removed.'
    }
  }
  $imports = Join-Path $Data 'imports'
  if ((Test-Path -LiteralPath $imports -PathType Container) -and -not (Test-ReparsePoint $imports)) {
    if (Ask "Remove the files the plugin imported into projects that were never saved ($imports)? Projects that use these files will show them as missing.") {
      Remove-OwnedTree $imports $Data
      Say '  Removed.'
    }
  }
  $panelData = Join-Path $Data 'panel'
  if ((Test-Path -LiteralPath $panelData -PathType Container) -and -not (Test-ReparsePoint $panelData)) {
    if (Ask "Remove the panel's list of jobs and its logs ($panelData)? Jobs that are still running on Scenario will no longer be followed here.") {
      Remove-OwnedTree $panelData $Data
      Say '  Removed.'
    }
  }

  # the saved key: Windows PasswordVault credentials whose resource is the plugin's. "None found" throws: nothing to remove.
  $vault = $null
  $found = @()
  try {
    $null = [Windows.Security.Credentials.PasswordVault, Windows.Security.Credentials, ContentType = WindowsRuntime]
    $vault = New-Object Windows.Security.Credentials.PasswordVault
    $found = @($vault.FindAllByResource($KeyResource))
  } catch {
    $found = @()
  }
  if ($found.Count -gt 0) {
    if (Ask 'Remove the Scenario key this plugin saved in your Windows credential vault? The key stays valid until you delete it on app.scenario.com.') {
      $n = 0
      foreach ($c in $found) {
        try { $vault.Remove($c); $n++ } catch { }
      }
      if ($n -gt 0) {
        Say '  Removed.'
      } else {
        Say "  The key was not removed: it is still saved in your Windows credential vault. To delete it by hand, open Credential Manager, Web Credentials, and delete the entry $KeyResource."
      }
    }
  }

  $backups = New-Object System.Collections.ArrayList
  foreach ($f in @($CursorFile, $DesktopFile)) {
    $dir = Split-Path -Path $f -Parent
    $leaf = Split-Path -Path $f -Leaf
    if ((Test-Path -LiteralPath $dir -PathType Container) -and -not (Test-ReparsePoint $dir)) {
      foreach ($b in @(Get-ChildItem -LiteralPath $dir -Filter "$leaf.scenario-backup-*" -File -Force -ErrorAction SilentlyContinue)) {
        if (-not (Test-ReparsePoint $b.FullName)) { [void]$backups.Add($b.FullName) }
      }
    }
  }
  if ($backups.Count -gt 0) {
    Say 'Backups of client files made by this plugin:'
    foreach ($b in $backups) { Say "  $b" }
    if (Ask 'Remove these backups?') {
      foreach ($b in $backups) {
        if ((Test-Path -LiteralPath $b -PathType Leaf) -and -not (Test-ReparsePoint $b)) { Remove-Item -LiteralPath $b -Force }
      }
      Say '  Removed.'
    }
  }

  $caches = New-Object System.Collections.ArrayList
  if ((Test-Path -LiteralPath $CepCache -PathType Container) -and -not (Test-ReparsePoint $CepCache)) {
    foreach ($c in @(Get-ChildItem -LiteralPath $CepCache -Directory -Force -ErrorAction SilentlyContinue)) {
      if ($c.Name.IndexOf($PanelId, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and -not (Test-ReparsePoint $c.FullName)) { [void]$caches.Add($c.FullName) }
    }
  }
  if ($caches.Count -gt 0) {
    if (Ask "Remove the panel's browser cache (under $CepCache)?") {
      foreach ($c in $caches) { Remove-OwnedTree $c $CepCache }
      Say '  Removed.'
    }
  }

  # empty folders of the plugin go; a folder that still holds something stays
  foreach ($d in @($Data, $ScenarioDir)) {
    if ((Test-Path -LiteralPath $d -PathType Container) -and -not (Test-ReparsePoint $d)) {
      try { [System.IO.Directory]::Delete($d, $false) } catch { }
    }
  }

  Say ''
  Say 'Done. What may remain:'
  Say "  the Scenario section of After Effects' own settings (the two switches' stored value, which a new install ignores);"
  Say '  files the plugin wrote inside your projects (<project folder>\Scenario\);'
  Say "  the folders Scripts\Startup and CEP\extensions, without this plugin's files (the installer makes them when they are missing);"
  Say '  anything you answered no to above.'

} catch {
  [Console]::Error.WriteLine('')
  [Console]::Error.WriteLine(('The uninstall stopped (line {0}): {1}' -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message))
  [Console]::Error.WriteLine('What was removed before this point stays removed. Run this uninstaller again to go on.')
  exit 1
}
