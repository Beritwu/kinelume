#Requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$Python = 'python',
    [string]$DownloadCacheDirectory = (Join-Path ([IO.Path]::GetTempPath()) 'video-master-package-archives')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'Building the Windows x64 media bundle requires a Windows x64 runner.'
}
$repo = Split-Path -Parent $PSScriptRoot
$output = [IO.Path]::GetFullPath($OutputDirectory)
if ((Test-Path -LiteralPath $output) -and
    ((-not (Test-Path -LiteralPath $output -PathType Container)) -or (Get-ChildItem -LiteralPath $output -Force))) {
    throw "The output directory must be new or empty: $output"
}
[void][IO.Directory]::CreateDirectory($output)
$cache = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($DownloadCacheDirectory)).FullName
$work = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ('video-master-media-' + [guid]::NewGuid().ToString('N')))).FullName
$stage = Join-Path $work 'media'
[void][IO.Directory]::CreateDirectory($stage)
$downloads = [ordered]@{}

function Get-PinnedArchive([string]$Name, [string]$Uri, [string]$Digest) {
    $archive = Join-Path $cache "$Name.zip"
    if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
        $part = Join-Path $cache "$Name-$([guid]::NewGuid().ToString('N')).part"
        try {
            Invoke-WebRequest -Uri $Uri -OutFile $part -MaximumRetryCount 3 -RetryIntervalSec 2 -TimeoutSec 600
            if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $Digest) {
                throw "Archive checksum mismatch: $Name"
            }
            [IO.File]::Move($part, $archive, $true)
        } finally {
            if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part }
        }
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $Digest) {
        throw "Cached archive checksum mismatch: $archive"
    }
    $downloads[$Name] = [ordered]@{
        url = $Uri
        sha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    return $archive
}

function Invoke-BuildCommand([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Exe exited with code $LASTEXITCODE" }
}

function Assert-File([string]$File) {
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw "Missing packaged file: $File" }
}
function Read-Pin([string]$Path, [string]$Pattern) {
    $m = [regex]::Match([IO.File]::ReadAllText((Join-Path $repo $Path)), $Pattern)
    if (-not $m.Success) { throw "Source pin was not found in $Path" }
    return $m.Groups[1].Value
}

