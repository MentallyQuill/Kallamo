$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$upstream = '5bf4f66fa11f0a80458a407d224604f9e70e4d8c'
$core = 'b1649aede94ae16ed91b62e38d9aa733b1afde5f'
$version = (Get-Content -Raw -LiteralPath "$root/package.json" | ConvertFrom-Json).version
$installer = Get-Item -LiteralPath "$root/release/Kallamo-Companion-Setup-$version.exe"
$patch = "$root/release/Kallamo-Companion-Bridge-$version.patch"
git -C $root merge-base --is-ancestor $core HEAD
if ($LASTEXITCODE) { throw 'The integration commit is missing from the preview history.' }
git -C $root diff --binary --full-index "--output=$patch" $upstream $core
if ($LASTEXITCODE) { throw 'Could not export the integration patch.' }
$source = "$root/release/Kallamo-Companion-Source-$version.zip"
git -C $root archive --format=zip "--prefix=Kallamo-Companion-$version/" "--output=$source" HEAD
if ($LASTEXITCODE) { throw 'Could not archive the exact beta source.' }
$lines = foreach ($item in $installer, (Get-Item -LiteralPath $patch), (Get-Item -LiteralPath $source)) {
  $hash = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  "$hash  $($item.Name)"
}
Set-Content -LiteralPath "$root/release/SHA256SUMS.txt" -Value $lines -Encoding ascii
$lines
