# Scenario for After Effects: installer for Windows (SPEC 9).
#
# It writes only under this account's user profile (%APPDATA%). It never asks for administrator rights, never quits
# After Effects, never changes an After Effects preference, never touches the registry (so never writes
# PlayerDebugMode), and never writes a Scenario key or token anywhere. Same steps, order and messages as
# "Install Scenario for After Effects.command" on macOS.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1                      asks before each choice
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Yes] [-Clients claude_code,codex,cursor,claude_desktop] [-Hosted]
#
# Status: written, not run. No Windows machine was available during the build.

param(
  [switch]$Yes,
  [string]$Clients,
  [switch]$Hosted,
  [switch]$Help
)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Version = '0.1.1'  # x-release-please-version
$AeVersion = '27.0'
$PythonVersion = '3.11.13'
# uv, pinned: the Windows x64 wheel of release 0.13.6 on PyPI, fetched with no redirect allowed.
$UvVersion = '0.13.6'
$UvUrl = 'https://files.pythonhosted.org/packages/7c/9d/714523188aea3054644d8e69ae8089aac70325a3cee2d3d05509d4f23398/uv-0.13.6-py3-none-win_amd64.whl'
$UvSha = '7c9bc35ccb65932d8dc10a0669f9c805eaa3c9827ce18ecbecb1bd67944b2cdf'
$UvEntry = 'uv-0.13.6.data/scripts/uv.exe'
# The panel's expected hash, written here when the release is packaged (tools/package.py).
$PanelSha256 = '@PANEL_SHA256@'
# The SHA-256 of SHA256SUMS.txt, the list of every file of the payload and of the uninstallers with its SHA-256,
# written here when the release is packaged. The whole payload is checked against that list before anything is
# written or downloaded. A list shipped in the same folder as what it lists detects damage (a mixed, incomplete or
# corrupted download); it does not detect a deliberate change by someone who can rewrite the list and this installer
# too. Only a hash published apart from the download (beside the link) or a signature can do that.
$PayloadListSha256 = '@PAYLOAD_LIST_SHA256@'
$PanelId = 'com.scenario.aftereffects.panel'
$BridgeFile = 'scenario_after_effects.jsx'
$LocalName = 'scenario-after-effects'
$HostedName = 'scenario'
$HostedUrl = 'https://mcp.scenario.com/mcp'

$Usage = 'Usage: powershell -ExecutionPolicy Bypass -File install.ps1 [-Yes] [-Clients claude_code,codex,cursor,claude_desktop] [-Hosted]'

$script:Step = 'start'

function Say([string]$Text = '') { Write-Host $Text }

function Die([string]$Text) {
  [Console]::Error.WriteLine('')
  [Console]::Error.WriteLine($Text)
  exit 1
}