try {
    $sha = Read-Pin 'packages/export-ffmpeg/src/contracts.ts' 'PINNED_KINOCUT_PATCHED_SOURCE_SHA\s*=\s*"([a-f0-9]{40})"'
    $kinoVersion = Read-Pin 'packages/export-ffmpeg/src/contracts.ts' 'PINNED_KINOCUT_VERSION\s*=\s*"([^"]+)"'
    if ($sha -ne '5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97') { throw 'Update the Kinocut source digest for the new pin.' }
    $kino = Get-PinnedArchive 'kinocut' "https://codeload.github.com/Beritwu/kinocut/zip/$sha" '70d3ac7ad5b53612ec00ba7aa005dddeffee491e9cc84c0d0f4fbb9dcd5907c7'
    $venv = Join-Path $work 'venv'
    Invoke-BuildCommand $Python @('-m', 'venv', $venv)
    $py = Join-Path $venv 'Scripts/python.exe'
    Invoke-BuildCommand $py @('-m', 'pip', '--disable-pip-version-check', 'install', '--constraint', (Join-Path $PSScriptRoot 'windows-media-constraints.txt'), 'pyinstaller==6.16.0', $kino)
    $entry = Join-Path $work 'kino_entry.py'
    [IO.File]::WriteAllText($entry, "from multiprocessing import freeze_support`nif __name__ == '__main__':`n    freeze_support()`n    from kinocut.__main__ import main`n    main()`n")
    Invoke-BuildCommand $py @('-m', 'PyInstaller', '--noconfirm', '--onedir', '--noupx',
        '--name', 'kino', '--collect-all', 'kinocut', '--collect-all', 'kinocut_sound',
        '--recursive-copy-metadata', 'kinocut', '--specpath', $work,
        '--workpath', (Join-Path $work 'build'), '--distpath', (Join-Path $work 'dist'), $entry)
    Copy-Item -LiteralPath (Join-Path $work 'dist/kino') -Destination (Join-Path $stage 'kinocut') -Recurse
    $notices = [IO.Directory]::CreateDirectory((Join-Path $stage 'notices')).FullName
    $installed = Join-Path $venv 'Lib/site-packages'
    Copy-Item -LiteralPath (Join-Path $installed "kinocut-$kinoVersion.dist-info/licenses/LICENSE") -Destination (Join-Path $notices 'Kinocut-LICENSE')
    Copy-Item -LiteralPath (Join-Path $installed 'pyinstaller-6.16.0.dist-info/licenses/COPYING.txt') -Destination (Join-Path $notices 'PyInstaller-COPYING.txt')
    $pythonLicense = & $py -c "import pathlib,sys;print(pathlib.Path(sys.base_prefix)/'LICENSE.txt')"
    if ($LASTEXITCODE) { throw 'Could not resolve the bundled Python license' }
    Copy-Item -LiteralPath $pythonLicense -Destination (Join-Path $notices 'Python-LICENSE.txt')
    Invoke-BuildCommand $py @('-m', 'pip', 'list', '--format=freeze') | Set-Content -LiteralPath (Join-Path $notices 'kinocut-build-packages.txt') -Encoding utf8

    $ffVersion = '8.1.2'
    $ffRelease = "https://github.com/GyanD/codexffmpeg/releases/download/$ffVersion/ffmpeg-$ffVersion-essentials_build.zip"
    $ffArchive = Get-PinnedArchive 'ffmpeg' $ffRelease 'db580001caa24ac104c8cb856cd113a87b0a443f7bdf47d8c12b1d740584a2ec'
    $unpacked = Join-Path $work 'ffmpeg'
    [IO.Compression.ZipFile]::ExtractToDirectory($ffArchive, $unpacked)
    $ffRoot = Join-Path $unpacked "ffmpeg-$ffVersion-essentials_build"
    $ffTarget = [IO.Directory]::CreateDirectory((Join-Path $stage 'ffmpeg')).FullName
    foreach ($name in 'ffmpeg.exe', 'ffprobe.exe') { Copy-Item -LiteralPath (Join-Path $ffRoot "bin/$name") -Destination $ffTarget }
    Copy-Item -LiteralPath (Join-Path $ffRoot 'LICENSE') -Destination (Join-Path $notices 'FFmpeg-LICENSE.txt')
    Copy-Item -LiteralPath (Join-Path $ffRoot 'README.txt') -Destination (Join-Path $notices 'FFmpeg-README.txt')

    # Versions are read from the installed packages and application policy. The
    # immutable Google Cloud Storage generations and checksums identify exact ZIPs.
    $canvas = Read-Pin 'packages/renderer-canvas/src/chrome-version-lock/policy.ts' 'LOCKED_CHROME_VERSION\s*=\s*"([\d.]+)"'
    if ($canvas -ne '154.0.8037.57') { throw 'Update the Chrome archive pins for this build.' }
    $bucket = 'https://storage.googleapis.com/chrome-for-testing-public'
    $canvasArchive = Get-PinnedArchive 'canvas' "$bucket/$canvas/win64/chrome-win64.zip?generation=1790047110172125" '676f51fb82608330db5510ffba53d9e2762d3d7a99464afce54f9e9e25ad6bf7'
    $canvasDir = "puppeteer/chrome/win64-$canvas"
    [IO.Compression.ZipFile]::ExtractToDirectory($canvasArchive, (Join-Path $stage $canvasDir))
    $layout = [ordered]@{
        kinocut = 'kinocut/kino.exe'
        ffmpeg = 'ffmpeg/ffmpeg.exe'
        ffprobe = 'ffmpeg/ffprobe.exe'
        puppeteerCache = 'puppeteer'
        canvasChrome = "$canvasDir/chrome-win64/chrome.exe"
    }
    $binaries = [ordered]@{}
    foreach ($name in 'kinocut','ffmpeg','ffprobe','canvasChrome') {
        $file = Join-Path $stage $layout[$name]
        Assert-File $file
        $signature = Get-AuthenticodeSignature -LiteralPath $file
        $binaries[$name] = [ordered]@{
            file = $layout[$name]
            sha256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
            authenticode = [string]$signature.Status
            signerThumbprint = $signature.SignerCertificate?.Thumbprint
        }
    }
    Assert-File (Join-Path $stage 'kinocut/_internal/base_library.zip')
    $inventory = [ordered]@{
        kinocut = @{version=$kinoVersion; commit=$sha; license='Apache-2.0'; source="https://github.com/Beritwu/kinocut/tree/$sha"}
        ffmpeg = @{version=$ffVersion; license='GPL-3.0'; source='https://github.com/FFmpeg/FFmpeg/tree/38b88335f99e76ed89ff3c93f877fdefce736c13'; build="https://github.com/GyanD/codexffmpeg/releases/tag/$ffVersion"; libraries='https://www.gyan.dev/ffmpeg/builds/#libraries'}
        chrome = @{canvas=$canvas; upstream='https://googlechromelabs.github.io/chrome-for-testing/'; terms='https://www.google.com/chrome/terms/'}
        archives=$downloads
        executables=$binaries
    }
    $inventory | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $notices 'media-provenance.json') -Encoding utf8
    # layout.json is written last and signifies a complete set of files.
    Get-ChildItem -LiteralPath $stage -Force | Copy-Item -Destination $output -Recurse
    $layout | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'layout.json') -Encoding utf8
} finally {
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\','/')
    $resolved = [IO.Path]::GetFullPath($work)
    if ([IO.Path]::GetDirectoryName($resolved) -eq $tempRoot -and [IO.Path]::GetFileName($resolved).StartsWith('video-master-media-')) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
