# Go 1.26.11 under C:\URJ\tools to build the urj-winbridge gateway on the workstation itself.
$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"
$dir = "C:\URJ\tools"; New-Item -ItemType Directory -Force $dir | Out-Null
$f = "go1.26.11.windows-amd64.zip"; $zip = "C:\URJ\downloads\$f"
$want = "71ae086f0137e665f855a811cc119152b6a783e0bbc1b906e709f46d80141eb0"
if (-not (Test-Path $zip) -or (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $want) {
  & curl.exe -fsSL --retry 3 -m 600 -o $zip "https://go.dev/dl/$f"
}
$got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
"go sha256 got $got"
if ($got -ne $want) { throw "checksum mismatch" }
if (-not (Test-Path "$dir\go1.26.11\go\bin\go.exe")) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, "$dir\go1.26.11")
}
& "$dir\go1.26.11\go\bin\go.exe" version
"go done"
