# PRISM — Playwright / MCP Cleanup + Watchdog
#
# Three modes:
#   (default)   Full cleanup: temp dirs + orphan browsers. Safe mid-session.
#   -TempOnly   Only clean temp dirs, don't touch processes.
#   -Kill       Also kill MCP server node.exe (use between sessions only).
#   -Watchdog   Soft mid-session sweep: reaps ORPHAN / IDLE chrome-headless-shell
#               and orphan Playwright worker nodes. NEVER kills MCP/Claude nodes.
#               Threshold-gated (opt-in throttle). Safe to call after every test.
#   -DryRun     Log candidates; take no action (works with any mode).
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -TempOnly
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -Kill
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -Watchdog -Quiet
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -Watchdog -DryRun
#
# Safety model (Watchdog mode):
#   Preservation regex (NEVER killed, even with -Kill):
#     @modelcontextprotocol/ | @playwright/mcp | playwright-mcp |
#     firefox-mcp-server | claude-cli | cli-lucy | anthropic
#   Kill candidates (whitelist):
#     chrome-headless-shell.exe (main leak culprit)
#     node.exe with 'playwright' in cmdline AND NOT in preservation regex
#   Kill condition (OR):
#     (1) Parent PID no longer alive — classic orphan
#     (2) StartTime < now - 5 min AND cumulative CPU < 1.0 sec — long-idle
#     (3) chrome-headless-shell count > Threshold — opt-in throttle
#
# Audit log: $env:TEMP\prism-watchdog.log (rotated at 200 KB).

param(
    [switch]$TempOnly,        # Only clean temp dirs, don't touch processes
    [switch]$Kill,            # Also kill MCP server node.exe (between sessions)
    [switch]$Watchdog,        # Mid-session sweep (orphan / idle / threshold-gated)
    [switch]$DryRun,          # Log what would be killed; take no action
    [switch]$Quiet,           # Suppress console output
    [int]$Threshold = 8,      # Watchdog: max chrome-headless-shell before sweep fires
    [int]$IdleMinutes = 5,    # Watchdog: age beyond which a low-CPU proc is "idle"
    [double]$IdleCpuSec = 1.0 # Watchdog: cumulative CPU threshold for "idle"
)

# ── Preservation patterns ────────────────────────────────────────────────
# Command-line substrings that mark a node.exe as harness-owned. NEVER kill.
# Uses [/\\] to match both POSIX and Windows path separators — MCP cli.js
# processes are invoked via an npm-cache path that uses backslashes on Windows.
$PRESERVE_PATTERN = '@modelcontextprotocol[/\\]|@playwright[/\\]mcp|playwright-mcp|firefox-mcp-server|claude-cli|cli-lucy|anthropic'

# ── Logging ──────────────────────────────────────────────────────────────
$logFile = Join-Path $env:TEMP 'prism-watchdog.log'
# Rotate log if > 200 KB
if ((Test-Path $logFile) -and ((Get-Item $logFile).Length -gt 204800)) {
    Move-Item $logFile "$logFile.old" -Force -ErrorAction SilentlyContinue
}

function Write-Audit($msg) {
    $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    "[$ts] $msg" | Out-File -Append -Encoding utf8 $logFile -ErrorAction SilentlyContinue
}

function Write-Status($msg) {
    if (-not $Quiet) { Write-Host $msg }
}

function Test-IsPreserved($cmdLine) {
    # Returns $true if the command line matches a preservation pattern.
    if (-not $cmdLine) { return $false }
    return $cmdLine -match $PRESERVE_PATTERN
}

function Test-ParentAlive($parentPid) {
    if (-not $parentPid -or $parentPid -le 4) { return $false } # 0/4 = System/Idle
    $null -ne (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)
}

function Stop-Candidate($proc, $reason) {
    $pid = $proc.ProcessId
    $name = $proc.Name
    $cmdSnippet = if ($proc.CommandLine) { $proc.CommandLine.Substring(0, [Math]::Min(140, $proc.CommandLine.Length)) } else { '<no cmdline>' }
    if ($DryRun) {
        Write-Audit "DRYRUN would kill $name PID=$pid reason=$reason cmd=$cmdSnippet"
        Write-Status "  (dry-run) would kill $name PID=$pid — $reason"
        return $false
    }
    try {
        Stop-Process -Id $pid -Force -ErrorAction Stop
        Write-Audit "KILLED $name PID=$pid reason=$reason cmd=$cmdSnippet"
        Write-Status "  killed $name PID=$pid — $reason"
        return $true
    } catch {
        Write-Audit "FAILED kill $name PID=$pid reason=$reason error=$($_.Exception.Message)"
        return $false
    }
}

# ════════════════════════════════════════════════════════════════════════
# WATCHDOG MODE — short, threshold-gated mid-session sweep
# ════════════════════════════════════════════════════════════════════════

