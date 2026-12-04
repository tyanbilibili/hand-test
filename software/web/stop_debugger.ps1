$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$stateFile = Join-Path $root ".debugger-server.json"

if (-not (Test-Path -LiteralPath $stateFile)) {
    Write-Host "没有找到由 start_debugger 启动的服务。"
    exit 0
}

$state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
$serverPid = [int]$state.pid
$process = Get-CimInstance Win32_Process -Filter "ProcessId = $serverPid" -ErrorAction SilentlyContinue

if (-not $process) {
    Remove-Item -LiteralPath $stateFile
    Write-Host "调试台服务已经停止。"
    exit 0
}

$looksLikeOurServer =
    $process.Name -match "^python" -and
    $process.CommandLine -match "http\.server" -and
    $process.CommandLine -match [regex]::Escape($root)

if (-not $looksLikeOurServer) {
    throw "PID $serverPid 不是预期的调试台服务，已拒绝停止该进程。"
}

Stop-Process -Id $serverPid
Remove-Item -LiteralPath $stateFile
Write-Host "调试台服务已停止。"
