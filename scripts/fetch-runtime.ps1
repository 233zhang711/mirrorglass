$ErrorActionPreference = "Stop"

$ScrcpyVersion = "5.2"
$ZipUrl = "https://github.com/Genymobile/scrcpy/releases/download/v$ScrcpyVersion/scrcpy-win64-v$ScrcpyVersion.zip"
$ExpectedSha256 = "f5f70ed1f7fa09577f1b6d79743623bfd52f325c5e4d3c37eec6771d8234e0fa"

$RootDir = Split-Path -Parent $PSScriptRoot
$ResourcesDir = Join-Path $RootDir "src-tauri\resources"
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) "mirrorglass-scrcpy-$ScrcpyVersion"
$ZipPath = Join-Path $TempDir "scrcpy-win64.zip"
$ExtractDir = Join-Path $TempDir "extracted"

New-Item -ItemType Directory -Force -Path $ResourcesDir | Out-Null
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null

Write-Host "Downloading official scrcpy v$ScrcpyVersion runtime bundle..."
Invoke-WebRequest -Uri $ZipUrl -OutFile $ZipPath -UseBasicParsing

$ActualSha256 = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($ActualSha256 -ne $ExpectedSha256) {
    throw "SHA256 mismatch! Expected $ExpectedSha256, got $ActualSha256"
}
Write-Host "SHA256 verified: $ActualSha256"

if (Test-Path $ExtractDir) {
    Remove-Item -Recurse -Force $ExtractDir
}
Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force

$InnerDir = Get-ChildItem -Path $ExtractDir -Directory | Select-Object -First 1
if (-not $InnerDir) {
    throw "Failed to locate extracted scrcpy directory"
}

$FilesToCopy = @("adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "scrcpy-server")
foreach ($File in $FilesToCopy) {
    $Src = Join-Path $InnerDir.FullName $File
    if (-not (Test-Path $Src)) {
        throw "Expected runtime file missing in archive: $File"
    }
    Copy-Item -Path $Src -Destination (Join-Path $ResourcesDir $File) -Force
    Write-Host "Installed $File -> $ResourcesDir"
}

Remove-Item -Recurse -Force $TempDir
Write-Host "MirrorGlass runtime bundle ready."
