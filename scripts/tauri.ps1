param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$TauriArguments
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

if ($TauriArguments.Count -gt 0 -and $TauriArguments[0] -eq 'build') {
    $unitSeparator = [char]0x1f
    $rustFlags = if ($env:CARGO_ENCODED_RUSTFLAGS) {
        $env:CARGO_ENCODED_RUSTFLAGS.Split($unitSeparator)
    } elseif ($env:RUSTFLAGS) {
        $env:RUSTFLAGS.Trim() -split '\s+'
    }
    $cargoDirectory = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
    $paths = @(
        @{ Source = $env:USERPROFILE; Replacement = '/build/user' }
        @{ Source = $cargoDirectory; Replacement = '/build/cargo' }
        @{ Source = $projectRoot; Replacement = '/build/WinTouchBar' }
    )
    $remaps = foreach ($entry in $paths) {
        if (-not $entry.Source) { continue }
        $path = [IO.Path]::GetFullPath($entry.Source).TrimEnd('\', '/')
        $spellings = @($path, $path.Replace('\', '/'), "\\?\$path")
        foreach ($prefix in $spellings) {
            "--remap-path-prefix=$prefix=$($entry.Replacement)"
        }
    }
    $env:CARGO_ENCODED_RUSTFLAGS = (@($rustFlags) + @($remaps) | Where-Object { $_ }) -join $unitSeparator
}

if ($TauriArguments.Count -gt 0 -and $TauriArguments[0] -eq 'dev') {
    $staleTauriProcesses = @(
        Get-CimInstance Win32_Process |
            Where-Object {
                $_.Name -eq 'node.exe' -and
                $_.CommandLine -like "*$projectRoot*" -and
                $_.CommandLine -match '[\\/]@tauri-apps[\\/]cli[\\/]tauri\.js"? dev'
            }
    )

    foreach ($staleTauriProcess in $staleTauriProcesses) {
        Write-Host "Stopping stale Tauri dev process tree $($staleTauriProcess.ProcessId)..."
        & taskkill.exe /PID $staleTauriProcess.ProcessId /T /F | Out-Null
    }

    $debugExecutable = [IO.Path]::GetFullPath(
        (Join-Path $projectRoot 'src-tauri\target\debug\wintouchbar.exe')
    )
    $staleApps = @(
        Get-CimInstance Win32_Process |
            Where-Object {
                $_.Name -eq 'wintouchbar.exe' -and
                $_.ExecutablePath -eq $debugExecutable
            }
    )

    foreach ($staleApp in $staleApps) {
        Write-Host "Stopping stale debug app $($staleApp.ProcessId)..."
        Stop-Process -Id $staleApp.ProcessId -Force
    }
}

$tauriCommand = Join-Path $projectRoot 'node_modules\.bin\tauri.cmd'
& $tauriCommand @TauriArguments
exit $LASTEXITCODE
