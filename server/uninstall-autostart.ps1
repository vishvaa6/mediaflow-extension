param(
  [string]$TaskName = "MediaFlowHistoryServer"
)

$ErrorActionPreference = "SilentlyContinue"

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false

$startupDir = [Environment]::GetFolderPath("Startup")
$shortcutPath = Join-Path $startupDir "$TaskName.lnk"
if (Test-Path $shortcutPath) {
  Remove-Item -Path $shortcutPath -Force
}

Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -like "*history-server.mjs*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

Write-Output "Removed $TaskName auto-start and stopped any running MediaFlow history server."
