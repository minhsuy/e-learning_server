# build_and_install_pgvector.ps1
# Automates the build and installation of pgvector from the official GitHub repository for PostgreSQL 16 on Windows

param(
    [string]$PostgresPath = "C:\Program Files\PostgreSQL\16",
    [string]$PgvectorTag = "v0.8.0"
)

$ErrorActionPreference = "Stop"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " TMDEMY - PGVECTOR AUTOMATED BUILD AND INSTALLATION SCRIPT" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Check Administrator Privileges
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Error "This script must be executed with Administrator privileges. Please re-run from an elevated PowerShell window."
    exit 1
}

# 2. Locate Visual Studio vcvars64.bat
$vswherePath = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vcvarsBat = $null

if (Test-Path $vswherePath) {
    $vsInstallPath = & $vswherePath -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($vsInstallPath -and (Test-Path "$vsInstallPath\VC\Auxiliary\Build\vcvars64.bat")) {
        $vcvarsBat = "$vsInstallPath\VC\Auxiliary\Build\vcvars64.bat"
    }
}

if (-not $vcvarsBat) {
    $possiblePaths = @(
        "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat",
        "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat",
        "C:\Program Files\Microsoft Visual Studio\2022\Enterprise\VC\Auxiliary\Build\vcvars64.bat",
        "C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Auxiliary\Build\vcvars64.bat",
        "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat",
        "C:\Program Files (x86)\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
    )
    foreach ($p in $possiblePaths) {
        if (Test-Path $p) {
            $vcvarsBat = $p
            break
        }
    }
}

if (-not $vcvarsBat) {
    Write-Error "Visual Studio C++ Build Tools (vcvars64.bat) not found. Please install the C++ build workload first."
    exit 1
}

Write-Host " Found MSVC Environment: $vcvarsBat" -ForegroundColor Green

# 3. Verify PostgreSQL 16 headers and libs
if (-not (Test-Path "$PostgresPath\include\server\postgres.h") -or -not (Test-Path "$PostgresPath\lib\postgres.lib")) {
    Write-Error "PostgreSQL development files (postgres.h / postgres.lib) not found at $PostgresPath"
    exit 1
}
Write-Host " Verified PostgreSQL 16 SDK: $PostgresPath" -ForegroundColor Green

# 4. Clone or update official pgvector repo
$workDir = Join-Path $env:TEMP "pgvector_build"
if (Test-Path $workDir) {
    Remove-Item -Recurse -Force $workDir
}
New-Item -ItemType Directory -Path $workDir | Out-Null

Write-Host " Cloning official pgvector ($PgvectorTag) to $workDir..." -ForegroundColor Yellow
git clone --branch $PgvectorTag --depth 1 https://github.com/pgvector/pgvector.git "$workDir\pgvector"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Git clone of pgvector failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

# 5. Build and Install via CMD batch wrapper
$buildBatch = "$workDir\do_build.bat"
$batchLines = @(
    "@echo off",
    "call `"$vcvarsBat`"",
    "cd /d `"$workDir\pgvector`"",
    "set `"PGROOT=$PostgresPath`"",
    "echo Compiling pgvector...",
    "nmake /NOLOGO /F Makefile.win",
    "if %ERRORLEVEL% NEQ 0 exit /b %ERRORLEVEL%",
    "echo Installing pgvector into PostgreSQL...",
    "nmake /NOLOGO /F Makefile.win install",
    "if %ERRORLEVEL% NEQ 0 exit /b %ERRORLEVEL%",
    "echo Build and install completed successfully!"
)
$batchLines | Set-Content -Path $buildBatch -Encoding ASCII

Write-Host " Executing build and installation via NMake..." -ForegroundColor Yellow
& cmd.exe /c "`"$buildBatch`""
if ($LASTEXITCODE -ne 0) {
    Write-Error "pgvector compilation or installation failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

# 6. Verify installed files
$dllInstalled = Test-Path "$PostgresPath\lib\vector.dll"
$controlInstalled = Test-Path "$PostgresPath\share\extension\vector.control"

if ($dllInstalled -and $controlInstalled) {
    Write-Host "`n Successfully verified pgvector installation files in $PostgresPath!" -ForegroundColor Green
    Write-Host " - $PostgresPath\lib\vector.dll" -ForegroundColor Green
    Write-Host " - $PostgresPath\share\extension\vector.control" -ForegroundColor Green
} else {
    Write-Error "Installed files verification failed!"
    exit 1
}

# 7. Restart PostgreSQL Service
Write-Host "`n Restarting PostgreSQL Service (postgresql-x64-16)..." -ForegroundColor Yellow
Restart-Service -Name "postgresql-x64-16" -Force
Write-Host " PostgreSQL service restarted successfully!" -ForegroundColor Green

Write-Host "`n==========================================================" -ForegroundColor Cyan
Write-Host " PGVECTOR INSTALLATION COMPLETED SUCCESSFULLY!" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