function Ask([string]$Question) {
  # true for yes. With -Yes nothing is asked and the answer is no.
  if ($Yes) { return $false }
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

function Own-Dir([string]$Dir) {
  # one folder of the plugin, never through a link, one level at a time.
  # Windows has no mode bits: no ACL is changed here, the folder takes the ACL of the user profile it is in.
  if (Test-ReparsePoint $Dir) { Die "$Dir is a link. This installer does not write through a link." }
  if ((Test-Path -LiteralPath $Dir) -and -not (Test-Path -LiteralPath $Dir -PathType Container)) { Die "$Dir exists and is not a folder." }
  if (-not (Test-Path -LiteralPath $Dir -PathType Container)) { [void][System.IO.Directory]::CreateDirectory($Dir) }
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
  # Every folder removal goes through here: an empty path, a path not under the given root, or a link on the way
  # from the root to the folder is refused.
  if ([string]::IsNullOrEmpty($Path) -or [string]::IsNullOrEmpty($Root)) { Die 'A folder was to be removed with no path given. Nothing was removed.' }
  if (-not (Test-Under $Path $Root)) { Die "$Path is not under $Root. It was not removed." }
  $stop = [System.IO.Path]::GetFullPath($Root).TrimEnd('\')
  $cur = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
  while ($cur.Length -gt $stop.Length) {
    if (Test-ReparsePoint $cur) { Die "$cur is a link. This installer does not remove through a link." }
    $cur = Split-Path -Path $cur -Parent
  }
  if (Test-ReparsePoint $stop) { Die "$stop is a link. This installer does not remove through a link." }
  if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return }
  Remove-TreeNoFollow ([System.IO.Path]::GetFullPath($Path))
}

function Quote-Arg([string]$Arg) {
  # the quoting rules of the Windows C runtime, for ProcessStartInfo.Arguments
  if ($Arg.Length -gt 0 -and $Arg -notmatch '[\s"]') { return $Arg }
  $s = $Arg -replace '(\\*)"', '$1$1\"'
  $s = $s -replace '(\\+)$', '$1$1'
  return '"' + $s + '"'
}

function Start-Clean([string]$Exe, [string[]]$ArgList, [string]$WorkDir, [hashtable]$Extra) {
  # a child process with a cleaned environment: these variables and no other. Its output goes to this console.
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe
  $psi.Arguments = (($ArgList | ForEach-Object { Quote-Arg $_ }) -join ' ')
  $psi.WorkingDirectory = $WorkDir
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables.Clear()
  $psi.EnvironmentVariables['SystemRoot'] = $SystemRoot
  $psi.EnvironmentVariables['SystemDrive'] = $SystemDrive
  $psi.EnvironmentVariables['TEMP'] = $TmpDir
  $psi.EnvironmentVariables['TMP'] = $TmpDir
  $psi.EnvironmentVariables['USERPROFILE'] = $UserProfile
  $psi.EnvironmentVariables['APPDATA'] = $AppData
  $psi.EnvironmentVariables['LOCALAPPDATA'] = $LocalAppData
  $psi.EnvironmentVariables['PATH'] = (Join-Path $SystemRoot 'System32')
  if ($null -ne $Extra) {
    foreach ($k in $Extra.Keys) { $psi.EnvironmentVariables[$k] = [string]$Extra[$k] }
  }
  $p = [System.Diagnostics.Process]::Start($psi)
  $p.WaitForExit()
  return $p.ExitCode
}

function Invoke-Native([string]$Exe, [string[]]$ArgList) {
  # a command's standard output as lines, and its exit code. Its error output is dropped (">/dev/null 2>&1").
  # Arguments go as an array so that "--" reaches the command as written.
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
  # the client's own command, as this shell finds it
  $c = Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $c) { return $null }
  return $c.Path
}

function Assert-NoLink([string]$Path) {
  # before a write into app\: a file (or folder) there that is a link stops the install, its target untouched
  if (Test-ReparsePoint $Path) { Die "$Path is a link. This installer does not write through a link." }
}

function Add-Record([string]$Line) {
  # what the uninstaller may take back
  Assert-NoLink $Record
  $have = @()
  if (Test-Path -LiteralPath $Record -PathType Leaf) { $have = @(Get-Content -LiteralPath $Record) }
  if ($have -cnotcontains $Line) { [System.IO.File]::AppendAllText($Record, $Line + "`r`n", [System.Text.Encoding]::ASCII) }
}

# ---- arguments

if ($Help) { Say $Usage; exit 0 }
$ClientsGiven = $PSBoundParameters.ContainsKey('Clients')
$Picked = New-Object System.Collections.ArrayList
if ($ClientsGiven) {
  foreach ($c in ($Clients -split ',')) {
    $c = $c.Trim()
    if ($c -eq '') { continue }
    if (@('claude_code', 'codex', 'cursor', 'claude_desktop') -cnotcontains $c) { Die "Unknown client: $c (claude_code, codex, cursor, claude_desktop)" }
    [void]$Picked.Add($c)
  }
}
$WantHosted = [bool]$Hosted

# ---- checks, before anything is written

