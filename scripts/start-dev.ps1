$ErrorActionPreference = 'Stop'

$devPort = 1422
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$listeners = @(Get-NetTCPConnection -LocalPort $devPort -State Listen -ErrorAction SilentlyContinue)

foreach ($listener in $listeners) {
    $ownerProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($listener.OwningProcess)"
    $isProjectVite =
        $ownerProcess.Name -eq 'node.exe' -and
        $ownerProcess.CommandLine -like "*$projectRoot*" -and
        $ownerProcess.CommandLine -match '[\\/]vite[\\/]bin[\\/]vite\.js'

    if (-not $isProjectVite) {
        throw "Port $devPort is used by another process: $($ownerProcess.Name) (PID $($ownerProcess.ProcessId))."
    }

    Write-Host "Stopping stale Vite process $($ownerProcess.ProcessId) on port $devPort..."
    Stop-Process -Id $ownerProcess.ProcessId -Force
}

$viteCommand = Join-Path $projectRoot 'node_modules\.bin\vite.cmd'
& $viteCommand
exit $LASTEXITCODE
