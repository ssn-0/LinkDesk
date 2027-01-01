# Build LinkDesk Android Release APK (pure ASCII script).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\build-android.ps1 [-ToolchainDir D:\studies\toolchains\LinkDesk]
param(
    [string]$ToolchainDir = $env:LINKDESK_TOOLCHAIN_DIR
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $ToolchainDir) {
    $candidates = @('D:\studies\toolchains\LinkDesk', (Join-Path $root '.build-tools'))
    foreach ($c in $candidates) { if (Test-Path $c) { $ToolchainDir = $c; break } }
}

if ($ToolchainDir) {
    $jdk = Join-Path $ToolchainDir 'jdk\jdk-17.0.2'
    $sdk = Join-Path $ToolchainDir 'android-sdk'
    $gradle = Join-Path $ToolchainDir 'gradle-8.7\bin\gradle.bat'
    if (Test-Path $jdk) { $env:JAVA_HOME = $jdk }
    if (Test-Path $sdk) { $env:ANDROID_HOME = $sdk; $env:ANDROID_SDK_ROOT = $sdk }
} else {
    $gradle = 'gradle.bat'
}

if (-not $env:JAVA_HOME) { throw 'JAVA_HOME is not set. Pass -ToolchainDir or install JDK 17.' }
if (-not $env:ANDROID_HOME) { throw 'ANDROID_HOME is not set. Pass -ToolchainDir or install Android SDK 34.' }
if (Test-Path (Join-Path $ToolchainDir '.gradle-home')) {
    $env:GRADLE_USER_HOME = Join-Path $ToolchainDir '.gradle-home'
}
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"

# Write local.properties for Android Gradle Plugin
Set-Content -Path "$root\android\local.properties" -Value ("sdk.dir=" + $env:ANDROID_HOME.Replace('\', '/')) -Encoding ASCII

Push-Location "$root\android"
try {
    & $gradle --no-daemon assembleRelease
    if ($LASTEXITCODE -ne 0) { throw 'Gradle assembleRelease failed' }
} finally {
    Pop-Location
}

$distDir = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $distDir | Out-Null
$apkSrc = "$root\android\app\build\outputs\apk\release\app-release.apk"
$apkDest = Join-Path $distDir 'LinkDesk-Android.apk'
Copy-Item $apkSrc $apkDest -Force
$sizeKB = [Math]::Round((Get-Item $apkDest).Length / 1KB, 1)
Write-Host "APK built -> $apkDest ($sizeKB KB)"
