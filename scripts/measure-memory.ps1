<#
.SYNOPSIS
    Measures resident (WorkingSet64) and private (PrivateMemorySize64) memory in MB
    for ORBIT (Tauri/WebView2) or the native spike / custom target process.

.DESCRIPTION
    -Target "orbit" (default):
        Sums WorkingSet64 and PrivateMemorySize64 for `orbit` processes and ONLY those
        `msedgewebview2` processes whose CommandLine contains `com.orbit.island`
        (never counting other applications' WebView2 instances).
    -Target "spike" (or any custom name) / -ProcessName <string>:
        Sums WorkingSet64 and PrivateMemorySize64 for the specified process name
        (defaults to `orbit-native-spike` when `-Target "spike"` is used).

.EXAMPLE
    .\scripts\measure-memory.ps1
    .\scripts\measure-memory.ps1 -Target orbit
    .\scripts\measure-memory.ps1 -Target spike
    .\scripts\measure-memory.ps1 -ProcessName orbit-native-spike
#>

param(
    [string]$Target = "orbit",
    [string]$ProcessName = ""
)

$ErrorActionPreference = "Stop"

function Measure-ProcessGroup {
    param(
        [string]$Label,
        [System.Diagnostics.Process[]]$Processes
    )

    $count = 0
    $wsBytes = [int64]0
    $privBytes = [int64]0

    if ($null -ne $Processes) {
        foreach ($p in $Processes) {
            if ($null -ne $p) {
                $count++
                $wsBytes += [int64]$p.WorkingSet64
                $privBytes += [int64]$p.PrivateMemorySize64
            }
        }
    }

    return [PSCustomObject]@{
        Target       = $Label
        ProcessCount = $count
        WorkingSetMB = [math]::Round($wsBytes / 1MB, 2)
        PrivateMB    = [math]::Round($privBytes / 1MB, 2)
    }
}

$useOrbitMode = [string]::IsNullOrWhiteSpace($ProcessName) -and ($Target.ToLowerInvariant() -eq "orbit")

if ($useOrbitMode) {
    $orbitProcs = @(Get-Process -Name "orbit" -ErrorAction SilentlyContinue)

    $wv2Cim = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'com\.orbit\.island' })

    $wv2Procs = @()
    if ($wv2Cim.Count -gt 0) {
        $wv2Pids = @($wv2Cim | ForEach-Object { [int]$_.ProcessId })
        $wv2Procs = @(Get-Process -Id $wv2Pids -ErrorAction SilentlyContinue)
    }

    $orbitRow = Measure-ProcessGroup -Label "orbit.exe" -Processes $orbitProcs
    $wv2Row = Measure-ProcessGroup -Label "msedgewebview2 (com.orbit.island)" -Processes $wv2Procs
    $totalRow = Measure-ProcessGroup -Label "Total (orbit)" -Processes ($orbitProcs + $wv2Procs)

    $rows = @($orbitRow, $wv2Row, $totalRow)
    $rows | Format-Table -AutoSize | Out-String | Write-Host
} else {
    $resolvedName = if (-not [string]::IsNullOrWhiteSpace($ProcessName)) {
        $ProcessName
    } elseif ($Target.ToLowerInvariant() -eq "spike") {
        "orbit-native-spike"
    } else {
        $Target
    }

    # Strip trailing .exe if supplied
    if ($resolvedName.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase)) {
        $resolvedName = $resolvedName.Substring(0, $resolvedName.Length - 4)
    }

    $procs = @(Get-Process -Name $resolvedName -ErrorAction SilentlyContinue)
    $row = Measure-ProcessGroup -Label $resolvedName -Processes $procs
    @($row) | Format-Table -AutoSize | Out-String | Write-Host
}
