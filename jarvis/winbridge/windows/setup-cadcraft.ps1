# Install CADCraft 0.20.1 (official portable zip) under C:\URJ (or -Root) for urj-winbridge.
param(
  [string]$DesktopUser = $env:USERNAME,
  [string]$Root = "C:\URJ",
  [string]$DownloadUrl = "https://github.com/storytold/cadcraft/releases/download/v0.20.1/cadcraft-0.20.1-windows-x64-portable.zip"
)

$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
foreach ($d in "$Root", "$Root\downloads", "$Root\cadcraft", "$Root\work", "$Root\logs", "$Root\winbridge", "$Root\tools") {
  New-Item -ItemType Directory -Force $d | Out-Null
}
$name = "cadcraft-0.20.1-windows-x64-portable.zip"
$want = "76904b4accff32fbc995adc9bb0137ecd982aa403cf79a281e3f10b48ca14778"
$zip = "$Root\downloads\$name"
if (-not (Test-Path $zip) -or (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $want) {
  & curl.exe -fsSL --retry 3 -m 900 -o $zip $DownloadUrl
}
$got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
"sha256 want $want"; "sha256 got  $got"
if ($got -ne $want) { throw "checksum mismatch" }
$dest = "$Root\cadcraft\0.20.1"
if (-not (Test-Path $dest)) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, "$Root\cadcraft\unpack")
  $inner = Get-ChildItem "$Root\cadcraft\unpack" | Select-Object -First 1
  if ((Get-ChildItem "$Root\cadcraft\unpack").Count -eq 1 -and $inner.PSIsContainer) { Move-Item $inner.FullName $dest } else { Move-Item "$Root\cadcraft\unpack" $dest }
  Remove-Item -Recurse -Force "$Root\cadcraft\unpack" -ErrorAction SilentlyContinue
}
Get-ChildItem $dest | Select-Object Name, Length | Format-Table -AutoSize | Out-String -Width 200
$cli = Get-ChildItem $dest -Recurse -Filter cadcraft-cli.exe | Select-Object -First 1
"cli: $($cli.FullName)"
& $cli.FullName --version
& icacls "$Root\cadcraft" /grant "$($DesktopUser):(OI)(CI)RX" /T /Q | Out-Null
& icacls "$Root\work" /grant "$($DesktopUser):(OI)(CI)M" /T /Q | Out-Null
& icacls "$Root\logs" /grant "$($DesktopUser):(OI)(CI)M" /T /Q | Out-Null
"done"