$script:Step = 'checks'
if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) { Die 'This installer is for Windows. On macOS, use Install Scenario for After Effects.command.' }
$AppData = $env:APPDATA
$LocalAppData = $env:LOCALAPPDATA
$UserProfile = $env:USERPROFILE
$SystemRoot = $env:SystemRoot
$SystemDrive = $env:SystemDrive
if ([string]::IsNullOrEmpty($AppData) -or [string]::IsNullOrEmpty($LocalAppData) -or [string]::IsNullOrEmpty($UserProfile) -or -not (Test-Path -LiteralPath $UserProfile -PathType Container)) { Die 'No user profile folder.' }
if ([string]::IsNullOrEmpty($SystemRoot) -or [string]::IsNullOrEmpty($SystemDrive)) { Die 'No Windows folder (SystemRoot).' }

# Only x64 is supported. An x64 PowerShell on an ARM64 computer reports AMD64 in PROCESSOR_ARCHITECTURE, so the
# processor itself is asked as well. [to measure on Windows] what an x64 PowerShell reports on an ARM64 computer.
$arch = [string]$env:PROCESSOR_ARCHITECTURE
$arch6432 = [string]$env:PROCESSOR_ARCHITEW6432
$cpuArch = $null
try { $cpuArch = (Get-CimInstance -ClassName Win32_Processor -ErrorAction Stop | Select-Object -First 1).Architecture } catch { $cpuArch = $null }
if ($arch -eq 'ARM64' -or $arch6432 -eq 'ARM64' -or $cpuArch -eq 12) { Die 'This installer supports Windows on x64 processors only. This computer has an ARM64 processor.' }
if ($arch -ne 'AMD64' -and $arch6432 -ne 'AMD64') { Die "This computer's processor is not supported." }

$Here = $PSScriptRoot
$Payload = Join-Path $Here 'payload'
$ScenarioDir = Join-Path $AppData 'Scenario'
$Data = Join-Path $ScenarioDir 'After Effects'
$App = Join-Path $Data 'app'
$Py = Join-Path $App 'server\.venv\Scripts\python.exe'
$Helper = Join-Path $App 'lib\scenario_install.py'
$Record = Join-Path $App 'clients-installed.txt'
$TmpDir = Join-Path $App 'tmp'
$AeBase = Join-Path $AppData 'Adobe\After Effects'
$AeUser = Join-Path $AeBase $AeVersion
# [to measure on Windows] the user Startup scripts folder of After Effects 27.0
$Startup = Join-Path $AeUser 'Scripts\Startup'
$Cep = Join-Path $AppData 'Adobe\CEP\extensions'
$CursorFile = Join-Path $UserProfile '.cursor\mcp.json'
$DesktopFile = Join-Path $AppData 'Claude\claude_desktop_config.json'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