if ($Watchdog) {
    $startedSweep = $false
    $killed = 0

    # All CHS processes
    $chsAll = @(Get-CimInstance Win32_Process -Filter "Name='chrome-headless-shell.exe'" -ErrorAction SilentlyContinue)

    # Join with Get-Process for StartTime / CPU which Win32_Process doesn't expose cheaply
    $procById = @{}
    foreach ($p in Get-Process -Name 'chrome-headless-shell' -ErrorAction SilentlyContinue) {
        $procById[$p.Id] = $p
    }

    $chsCandidates = @()
    foreach ($c in $chsAll) {
        $p = $procById[[int]$c.ProcessId]
        $orphan = -not (Test-ParentAlive $c.ParentProcessId)
        $startTime = if ($p) { $p.StartTime } else { $null }
        $cpu = if ($p) { $p.CPU } else { $null }
        $idle = $false
        if ($startTime -and ($startTime -lt (Get-Date).AddMinutes(-$IdleMinutes)) -and ($cpu -ne $null) -and ($cpu -lt $IdleCpuSec)) {
            $idle = $true
        }
        $chsCandidates += [PSCustomObject]@{
            Cim = $c
            Orphan = $orphan
            Idle = $idle
            StartTime = $startTime
            Cpu = $cpu
        }
    }

    $chsCount = $chsCandidates.Count
    $overThreshold = $chsCount -gt $Threshold

    # Kill CHS: orphans + idle always; if over threshold, also kill the oldest low-CPU ones
    foreach ($c in $chsCandidates) {
        if ($c.Orphan) {
            if (Stop-Candidate $c.Cim "chs-orphan (parentPid=$($c.Cim.ParentProcessId) dead)") { $killed++ }
            $startedSweep = $true
        } elseif ($c.Idle) {
            if (Stop-Candidate $c.Cim "chs-idle (age>$IdleMinutes min, cpu<$IdleCpuSec s)") { $killed++ }
            $startedSweep = $true
        }
    }

    if ($overThreshold) {
        # Sort by CPU asc (idlest first), then by StartTime asc (oldest first), kill until at threshold
        $survivors = $chsCandidates | Where-Object {
            $proc = Get-Process -Id $_.Cim.ProcessId -ErrorAction SilentlyContinue
            $null -ne $proc
        }
        $toKill = $survivors | Sort-Object @{ Expression = { $_.Cpu -as [double] }; Ascending = $true }, @{ Expression = { $_.StartTime }; Ascending = $true } | Select-Object -First ($survivors.Count - $Threshold)
        foreach ($c in $toKill) {
            if (Stop-Candidate $c.Cim "chs-threshold (count=$chsCount > $Threshold)") { $killed++ }
        }
        $startedSweep = $true
    }

    # Orphan Playwright worker nodes (cmdline has 'playwright', NOT preserved, parent dead)
    $nodeProcs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)
    foreach ($n in $nodeProcs) {
        if (-not $n.CommandLine) { continue }
        if (Test-IsPreserved $n.CommandLine) { continue }
        # Only consider if cmdline mentions playwright (test worker, not other node)
        if ($n.CommandLine -notmatch 'playwright') { continue }
        if (-not (Test-ParentAlive $n.ParentProcessId)) {
            if (Stop-Candidate $n "node-orphan-playwright (parentPid=$($n.ParentProcessId) dead)") { $killed++ }
            $startedSweep = $true
        }
    }

    if ($startedSweep -or -not $Quiet) {
        if ($killed -gt 0) {
            Write-Status "Watchdog: reaped $killed process(es). chrome-headless-shell count was $chsCount."
            Write-Audit "Watchdog sweep: reaped=$killed chsCount=$chsCount threshold=$Threshold dryRun=$DryRun"
        } elseif (-not $Quiet) {
            Write-Status "Watchdog: nothing to reap ($chsCount chrome-headless-shell, threshold=$Threshold)."
        }
    }

    exit 0
}

# ════════════════════════════════════════════════════════════════════════
# DEFAULT / -TempOnly / -Kill MODES (unchanged from prior script)
# ════════════════════════════════════════════════════════════════════════

# ── 1. Clean Playwright temp directories ─────────────────────────────────
$dirs = Get-ChildItem $env:TEMP -Filter 'playwright*' -Directory -ErrorAction SilentlyContinue
if ($dirs) {
    $count = $dirs.Count
    $dirs | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Write-Status "Cleaned $count Playwright temp directories"
} else {
    Write-Status "No Playwright temp directories to clean"
}

if ($TempOnly) { exit 0 }

# ── 2. Kill orphan Playwright-launched browsers ──────────────────────────
# These have user-data-dir pointing to a playwright_chromiumdev_profile-* temp folder
$browsers = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'playwright_chromiumdev_profile|playwright-artifacts' }

if ($browsers) {
    $killedCount = 0
    foreach ($proc in $browsers) {
        if (Stop-Candidate $proc 'orphan-playwright-browser') { $killedCount++ }
    }
    Write-Status "Killed $killedCount orphan Playwright browser processes"
} else {
    Write-Status "No orphan Playwright browsers found"
}

# ── 3. Kill MCP server processes (only with -Kill flag, between sessions) ─
if ($Kill) {
    $mcpProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'playwright.mcp|playwright\\mcp|npx.*@playwright/mcp' }

    if ($mcpProcs) {
        $killedCount = 0
        foreach ($proc in $mcpProcs) {
            if (Stop-Candidate $proc 'mcp-server-explicit-kill') { $killedCount++ }
        }
        Write-Status "Killed $killedCount MCP server processes"
    } else {
        Write-Status "No MCP server processes found"
    }
}

Write-Status "Cleanup complete."
