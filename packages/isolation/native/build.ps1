# FP30-untrusted-ingest-isolation — compile the sandbox helper and the probe
# program with the in-box .NET Framework C# compiler (C# 5). No external toolchain.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1 [-OutDir <dir>]
param(
  [string]$Csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
  [string]$OutDir = ""
)
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Csc)) { throw "csc.exe not found at $Csc" }
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($OutDir -eq "") { $OutDir = $dir }

& $Csc /nologo /target:exe /out:(Join-Path $OutDir "SandboxHelper.exe") (Join-Path $dir "SandboxHelper.cs")
if ($LASTEXITCODE -ne 0) { throw "SandboxHelper.cs failed to compile" }
& $Csc /nologo /target:exe /out:(Join-Path $OutDir "ProbeProgram.exe") (Join-Path $dir "ProbeProgram.cs")
if ($LASTEXITCODE -ne 0) { throw "ProbeProgram.cs failed to compile" }
Write-Output "built SandboxHelper.exe and ProbeProgram.exe in $OutDir"
