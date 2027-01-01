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

$gradle = 'gradle.bat'
if ($ToolchainDir) {
    if (-not (Test-Path $ToolchainDir)) { throw "ToolchainDir not found: $ToolchainDir. Pass -ToolchainDir pointing to a folder containing jdk/jdk-17.0.2, android-sdk and gradle-8.7." }
    $jdk = Join-Path $ToolchainDir 'jdk\jdk-17.0.2'
    $sdk = Join-Path $ToolchainDir 'android-sdk'
    $gradleBat = Join-Path $ToolchainDir 'gradle-8.7\bin\gradle.bat'
    if (Test-Path $jdk) { $env:JAVA_HOME = $jdk }
    if (Test-Path $sdk) { $env:ANDROID_HOME = $sdk; $env:ANDROID_SDK_ROOT = $sdk }
    if (Test-Path $gradleBat) { $gradle = $gradleBat }
    if (Test-Path (Join-Path $ToolchainDir '.gradle-home')) {
        $env:GRADLE_USER_HOME = Join-Path $ToolchainDir '.gradle-home'
    }
}

if (-not $env:JAVA_HOME -or -not (Test-Path "$env:JAVA_HOME\bin\java.exe")) { throw 'JAVA_HOME is not set. Install JDK 17 or pass -ToolchainDir.' }
if (-not $env:ANDROID_HOME -or -not (Test-Path "$env:ANDROID_HOME")) { throw 'ANDROID_HOME is not set. Install Android SDK 34 or pass -ToolchainDir.' }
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
