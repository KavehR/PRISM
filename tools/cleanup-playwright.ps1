# PRISM — Playwright / MCP Cleanup
#
# Modes:
#   (default)   Stops orphan test browsers and test workers (the process that
#               started them is gone), then deletes the %TEMP%\playwright*
#               folders if no test browser or test run is alive. Safe while a
#               run goes on: it never touches a live run, an MCP server or
#               itself. The SessionStart hook runs it.
#   -TempOnly   Only the folders, by the same rule. The SessionEnd hook runs it.
#   -Kill       First also stops the MCP servers (between sessions only).
#   -DryRun     Log what would be stopped or deleted; do nothing.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -TempOnly
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -Kill
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -DryRun
#
# Playwright processes: every chrome-headless-shell.exe; chrome.exe or
# msedge.exe started with --remote-debugging-pipe, firefox.exe with
# -juggler-pipe (how Playwright starts them; a browser opened by hand has
# neither); node.exe naming playwright, except the MCP servers (preservation
# regex below). An orphan's parent is gone, or the parent's id now belongs to
# a younger process. A stopped browser's helper processes exit with it.
#
# Audit log: $env:TEMP\prism-cleanup.log (rotated at 200 KB).

param(
    [switch]$TempOnly,  # Only the folders, by the same rule
    [switch]$Kill,      # First also stop the MCP servers (between sessions)
    [switch]$DryRun,    # Log what would be stopped or deleted; do nothing
    [switch]$Quiet      # Suppress console output
)

# ── Preservation patterns ────────────────────────────────────────────────
# Command-line substrings that mark a node.exe as harness-owned. NEVER kill.
# Uses [/\\] to match both POSIX and Windows path separators — MCP cli.js
# processes are invoked via an npm-cache path that uses backslashes on Windows.
$PRESERVE_PATTERN = '@modelcontextprotocol[/\\]|@playwright[/\\]mcp|playwright-mcp|firefox-mcp-server|claude-cli|cli-lucy|anthropic'

# ── Logging ──────────────────────────────────────────────────────────────
$logFile = Join-Path $env:TEMP 'prism-cleanup.log'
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

function Get-Processes {
    # One process list per step: listing every process costs ~1.5 s here.
    @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
}

function Select-PlaywrightProcesses($procs) {
    @($procs | Where-Object {
        $cmd = [string]$_.CommandLine
        switch ($_.Name) {
            'chrome-headless-shell.exe' { $true }
            'node.exe' { ($cmd -match 'playwright') -and -not (Test-IsPreserved $cmd) }
            'firefox.exe' { $cmd -match '-juggler-pipe' }
            'chrome.exe' { $cmd -match '--remote-debugging-pipe' }
            'msedge.exe' { $cmd -match '--remote-debugging-pipe' }
            default { $false }
        }
    })
}

function Select-Orphans($candidates, $procs) {
    # A parent id that now belongs to a younger process: the parent is gone.
    $born = @{}
    foreach ($p in $procs) { $born[[int]$p.ProcessId] = $p.CreationDate }
    @($candidates | Where-Object {
        $parentBorn = $born[[int]$_.ParentProcessId]
        (-not $parentBorn) -or ($parentBorn -gt $_.CreationDate)
    })
}

function Stop-Candidate($proc, $reason) {
    $id = $proc.ProcessId  # not $pid: that is PowerShell's read-only $PID, this script's own id
    if ($id -eq $PID) { return $false }
    $name = $proc.Name
    $cmdSnippet = if ($proc.CommandLine) { $proc.CommandLine.Substring(0, [Math]::Min(140, $proc.CommandLine.Length)) } else { '<no cmdline>' }
    if ($DryRun) {
        Write-Audit "DRYRUN would kill $name PID=$id reason=$reason cmd=$cmdSnippet"
        Write-Status "  (dry-run) would kill $name PID=$id - $reason"
        return $false
    }
    try {
        Stop-Process -Id $id -Force -ErrorAction Stop
        Write-Audit "KILLED $name PID=$id reason=$reason cmd=$cmdSnippet"
        Write-Status "  killed $name PID=$id - $reason"
        return $true
    } catch {
        Write-Audit "FAILED kill $name PID=$id reason=$reason error=$($_.Exception.Message)"
        return $false
    }
}

# Listed before the processes: a run that starts later makes new folders.
$dirs = @(Get-ChildItem $env:TEMP -Filter 'playwright*' -Directory -ErrorAction SilentlyContinue)

# -TempOnly answers without the full process list when it can: under test
# load that list can stall for tens of seconds, past the hook's timeout.
if ($TempOnly -and -not $Kill) {
    if ($dirs.Count -eq 0) {
        Write-Status "No Playwright temp folders to clean"
        exit 0
    }
    if (Get-Process -Name 'chrome-headless-shell' -ErrorAction SilentlyContinue) {
        Write-Status "Kept $($dirs.Count) Playwright temp folders: a test browser is running"
        exit 0
    }
}

$procs = Get-Processes

# ── 1. MCP server processes (only with -Kill, between sessions) ──────────
# First, so that their browsers count as orphans in step 2.
if ($Kill) {
    $mcpProcs = @($procs | Where-Object { $_.CommandLine -match 'playwright.mcp|playwright\\mcp|npx.*@playwright/mcp' })

    if ($mcpProcs.Count -gt 0) {
        $killedCount = 0
        foreach ($proc in $mcpProcs) {
            if (Stop-Candidate $proc 'mcp-server-explicit-kill') { $killedCount++ }
        }
        Write-Status "Killed $killedCount MCP server processes"
        if ($killedCount -gt 0) { Start-Sleep -Milliseconds 800; $procs = Get-Processes }
    } else {
        Write-Status "No MCP server processes found"
    }
}

# ── 2. Orphan test browsers and test workers ─────────────────────────────
if (-not $TempOnly) {
    $orphans = Select-Orphans (Select-PlaywrightProcesses $procs) $procs
    $killedCount = 0
    foreach ($proc in $orphans) {
        if (Stop-Candidate $proc "orphan (parentPid=$($proc.ParentProcessId) gone)") { $killedCount++ }
    }
    Write-Status "Killed $killedCount orphan Playwright processes"
    # Their helper processes exit with them before step 3 counts what is alive.
    if ($killedCount -gt 0) { Start-Sleep -Milliseconds 800; $procs = Get-Processes }
}

# ── 3. Playwright temp folders, only while no Playwright process is alive ─
if ($dirs.Count -eq 0) {
    Write-Status "No Playwright temp folders to clean"
} else {
    $alive = (Select-PlaywrightProcesses $procs).Count
    if ($alive -gt 0) {
        Write-Status "Kept $($dirs.Count) Playwright temp folders: $alive Playwright processes are running"
    } elseif ($DryRun) {
        Write-Audit "DRYRUN would delete $($dirs.Count) Playwright temp folders"
        Write-Status "  (dry-run) would delete $($dirs.Count) Playwright temp folders"
    } else {
        $dirs | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Write-Audit "Deleted $($dirs.Count) Playwright temp folders"
        Write-Status "Deleted $($dirs.Count) Playwright temp folders"
    }
}

Write-Status "Cleanup complete."
exit 0
