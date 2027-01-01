# Build LinkDesk Windows lightweight desktop portable zip (pure ASCII script).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1 [-ToolchainDir D:\studies\toolchains\LinkDesk]
param(
    [string]$ToolchainDir = $env:LINKDESK_TOOLCHAIN_DIR
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $ToolchainDir) {
    $candidates = @('D:\studies\toolchains\LinkDesk', (Join-Path $root '.build-tools'))
    foreach ($c in $candidates) { if (Test-Path $c) { $ToolchainDir = $c; break } }
}

$wvDir = if ($ToolchainDir) { Join-Path $ToolchainDir 'webview2' } else { '' }
$work = Join-Path $env:TEMP ('linkdesk-desktop-build-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $work | Out-Null

try {
    Write-Host '[1/5] Compiling LinkDesk.exe with system csc.exe ...'
    $csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    if (-not (Test-Path $csc)) { $csc = "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe" }
    if ($wvDir -and (Test-Path $wvDir)) {
        Copy-Item "$wvDir\Microsoft.Web.WebView2.WinForms.dll" $work -Force
        Copy-Item "$wvDir\Microsoft.Web.WebView2.Core.dll" $work -Force
    }
    $csArgs = @('/nologo', '/target:winexe', '/optimize+', "/out:$work\LinkDesk.exe", "/win32icon:$root\desktop\app.ico",
        '/r:System.dll', '/r:System.Core.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.Web.Extensions.dll')
    if (Test-Path "$work\Microsoft.Web.WebView2.WinForms.dll") {
        $csArgs += @("/r:$work\Microsoft.Web.WebView2.WinForms.dll", "/r:$work\Microsoft.Web.WebView2.Core.dll")
    }
    $csArgs += "$root\desktop\Program.cs"
    & $csc $csArgs
    if ($LASTEXITCODE -ne 0) { throw 'csc compilation failed' }

    Write-Host '[2/5] Assembling portable folder ...'
    $stage = Join-Path $work 'stage'
    New-Item -ItemType Directory -Force -Path "$stage\runtime", "$stage\app" | Out-Null
    Copy-Item "$work\LinkDesk.exe" $stage -Force
    if ($wvDir -and (Test-Path $wvDir)) {
        Copy-Item "$wvDir\WebView2Loader.dll" $stage -Force
        Copy-Item "$wvDir\Microsoft.Web.WebView2.WinForms.dll" $stage -Force
        Copy-Item "$wvDir\Microsoft.Web.WebView2.Core.dll" $stage -Force
    }
    Copy-Item "$root\desktop\app.ico" $stage -Force
    Copy-Item "$root\desktop\README.txt" $stage -Force

    $nodeExe = (Get-Command node.exe).Source
    Copy-Item $nodeExe "$stage\runtime\node.exe" -Force
    Copy-Item "$root\server" "$stage\app\server" -Recurse -Force
    Copy-Item "$root\public" "$stage\app\public" -Recurse -Force
    $pkg = Get-Content "$root\package.json" -Raw | ConvertFrom-Json
    $prodPkg = @{ name = 'linkdesk-server-runtime'; version = $pkg.version; private = $true; main = 'server/index.js'; dependencies = $pkg.dependencies }
    [System.IO.File]::WriteAllText("$stage\app\package.json", ($prodPkg | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))

    Write-Host '[3/5] Installing production dependencies only ...'
    Push-Location "$stage\app"
    npm install --omit=dev --no-audit --no-fund --registry=https://registry.npmmirror.com
    Pop-Location

    Write-Host '[4/5] Zipping portable package ...'
    $distDir = Join-Path $root 'dist'
    New-Item -ItemType Directory -Force -Path $distDir | Out-Null
    $zipPath = Join-Path $distDir 'LinkDesk-Windows-Portable.zip'
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    Compress-Archive -Path "$stage\*" -DestinationPath $zipPath -CompressionLevel Optimal

    Write-Host "[5/5] Done -> $zipPath ($([Math]::Round((Get-Item $zipPath).Length/1MB,2)) MB)"
} finally {
    if (Test-Path $work) { Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue }
}