# the copy in installer\ has no hashes: it says so before it looks for the payload it does not have
if ($PanelSha256.StartsWith('@') -or $PayloadListSha256.StartsWith('@')) { Die 'This installer was not packaged (no panel hash). Build the release with tools/package.py.' }
foreach ($f in @('VERSION', "host\$BridgeFile", 'panel\index.html', 'panel\CSXS\manifest.xml', 'server\pyproject.toml', 'server\uv.lock', 'server\src\scenario_after_effects\__main__.py', 'lib\scenario_install.py')) {
  $p = Join-Path $Payload $f
  if (-not (Test-Path -LiteralPath $p -PathType Leaf) -or (Test-ReparsePoint $p)) {
    Die ('This download is incomplete: payload\' + $f + ' is missing. Download it again.')
  }
}
$payloadVersion = ([System.IO.File]::ReadAllText((Join-Path $Payload 'VERSION'))).TrimEnd("`r", "`n")
if ($payloadVersion -ne $Version) { Die 'This download is mixed: the installer and its payload are different versions.' }
# a CEP .debug file opens an unauthenticated debugging port: a release never holds one (SPEC 8)
if (@(Get-ChildItem -LiteralPath $Payload -Recurse -Force -Filter '.debug' -ErrorAction SilentlyContinue).Count -gt 0) { Die 'This download holds a debugging file (.debug) that a release never holds. It was not installed. Download it again.' }
# every file of the payload, against the list this installer was packaged with (see $PayloadListSha256 above)
$List = Join-Path $Here 'SHA256SUMS.txt'
if (-not (Test-Path -LiteralPath $List -PathType Leaf) -or (Test-ReparsePoint $List)) { Die 'This download is incomplete: SHA256SUMS.txt is missing. Nothing was changed. Download it again.' }
if ((Get-FileHash -LiteralPath $List -Algorithm SHA256).Hash.ToLowerInvariant() -ne $PayloadListSha256) { Die 'This download is mixed: SHA256SUMS.txt is not the list this installer was made with. Nothing was changed. Download it again.' }
$Differs = 'This download is not the one this installer was made for: a file differs from its list. Nothing was changed. Download it again.'
$listed = New-Object System.Collections.Hashtable ([System.StringComparer]::Ordinal)
foreach ($line in [System.IO.File]::ReadAllLines($List)) {
  if ($line -cmatch '^([0-9a-f]{64})  (.+)$') { $listed[$Matches[2]] = $Matches[1] } else { Die $Differs }
}
foreach ($e in @(Get-ChildItem -LiteralPath $Payload -Recurse -Force)) {
  if (($e.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { Die 'This download holds a link or a special file in payload\. Nothing was changed. Download it again.' }
}
$present = @(Get-ChildItem -LiteralPath $Payload -Recurse -Force -File | Where-Object { $_.Name -ne '.DS_Store' } | ForEach-Object { 'payload/' + $_.FullName.Substring($Payload.Length + 1).Replace('\', '/') })
$listedPayload = @($listed.Keys | Where-Object { $_.StartsWith('payload/', [System.StringComparison]::Ordinal) })
if ($present.Count -ne $listedPayload.Count) { Die 'This download is not the one this installer was made for: payload\ holds other files than its list. Nothing was changed. Download it again.' }
foreach ($rel in $present) {
  if (-not $listed.ContainsKey($rel)) { Die 'This download is not the one this installer was made for: payload\ holds other files than its list. Nothing was changed. Download it again.' }
}
foreach ($rel in @($listed.Keys)) {
  $p = Join-Path $Here ($rel.Replace('/', '\'))
  if (-not (Test-Path -LiteralPath $p -PathType Leaf) -or (Test-ReparsePoint $p)) { Die $Differs }
  if ((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() -ne $listed[$rel]) { Die $Differs }
}
if (-not (Test-Path -LiteralPath $AeUser -PathType Container)) { Die "After Effects $AeVersion has not been started on this account yet. Start it once, quit it, then run this installer again." }
# the bridge's and the panel's folders are never reached through a link (a symbolic link or a junction), from the
# roaming profile down
foreach ($d in @((Join-Path $AppData 'Adobe'), $AeBase, $AeUser, (Join-Path $AeUser 'Scripts'), $Startup, (Join-Path $AppData 'Adobe\CEP'), $Cep)) {
  if (Test-ReparsePoint $d) { Die "$d is a link. This installer does not write through a link. Nothing was written." }
}
# the panel is signed when its download holds the signature file (checked above with the rest of the payload)
$PanelSigned = (Test-Path -LiteralPath (Join-Path $Payload 'panel\META-INF\signatures.xml') -PathType Leaf)

Say "Scenario for After Effects $Version"
Say ''
while ($null -ne (Get-Process -Name AfterFX -ErrorAction SilentlyContinue)) {
  if ($Yes) { Die 'After Effects is running. Quit it, then run this installer again.' }
  Write-Host 'Quit After Effects, then press Enter. ' -NoNewline
  if ($null -eq [Console]::In.ReadLine()) { Die 'Stopped.' }
}

Say 'This installer writes, under your user profile only:'
Say "  1. $App\"
Say "       bin\uv.exe    uv $UvVersion, downloaded from files.pythonhosted.org (about 15 MB), checksum checked"
Say "       python\       Python $PythonVersion, downloaded by uv from github.com (about 25 MB)"
Say '       server\       the local server and its packages, downloaded by uv from pypi.org with the hashes'
Say '                     of the lock file (about 150 MB)'
Say "  2. $Startup\$BridgeFile"
Say "  3. $Cep\$PanelId\"
Say '  4. the client entries you pick below'
Say 'It does not ask for administrator rights, does not change an After Effects preference and writes no Scenario key.'
if (-not $PanelSigned) {
  Say 'The panel of this build is not signed: After Effects shows it only when CEP debug mode is on.'
}
Say ''
if (-not $Yes) {
  if (-not (Ask 'Continue?')) { Die 'Nothing was written.' }
}

if (-not $ClientsGiven -and -not $Yes) {
  Say ''
  Say "Which AI clients should get the entry of this plugin's local server?"
  if (Ask '  Claude Code?') { [void]$Picked.Add('claude_code') }
  if (Ask '  Codex?') { [void]$Picked.Add('codex') }
  if (Ask '  Cursor?') { [void]$Picked.Add('cursor') }
  if (Ask '  Claude Desktop?') { [void]$Picked.Add('claude_desktop') }
  if ($Picked.Count -gt 0) {
    if (Ask '  Also add hosted Scenario MCP (it generates, with your own Scenario sign-in in the client)?') { $WantHosted = $true }
  }
}

try {

  # ---- 1. folders, uv

  $script:Step = 'folders'
  Own-Dir $ScenarioDir
  Own-Dir $Data
  foreach ($d in @('inbox', 'running', 'outbox', 'done', 'failed', 'work', 'imports', 'panel', 'clients', 'app')) { Own-Dir (Join-Path $Data $d) }
  Own-Dir (Join-Path $App 'bin')
  Own-Dir (Join-Path $App 'lib')

  $script:Step = 'uv'
  Say ''
  Say "Downloading uv $UvVersion from files.pythonhosted.org ..."
  $whl = Join-Path $App 'bin\uv.whl'
  $uvExe = Join-Path $App 'bin\uv.exe'
  if (Test-Path -LiteralPath $whl) { Remove-Item -LiteralPath $whl -Force }
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  try {
    Invoke-WebRequest -Uri $UvUrl -OutFile $whl -MaximumRedirection 0 -UseBasicParsing -TimeoutSec 600
  } catch {
    if (Test-Path -LiteralPath $whl) { Remove-Item -LiteralPath $whl -Force }
    throw
  }
  # a redirect is not followed: its body, if any was saved, fails the checksum below
  $got = (Get-FileHash -LiteralPath $whl -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($got -ne $UvSha) {
    Remove-Item -LiteralPath $whl -Force
    Die 'The uv download does not have the expected checksum. Nothing from it was kept.'
  }
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($whl)
  try {
    $entry = $zip.GetEntry($UvEntry)
    if ($null -eq $entry) { throw "The uv download does not hold $UvEntry." }
    Assert-NoLink $uvExe
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $uvExe, $true)
  } finally {
    $zip.Dispose()
  }
  Remove-Item -LiteralPath $whl -Force

  # ---- 2. server

  $script:Step = 'server'
  Say "Installing the local server (Python $PythonVersion from github.com, packages from pypi.org) ..."
  Assert-NoLink $Helper
  Copy-Item -LiteralPath (Join-Path $Payload 'lib\scenario_install.py') -Destination $Helper -Force
  $server = Join-Path $App 'server'
  if (Test-ReparsePoint $server) { Die "$server is a link. This installer does not write through a link." }
  Assert-NoLink (Join-Path $App 'python')
  Assert-NoLink (Join-Path $App 'uv-cache')
  Remove-OwnedTree $server $Data
  [void][System.IO.Directory]::CreateDirectory($server)
  Copy-Item -LiteralPath (Join-Path $Payload 'server\pyproject.toml') -Destination $server
  Copy-Item -LiteralPath (Join-Path $Payload 'server\uv.lock') -Destination $server
  Own-Dir $TmpDir
  # uv runs from a cleaned environment: these variables and no other; its cache and its Python stay under app\.
  # UV_SYSTEM_CERTS: uv trusts the certificates this computer trusts (needed behind a company's inspecting proxy).
  # --no-build: uv refuses a package that has no wheel for this computer instead of building it with build tools the
  # lock file does not pin.
  $uvEnv = @{
    UV_CACHE_DIR          = (Join-Path $App 'uv-cache')
    UV_PYTHON_INSTALL_DIR = (Join-Path $App 'python')
    UV_PYTHON_PREFERENCE  = 'only-managed'
    UV_SYSTEM_CERTS       = '1'
    UV_NO_PROGRESS        = '1'
  }
  $code = Start-Clean $uvExe @('--no-config', 'sync', '--locked', '--no-dev', '--no-install-project', '--no-build', '--python', $PythonVersion) $server $uvEnv
  if ($code -ne 0) { throw "uv stopped with exit code $code." }
  if (-not (Test-Path -LiteralPath $Py -PathType Leaf)) { Die "The server's Python was not installed." }
  $site = Join-Path $App 'server\.venv\Lib\site-packages'
  if (-not (Test-Path -LiteralPath $site -PathType Container)) { Die "The server's package folder was not found." }
  Remove-OwnedTree (Join-Path $site 'scenario_after_effects') $Data
  Copy-Item -LiteralPath (Join-Path $Payload 'server\src\scenario_after_effects') -Destination $site -Recurse
  $code = Start-Clean $Py @('-I', '-c', 'import scenario_after_effects, mcp, numpy, cv2, PIL, jsonschema, imageio_ffmpeg') ($SystemDrive + '\') $null
  if ($code -ne 0) { Die 'The local server does not start. Copy the lines above when you report this.' }
  Remove-OwnedTree (Join-Path $App 'uv-cache') $Data
  Remove-OwnedTree $TmpDir $Data

  $script:Step = 'install id'
  $bytes = New-Object byte[] 16
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $id = -join ($bytes | ForEach-Object { $_.ToString('x2') })
  $idFile = Join-Path $App 'install_id'
  Assert-NoLink $idFile
  [System.IO.File]::WriteAllText($idFile, $id, [System.Text.Encoding]::ASCII)
  if ((Get-Item -LiteralPath $idFile).Length -ne 32) { Die "The install's id could not be written." }
  if (Test-Path -LiteralPath (Join-Path $Here 'uninstall.ps1') -PathType Leaf) {
    Assert-NoLink (Join-Path $App 'uninstall.ps1')
    Copy-Item -LiteralPath (Join-Path $Here 'uninstall.ps1') -Destination (Join-Path $App 'uninstall.ps1') -Force
  }
  Assert-NoLink (Join-Path $App 'VERSION')
  [System.IO.File]::WriteAllText((Join-Path $App 'VERSION'), $Version + "`n", [System.Text.Encoding]::ASCII)

  # ---- 3. bridge

  $script:Step = 'bridge'
  $scripts = Join-Path $AeUser 'Scripts'
  if ((Test-ReparsePoint $scripts) -or (Test-ReparsePoint $Startup)) { Die "$Startup is reached through a link. This installer does not write through a link." }
  if (-not (Test-Path -LiteralPath $scripts -PathType Container)) { [void][System.IO.Directory]::CreateDirectory($scripts) }
  if (-not (Test-Path -LiteralPath $Startup -PathType Container)) { [void][System.IO.Directory]::CreateDirectory($Startup) }
  $bridge = Join-Path $Startup $BridgeFile
  if (Test-ReparsePoint $bridge) { Die "$bridge is a link (a development install). Remove it, then run this installer again." }
  Copy-Item -LiteralPath (Join-Path $Payload "host\$BridgeFile") -Destination $bridge -Force

  # ---- 4. panel

  $script:Step = 'panel'
  $r = Invoke-Helper @('tree-hash', (Join-Path $Payload 'panel'))
  if ($r.Code -ne 0 -or $null -eq $r.Json) { Die 'The panel in this download could not be checked.' }
  if ([string](Get-Field $r.Json 'sha256') -ne $PanelSha256) { Die 'The panel in this download is not the one this installer was made for. Download it again.' }
  Own-Dir (Join-Path $AppData 'Adobe')
  Own-Dir (Join-Path $AppData 'Adobe\CEP')
  Own-Dir $Cep
  $panelDir = Join-Path $Cep $PanelId
  if (Test-ReparsePoint $panelDir) { Die "$panelDir is a link (a development install). Remove it, then run this installer again." }
  Remove-OwnedTree $panelDir $Cep
  Copy-Item -LiteralPath (Join-Path $Payload 'panel') -Destination $panelDir -Recurse

  # ---- 5. agent clients

  $script:Step = 'clients'
  $Restart = New-Object System.Collections.ArrayList
  $SignIn = New-Object System.Collections.ArrayList
  $script:FileChanged = $false
  Assert-NoLink $Record
  if (-not (Test-Path -LiteralPath $Record -PathType Leaf)) { [System.IO.File]::WriteAllText($Record, '', [System.Text.Encoding]::ASCII) }

  function Add-WithCli([string]$Client, [string]$Label, [string]$Name) {
    $bin = Find-Cli $Name
    if ($null -eq $bin) {
      # the command the person can run later, in a Command Prompt, with the Python path in double quotes
      Say "  ${Label}: its command ($Name) was not found. Nothing was changed. To add it later, run in a Command Prompt:"
      if ($Client -eq 'claude_code') {
        Say "    $Name mcp add --scope user --transport stdio $LocalName -- `"$Py`" -I -m scenario_after_effects"
        if ($WantHosted) { Say "    $Name mcp add --scope user --transport http $HostedName $HostedUrl" }
      } else {
        Say "    $Name mcp add $LocalName -- `"$Py`" -I -m scenario_after_effects"
        if ($WantHosted) { Say "    $Name mcp add $HostedName --url $HostedUrl" }
      }
      return
    }
    if ((Invoke-Native $bin @('mcp', 'get', $LocalName)).Code -eq 0) {
      if ($Client -eq 'claude_code') { [void](Invoke-Native $bin @('mcp', 'remove', '--scope', 'user', $LocalName)) } else { [void](Invoke-Native $bin @('mcp', 'remove', $LocalName)) }
    }
    if ($Client -eq 'claude_code') {
      $a = @('mcp', 'add', '--scope', 'user', '--transport', 'stdio', $LocalName, '--', $Py, '-I', '-m', 'scenario_after_effects')
    } else {
      $a = @('mcp', 'add', $LocalName, '--', $Py, '-I', '-m', 'scenario_after_effects')
    }
    $res = Invoke-Native $bin $a
    if ($res.Code -ne 0) { throw "$Name mcp add stopped with exit code $($res.Code)." }
    Add-Record "$Client local"
    Say "  ${Label}: added $LocalName."
    [void]$Restart.Add($Label)
    if ($WantHosted) {
      if ((Invoke-Native $bin @('mcp', 'get', $HostedName)).Code -eq 0) {
        Say "  ${Label}: a server named $HostedName is already there. It was left as it is."
      } else {
        if ($Client -eq 'claude_code') {
          $a = @('mcp', 'add', '--scope', 'user', '--transport', 'http', $HostedName, $HostedUrl)
        } else {
          $a = @('mcp', 'add', $HostedName, '--url', $HostedUrl)
        }
        $res = Invoke-Native $bin $a
        if ($res.Code -ne 0) { throw "$Name mcp add stopped with exit code $($res.Code)." }
        Add-Record "$Client hosted"
        Say "  ${Label}: added $HostedName ($HostedUrl)."
        [void]$SignIn.Add($Label)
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

  function Add-WithFile([string]$Client, [string]$Label, [string]$File, [bool]$HostedInFile) {
    $r = Invoke-Helper @('client-add', '--file', $File, '--name', $LocalName, '--stamp', $Stamp, '--command', $Py, '--arg=-I', '--arg=-m', '--arg=scenario_after_effects')
    $res = [string](Get-Field $r.Json 'result')
    if (@('added', 'replaced', 'unchanged') -ccontains $res) {
      Add-Record "$Client local"
      $script:FileChanged = $true
      Say "  ${Label}: $res $LocalName in $File"
      Write-BackupNote $Label $r.Json
      [void]$Restart.Add($Label)
    } else {
      Say ("  ${Label}: nothing was changed. " + [string](Get-Field $r.Json 'reason'))
      return
    }
    if ($WantHosted -and $HostedInFile) {
      $r = Invoke-Helper @('client-add', '--keep-existing', '--file', $File, '--name', $HostedName, '--stamp', $Stamp, '--url', $HostedUrl)
      $res = [string](Get-Field $r.Json 'result')
      if (@('added', 'replaced', 'unchanged') -ccontains $res) {
        Add-Record "$Client hosted"
        Say "  ${Label}: $res $HostedName ($HostedUrl)."
        Write-BackupNote $Label $r.Json
        [void]$SignIn.Add($Label)
      } elseif ($res -eq 'kept') {
        Say "  ${Label}: a server named $HostedName is already there. It was left as it is."
      } else {
        Say ("  ${Label}: the hosted entry was not added. " + [string](Get-Field $r.Json 'reason'))
      }
    }
  }

  if ($Picked.Count -gt 0) {
    Say ''
    Say 'Agent clients:'
    if ($Picked -ccontains 'claude_code') { Add-WithCli 'claude_code' 'Claude Code' 'claude' }
    if ($Picked -ccontains 'codex') { Add-WithCli 'codex' 'Codex' 'codex' }
    if ($Picked -ccontains 'cursor') { Add-WithFile 'cursor' 'Cursor' $CursorFile $true }
    if ($Picked -ccontains 'claude_desktop') {
      # [to measure on Windows] where Claude Desktop keeps its file when installed from the Microsoft Store
      $script:FileChanged = $false
      Add-WithFile 'claude_desktop' 'Claude Desktop' $DesktopFile $false
      # the two notes only when its file holds the entry now (not when its folder is missing or the file was refused)
      if ($script:FileChanged) {
        Say '  Claude Desktop: Needs a tool that can save files (for example a filesystem server). Without one, generate in the panel.'
        if ($WantHosted) {
          Say "  Claude Desktop takes a hosted server as a custom connector, not from its file: in Claude Desktop, Customize > Connectors > Add custom connector, address $HostedUrl"
        }
      }
    }
    if ($SignIn.Count -gt 0) {
      Say ''
      Say 'Agents spend your Scenario CU through hosted Scenario MCP. This plugin''s panel does not show or approve it.'
    }
  }

  # ---- what to do next

  $script:Step = 'report'
  $on = $null
  try { $on = Get-Field (Invoke-Helper @('pref', '--base', $AeBase, '--version', $AeVersion)).Json 'on' } catch { $on = $null }
  Say ''
  Say "Installed: Scenario for After Effects $Version."
  Say ('To remove it: powershell -ExecutionPolicy Bypass -File "' + (Join-Path $App 'uninstall.ps1') + '"')
  Say ''
  if (($on -is [bool]) -and $on) {
    Say 'Start After Effects, then open Window > Extensions > Scenario.'
  } else {
    Say '1. Start After Effects. Edit > Preferences > Scripting & Expressions: turn on Allow Scripts to Write Files and Access Network.'
    Say '2. Quit and start After Effects again. Then open Window > Extensions > Scenario.'
  }
  if (-not $PanelSigned) {
    Say 'This build''s panel is not signed: it does not appear in Window > Extensions unless CEP debug mode is on, which lets every unsigned extension load in every Adobe application that uses that CEP version. Without the panel, agents can read the project but cannot change it: the switch that allows it is in the panel.'
  } else {
    Say 'The panel is signed with a self-signed certificate. After Effects 27.0 showed it with that signature, with CEP debug mode off, on macOS only, in the test of 2026-11-26; it was never tried on Windows: if Window > Extensions has no Scenario entry, see "If the panel does not appear" in docs/USER_GUIDE.md.'
  }
  foreach ($label in $Restart) {
    if ($SignIn -ccontains $label) {
      Say "Restart $label so it loads Scenario for After Effects. The hosted Scenario MCP entry asks you to sign in to Scenario the first time."
    } else {
      Say "Restart $label so it loads Scenario for After Effects."
    }
  }

} catch {
  [Console]::Error.WriteLine('')
  [Console]::Error.WriteLine(('The install stopped at step "{0}" (line {1}). Nothing was removed.' -f $script:Step, $_.InvocationInfo.ScriptLineNumber))
  [Console]::Error.WriteLine($_.Exception.Message)
  [Console]::Error.WriteLine('Run this installer again, or run the uninstaller to remove what was written.')
  exit 1
}
