$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$stage = Join-Path $root '.local/build/offline-runtime'
$hash = '35ca7990d09b4bb2464d99ce3bcb38927e4c0ec89cab0d095897020577fd7159'
$target = Join-Path $stage "components/0.7.5-win32-x64-$hash"
$zip = Join-Path $root '.local/cache/finder-runtime-0.7.5.zip'
if (!(Test-Path -LiteralPath $zip)) {
    New-Item -ItemType Directory -Force (Split-Path $zip) | Out-Null
    $url = 'https://github.com/907609732/lingtu-interface-finder-releases/releases/download/v0.7.5/quick-interface-finder-0.7.5-extension.zip'
    curl.exe --fail --location --retry 2 --output "$zip.download" $url
    if ($LASTEXITCODE) { throw 'Finder runtime download failed' }
    Move-Item -LiteralPath "$zip.download" -Destination $zip -Force
}
if ((Get-FileHash -LiteralPath $zip).Hash -ne $hash) { throw 'Invalid Finder runtime checksum' }
New-Item -ItemType Directory -Force $target | Out-Null
$prefix = 'quick-interface-finder-0.7.5/resources'
tar.exe -xf $zip -C $target --strip-components 2 "$prefix/worker" "$prefix/media-tools"
if ($LASTEXITCODE) { throw 'Finder runtime extraction failed' }
foreach ($file in 'worker/python.exe','worker/main.py','media-tools/ffmpeg.exe','media-tools/ffprobe.exe') {
    if (!(Test-Path -LiteralPath (Join-Path $target $file) -PathType Leaf)) { throw "Missing $file" }
}
Set-Content -LiteralPath (Join-Path $target '.complete') -Value $hash
$onnx = Join-Path $stage 'onnxruntime/1.30.0-win32-x64-napi6'
New-Item -ItemType Directory -Force $onnx | Out-Null
$pkg = Join-Path $root 'node_modules/onnxruntime-node'
if ((Get-Content (Join-Path $pkg 'package.json') -Raw | ConvertFrom-Json).version -ne '1.30.0') { throw 'Unexpected ONNX version' }
foreach ($file in 'DirectML.dll','dxcompiler.dll','dxil.dll','onnxruntime_binding.node','onnxruntime.dll') {
    Copy-Item -LiteralPath (Join-Path $pkg "bin/napi-v6/win32/x64/$file") -Destination $onnx -Force
}
Set-Content -LiteralPath (Join-Path $onnx '.complete') -Value 'bundled'
