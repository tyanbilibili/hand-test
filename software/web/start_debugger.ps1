param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 8765,

    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$stateFile = Join-Path $root ".debugger-server.json"
$pageUrl = "http://127.0.0.1:$Port/"

function Test-DebuggerPage {
    try {
        $response = Invoke-WebRequest -Uri $pageUrl -UseBasicParsing -TimeoutSec 1
        return $response.StatusCode -eq 200
    }
    catch {
        return $false
    }
}

if (-not (Test-DebuggerPage)) {
    $python = Get-Command python -ErrorAction Stop
    $arguments = @(
        "-m",
        "http.server",
        "$Port",
        "--bind",
        "127.0.0.1",
        "--directory",
        $root
    )
    $serverProcess = Start-Process `
        -FilePath $python.Source `
        -ArgumentList $arguments `
        -WorkingDirectory $root `
        -WindowStyle Hidden `
        -PassThru

    @{
        pid = $serverProcess.Id
        port = $Port
        root = $root
    } | ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding UTF8

    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 200
        if (Test-DebuggerPage) {
            $ready = $true
            break
        }
    }

    if (-not $ready) {
        throw "调试台服务未能启动。请确认端口 $Port 没有被其他程序占用。"
    }
}

$edgeCandidates = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
)
$edge = $edgeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

if (-not $edge) {
    throw "未找到 Microsoft Edge。请用 Chrome 或 Edge 打开：$pageUrl"
}

if ($NoBrowser) {
    Write-Host "灵巧手调试台服务已启动：$pageUrl"
    exit 0
}

Start-Process -FilePath $edge -ArgumentList @("--app=$pageUrl", "--start-maximized")
Write-Host "灵巧手调试台：$pageUrl"
Write-Host "停止本地服务请运行 stop_debugger.cmd。"
