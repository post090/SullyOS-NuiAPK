[CmdletBinding()]
param([switch]$AssetsReady, [switch]$UseLockedCrates)
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (!$IsWindows -or $PSVersionTable.PSVersion.Major -lt 7) { throw 'Use PowerShell 7 on Windows x64' }
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
Push-Location -LiteralPath $root
try {
    $now=[DateTime]::UtcNow
    $serial=($now.Day-1)*1440+$now.Hour*60+$now.Minute
    $version="$($now.Year).$($now.Month).$serial"
    $revision=git rev-parse HEAD
    $env:VITE_UMAMI_WEBSITE_ID=''
    $env:VITE_UMAMI_SCRIPT_URL=''
    if ($revision -notmatch '^[a-f0-9]{40}$') {throw 'Git checkout required'}
    if (!$AssetsReady) {
        $env:VITE_NATIVE_TARGET='windows'
        $env:VITE_HIDE_BUILD_BADGE='1'
        $env:RELEASE_CHANNEL='stable'
        $env:GITHUB_SHA=$revision
        pnpm install --frozen-lockfile
        pnpm exec tsc --noEmit --incremental false --pretty false
        pnpm exec vitest run native/windows/phone utils/windowsDelivery.test.ts worker/amsg/src/bundleFreshness.test.ts --minWorkers=1 --maxWorkers=1
        pnpm run build
    }
    $entry=Get-Content -Raw -LiteralPath dist/index.html
    if(!$entry.Contains($revision.Substring(0,7)) -or !$entry.Contains('data-channel="stable"')){throw 'Wrong web revision'}
    foreach ($path in 'dist/shell.html','dist/desktop-pet.html','dist/amsg-worker.bundle.js'){if(!(Test-Path -LiteralPath $path)){throw "Missing $path"}}
    if((Get-FileHash dist/amsg-worker.bundle.js).Hash -ne (Get-FileHash worker/amsg/worker.bundle.js).Hash){throw 'Unexpected Worker bundle'}
    node native/windows/stage.mjs
    Set-Location -LiteralPath $PSScriptRoot
    $env:SULLY_DESKTOP_ID=(Get-Content -Raw -LiteralPath src-tauri/tauri.conf.json | ConvertFrom-Json).identifier
    $flags=@()
    if($UseLockedCrates){ $flags+=@('--locked') }
    cargo test --manifest-path status-helper/Cargo.toml --release @flags
    cargo build --manifest-path status-helper/Cargo.toml --release @flags
    Copy-Item -LiteralPath status-helper/target/release/sully-status.exe -Destination src-tauri/sully-status.exe
    cargo test --manifest-path src-tauri/Cargo.toml --release @flags
    $config=Join-Path $PSScriptRoot 'web-version.json'
    @{version=$version}|ConvertTo-Json -Compress|Set-Content -LiteralPath $config -Encoding utf8NoBOM
    pnpm dlx @tauri-apps/cli@2.13.1 build --bundles nsis --config $config
    $bundles=@(Get-ChildItem -Path src-tauri/target/release/bundle/nsis -Filter "*_$($version)_x64-setup.exe" -File)
    if($bundles.Count -ne 1){throw 'Expected a single x64 NSIS installer for the current version'}
    $identity=$bundles[0].VersionInfo
    if($identity.ProductName -cne 'SullyOS' -or $identity.FileDescription -cne 'SullyOS' -or $identity.ProductVersion -ne $version){
        throw 'Installer identity check failed'
    }
    $out=Join-Path $root "windows-output/$version"
    New-Item -ItemType Directory -Force -Path $out|Out-Null
    $name="SullyOS-$version-windows-x64.exe"
    Copy-Item -LiteralPath $bundles[0].FullName -Destination (Join-Path $out $name)
    $hash=(Get-FileHash -LiteralPath (Join-Path $out $name)).Hash.ToLowerInvariant()
    "$hash  $name"|Set-Content -LiteralPath "$out/SHA256SUMS" -NoNewline -Encoding ascii
    $revision|Set-Content -LiteralPath "$out/client-revision" -Encoding ascii
    Copy-Item -LiteralPath src-tauri/Cargo.lock -Destination "$out/desktop.lock"
    Copy-Item -LiteralPath status-helper/Cargo.lock -Destination "$out/helper.lock"
    if($env:GITHUB_OUTPUT){ "windows_output=$out"|Add-Content -LiteralPath $env:GITHUB_OUTPUT -Encoding utf8 }
    Write-Host "$name $hash"
} finally {
    Pop-Location
}
