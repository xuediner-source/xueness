# User-scoped, self-contained Windows CLI installation (PowerShell 5.1+).
param(
    [string]$InstallDir = $env:XUENESS_INSTALL_DIR,
    [string]$ManifestUrl = $env:XUENESS_CLI_MANIFEST_URL,
    [switch]$NoPath
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:OS -ne 'Windows_NT') { throw 'This installer supports Windows x64.' }
$architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($architecture -ne 'AMD64') { throw "Windows $architecture is not published yet; use the source CLI." }
if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\XuenessCLI' }
if (-not $ManifestUrl) { $ManifestUrl = 'https://raw.githubusercontent.com/xuediner-source/xueness/main/cli/latest.json' }
$NoPath = $NoPath -or $env:XUENESS_INSTALL_NO_PATH -eq '1'
$InstallDir = [IO.Path]::GetFullPath($InstallDir)
$headers = @{ 'User-Agent' = 'Xueness-CLI-Installer' }
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Test-DownloadUri([string]$Value) {
    $uri = [Uri]$Value
    if ($uri.Scheme -ne 'https' -and -not ($uri.Scheme -eq 'http' -and $uri.IsLoopback)) { throw 'Downloads require HTTPS (HTTP is allowed only for loopback verification).' }
}
function Assert-OwnedPath([string]$Path) {
    $absolute = [IO.Path]::GetFullPath($Path)
    $prefix = $InstallDir.TrimEnd('\') + '\'
    if (-not $absolute.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw "Installation path escaped its root: $absolute" }
    $parent = $absolute
    while ($parent -and $parent.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase)) {
        if (Test-Path -LiteralPath $parent) {
            if ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Installation path is a link: $parent" }
        }
        if ($parent -eq $InstallDir) { break }
        $parent = [IO.Path]::GetDirectoryName($parent)
    }
}
function Write-AtomicUtf8([string]$Path, [string]$Content) {
    $temporary = $Path + '.new-' + [Guid]::NewGuid().ToString('N')
    $backup = $temporary + '.previous'
    [IO.File]::WriteAllText($temporary, $Content, (New-Object Text.UTF8Encoding($false)))
    try {
        if (Test-Path -LiteralPath $Path) { [IO.File]::Replace($temporary, $Path, $backup) }
        else { [IO.File]::Move($temporary, $Path) }
    } finally {
        foreach ($leftover in @($temporary, $backup)) { if (Test-Path -LiteralPath $leftover) { Remove-Item -LiteralPath $leftover -Force } }
    }
}

