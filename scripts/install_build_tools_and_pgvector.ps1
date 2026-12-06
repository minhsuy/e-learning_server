# install_build_tools_and_pgvector.ps1
# Automates Visual Studio C++ Build Tools installation via winget and compiles pgvector

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$statusFile = Join-Path $scriptDir "build_status.txt"
$logFile = Join-Path $scriptDir "build_log.txt"

# 1. Elevate check - must be run as Administrator
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Set-Content -Path $statusFile -Value "STATUS: FAILED: Script must be executed with Administrator privileges."
    Write-Error "This script requires Administrator privileges. Please right-click run_pgvector_setup.bat and select 'Run as administrator'."
    exit 1
}

Start-Transcript -Path $logFile -Force

try {
    Set-Content -Path $statusFile -Value "STATUS: RUNNING_ELEVATED"
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host " TMDEMY - PGVECTOR SETUP (ELEVATED ADMINISTRATOR)" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan

    # 2. Check if MSVC build tools are already installed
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
        Set-Content -Path $statusFile -Value "STATUS: INSTALLING_BUILD_TOOLS"
        Write-Host "Visual Studio C++ Build Tools not detected." -ForegroundColor Yellow
        Write-Host "Downloading and installing Microsoft.VisualStudio.2022.BuildTools via winget..." -ForegroundColor Yellow
        Write-Host "Workload: Microsoft.VisualStudio.Workload.VCTools (this may take several minutes)..." -ForegroundColor Yellow

        & winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --accept-package-agreements --accept-source-agreements --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"

        if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 3010) {
            throw "Winget installation failed with exit code $LASTEXITCODE"
        }
        Write-Host "Visual Studio Build Tools installed successfully!" -ForegroundColor Green
    } else {
        Write-Host "Visual Studio C++ Build Tools already installed: $vcvarsBat" -ForegroundColor Green
    }

    # 3. Execute the pgvector build and install script
    Set-Content -Path $statusFile -Value "STATUS: COMPILING_PGVECTOR"
    $buildScript = Join-Path $scriptDir "build_and_install_pgvector.ps1"
    if (-not (Test-Path $buildScript)) {
        throw "Build script not found: $buildScript"
    }

    & $buildScript
    if ($LASTEXITCODE -ne 0) {
        throw "pgvector compilation or installation script returned error code $LASTEXITCODE"
    }

    Set-Content -Path $statusFile -Value "STATUS: COMPLETED_SUCCESSFULLY"
    Write-Host "`nAll operations completed successfully! You can close this window." -ForegroundColor Green
    exit 0
} catch {
    $errMessage = $_.Exception.Message
    Set-Content -Path $statusFile -Value "STATUS: FAILED: $errMessage"
    Write-Error "Setup failed: $errMessage"
    exit 1
} finally {
    Stop-Transcript
}
