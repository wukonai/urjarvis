# Build and (re)start urj-winbridge on a Windows CAD workstation. Run from an elevated PowerShell prompt.
# Creates C:\URJ\winbridge (or -Root), inbound firewall rules for -BotServerIp on TCP 8765, and the
# scheduled task "URJ WinBridge" running in -DesktopUser's interactive session.
# Undo:
#   Unregister-ScheduledTask "URJ WinBridge" -Confirm:$false
#   Remove-NetFirewallRule -Name URJ-WinBridge, URJ-WinBridge-app
#   Remove-Item -Recurse C:\URJ
param(
  [string]$BotServerIp = "192.0.2.10",
  [string]$DesktopUser = $env:USERNAME,
  [string]$Root = "C:\URJ\winbridge",
  [string]$GoExe = "C:\URJ\tools\go1.26.11\go\bin\go.exe"
)

$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if (-not (Test-Path $GoExe)) { $GoExe = "go.exe" }
$env:GOFLAGS = "-buildvcs=false"

$task = Get-ScheduledTask -TaskName "URJ WinBridge" -ErrorAction SilentlyContinue
if ($task) { Stop-ScheduledTask -TaskName "URJ WinBridge" -ErrorAction SilentlyContinue }
Get-Process winbridge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

Push-Location "$Root\src"
& $GoExe build -trimpath -ldflags "-s -w -H=windowsgui" -o "$Root\winbridge.exe" .
if ($LASTEXITCODE -ne 0) { throw "go build failed" }
Pop-Location
"built: $((Get-Item "$Root\winbridge.exe").Length) bytes"

# Only the desktop user and administrators may read config.json with bearer tokens.
& icacls $Root /grant "$($DesktopUser):(OI)(CI)RX" /T /Q | Out-Null
& icacls "$Root\config.json" /inheritance:r /grant:r "SYSTEM:F" "Administrators:F" "$($DesktopUser):R" /Q | Out-Null

if (-not (Get-NetFirewallRule -Name "URJ-WinBridge" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name "URJ-WinBridge" -DisplayName "URJ WinBridge (Bot server)" -Direction Inbound `
    -Protocol TCP -LocalPort 8765 -RemoteAddress $BotServerIp -Action Allow -Profile Any | Out-Null
}
if (-not (Get-NetFirewallRule -Name "URJ-WinBridge-app" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name "URJ-WinBridge-app" -DisplayName "URJ WinBridge program (Bot server)" -Direction Inbound `
    -Program "$Root\winbridge.exe" -Protocol TCP -LocalPort 8765 -RemoteAddress $BotServerIp -Action Allow -Profile Any | Out-Null
}
Get-NetFirewallRule -Direction Inbound -Action Block -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -like "*Query User*" -and $_.Name -like "*winbridge.exe" } | Remove-NetFirewallRule

$action = New-ScheduledTaskAction -Execute "$Root\winbridge.exe" -Argument "-config `"$Root\config.json`"" -WorkingDirectory $Root
$logon = New-ScheduledTaskTrigger -AtLogOn -User $DesktopUser
$every5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$principal = New-ScheduledTaskPrincipal -UserId $DesktopUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "URJ WinBridge" -Action $action -Trigger @($logon, $every5) -Principal $principal `
  -Settings $settings -Description "URJARVIS CAD workstation gateway (urj-winbridge)" -Force | Out-Null
Start-ScheduledTask -TaskName "URJ WinBridge"
Start-Sleep -Seconds 4
$p = Get-Process winbridge -IncludeUserName -ErrorAction SilentlyContinue
if ($p) { "running: pid $($p.Id) session $($p.SessionId) user $($p.UserName)" } else { "NOT running" }
try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 http://127.0.0.1:8765/healthz).Content } catch { "healthz: $($_.Exception.Message)" }