Test-DownloadUri $ManifestUrl
Write-Host 'Xueness CLI - Windows x64' -ForegroundColor Cyan
$release = Invoke-RestMethod -Uri $ManifestUrl -Headers $headers -TimeoutSec 60
if ($release.schemaVersion -ne 1 -or $release.version -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') { throw 'Unsupported CLI release manifest.' }
$asset = $release.platforms.'windows-x64'
if (-not $asset -or $asset.sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'This release has no valid Windows x64 archive.' }
Test-DownloadUri $asset.url
$bin = Join-Path $InstallDir 'bin'
$versions = Join-Path $InstallDir 'versions'
$versionDir = Join-Path $versions $release.version
$command = Join-Path $bin 'xueness.cmd'
foreach ($path in @($bin, $versions, $versionDir, $command)) { Assert-OwnedPath $path }
if ((Test-Path -LiteralPath $command) -and -not ([IO.File]::ReadAllText($command).Contains('Xueness CLI launcher'))) { throw "A different launcher already exists at $command" }
New-Item -ItemType Directory -Path $bin, $versions -Force | Out-Null
$receiptPath = Join-Path $versionDir 'install-receipt.json'
$installed = $false
if (Test-Path -LiteralPath $receiptPath) {
    $receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
    $installed = $receipt.sha256 -eq $asset.sha256 -and (Test-Path -LiteralPath (Join-Path $versionDir 'backend-ts\runtime\node.exe')) -and (Test-Path -LiteralPath (Join-Path $versionDir 'cli-launcher.cjs'))
}
if (-not $installed) {
    if (Test-Path -LiteralPath $versionDir) { throw "An incomplete or different copy exists at $versionDir. The active CLI has not been changed." }
    $staging = Join-Path $InstallDir ('.staging-' + [Guid]::NewGuid().ToString('N'))
    Assert-OwnedPath $staging
    New-Item -ItemType Directory -Path $staging | Out-Null
    try {
        $archive = Join-Path $staging 'cli.zip'
        Write-Host "Downloading Xueness CLI $($release.version)..."
        Invoke-WebRequest -Uri $asset.url -OutFile $archive -Headers $headers -UseBasicParsing -TimeoutSec 600
        $hash = [Security.Cryptography.SHA256]::Create()
        $archiveStream = [IO.File]::OpenRead($archive)
        try { $actualHash = [BitConverter]::ToString($hash.ComputeHash($archiveStream)).Replace('-', '') }
        finally { $archiveStream.Dispose(); $hash.Dispose() }
        if ($actualHash -ine $asset.sha256) { throw 'CLI archive SHA256 verification failed. The active CLI has not been changed.' }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $maxZipEntries = 10000
        $maxZipBytes = [int64](512 * 1024 * 1024)
        $payload = Join-Path $staging 'payload'
        New-Item -ItemType Directory -Path $payload | Out-Null
        $payloadRoot = [IO.Path]::GetFullPath($payload).TrimEnd('\') + '\'
        $zip = [IO.Compression.ZipFile]::OpenRead($archive)
        try {
            if ($zip.Entries.Count -gt $maxZipEntries) { throw 'CLI archive exceeds the maximum allowed file count.' }
            [int64]$declaredBytes = 0
            foreach ($entry in $zip.Entries) {
                if ($entry.FullName -match '(^[\\/]|(^|[\\/])\.\.($|[\\/])|:)' -or (($entry.ExternalAttributes -shr 16) -band 61440) -eq 40960) { throw 'CLI archive contains an unsafe path or link.' }
                if ($entry.Length -lt 0) { throw 'CLI archive contains an invalid entry size.' }
                $declaredBytes += $entry.Length
                if ($declaredBytes -gt $maxZipBytes) { throw 'CLI archive exceeds the maximum uncompressed size.' }
            }
            [int64]$extractedBytes = 0
            $copyBuffer = New-Object byte[] 65536
            foreach ($entry in $zip.Entries) {
                $relative = $entry.FullName -replace '/', '\'
                $destination = [IO.Path]::GetFullPath((Join-Path $payload $relative))
                if (-not $destination.StartsWith($payloadRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'CLI archive path escaped payload root.' }
                if ($relative.EndsWith('\')) {
                    New-Item -ItemType Directory -Path $destination -Force | Out-Null
                    continue
                }
                $parentDir = [IO.Path]::GetDirectoryName($destination)
                if ($parentDir -and -not (Test-Path -LiteralPath $parentDir)) { New-Item -ItemType Directory -Path $parentDir -Force | Out-Null }
                $inStream = $entry.Open()
                try {
                    $outStream = [IO.File]::Open($destination, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                    try {
                        while (($read = $inStream.Read($copyBuffer, 0, $copyBuffer.Length)) -gt 0) {
                            $extractedBytes += $read
                            if ($extractedBytes -gt $maxZipBytes) { throw 'CLI archive exceeded the maximum uncompressed size during extraction.' }
                            $outStream.Write($copyBuffer, 0, $read)
                        }
                    } finally { $outStream.Dispose() }
                } finally { $inStream.Dispose() }
            }
        } finally { $zip.Dispose() }
        $node = Join-Path $payload 'backend-ts\runtime\node.exe'
        $launcher = Join-Path $payload 'cli-launcher.cjs'
        foreach ($required in @($node, $launcher, (Join-Path $payload 'backend-ts\apps\server\src\cli\main.js'), (Join-Path $payload 'backend-ts\runtime\LICENSE.node'))) {
            if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "CLI archive is incomplete: $required" }
        }
        $metadata = Get-Content -LiteralPath (Join-Path $payload 'cli-release.json') -Raw | ConvertFrom-Json
        if ($metadata.version -ne $release.version -or $metadata.platform -ne 'windows-x64') { throw 'CLI archive does not match its release manifest.' }
        $probe = & $node $launcher --version
        if ($LASTEXITCODE -ne 0 -or -not "$probe".StartsWith("Xueness CLI $($release.version) ")) { throw 'The downloaded CLI did not start correctly.' }
        [IO.File]::WriteAllText((Join-Path $payload 'install-receipt.json'), (@{ version = $release.version; sha256 = $asset.sha256; installedAt = [DateTime]::UtcNow.ToString('o') } | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
        Move-Item -LiteralPath $payload -Destination $versionDir
    } finally {
        Assert-OwnedPath $staging
        if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
    }
}
$shim = "@echo off`r`n:: Xueness CLI launcher`r`nsetlocal DisableDelayedExpansion`r`n`"%~dp0..\versions\$($release.version)\backend-ts\runtime\node.exe`" `"%~dp0..\versions\$($release.version)\cli-launcher.cjs`" %*`r`nexit /b %errorlevel%`r`n"
Write-AtomicUtf8 $command $shim
if (-not $NoPath) {
    $envKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    if (-not $envKey) { $envKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment') }
    try {
        $rawUserPath = [string]$envKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $pathKind = [Microsoft.Win32.RegistryValueKind]::ExpandString
        try {
            $existingKind = $envKey.GetValueKind('Path')
            if ($existingKind -eq [Microsoft.Win32.RegistryValueKind]::String -or $existingKind -eq [Microsoft.Win32.RegistryValueKind]::ExpandString) {
                $pathKind = $existingKind
            }
        } catch {
            $pathKind = [Microsoft.Win32.RegistryValueKind]::ExpandString
        }
        if (-not (@($rawUserPath -split ';') | Where-Object { $_.TrimEnd('\') -ieq $bin.TrimEnd('\') })) {
            $updatedPath = if ($rawUserPath) { ($bin + ';' + $rawUserPath).TrimEnd(';') } else { $bin }
            $envKey.SetValue('Path', $updatedPath, $pathKind)
        }
    } finally {
        if ($envKey) { $envKey.Dispose() }
    }
    if (-not (@($env:Path -split ';') | Where-Object { $_.TrimEnd('\') -ieq $bin.TrimEnd('\') })) { $env:Path = $bin + ';' + $env:Path }
    if (-not ('XuenessInstaller.EnvironmentBroadcast' -as [type])) {
        Add-Type 'using System; using System.Runtime.InteropServices; namespace XuenessInstaller { public class EnvironmentBroadcast { [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr param, string value, uint flags, uint timeout, out UIntPtr result); } }'
    }
    $broadcastResult = [UIntPtr]::Zero
    [void][XuenessInstaller.EnvironmentBroadcast]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 3000, [ref]$broadcastResult)
}
Write-Host "Installed Xueness CLI $($release.version)" -ForegroundColor Green
Write-Host "Command: $command"
Write-Host 'Run: xueness onboarding   (configure your model), then xueness'
Write-Host 'Update: run the same installation command again. Your ~/.xueness/state is preserved.'
