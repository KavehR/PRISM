# PRISM — Playwright / MCP Cleanup Script
# Kills orphan Playwright browser processes and cleans stale temp directories.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1          # full cleanup
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -TempOnly # temp dirs only
#   powershell -ExecutionPolicy Bypass -File tools/cleanup-playwright.ps1 -Kill     # kill MCP servers too
#
# Safe to run during a session (default mode skips current MCP servers).

param(
    [switch]$TempOnly,   # Only clean temp dirs, don't touch processes
    [switch]$Kill,       # Also kill MCP server node.exe processes (between sessions)
    [switch]$Quiet       # Suppress output
)

function Write-Status($msg) { if (-not $Quiet) { Write-Host $msg } }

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
    $killed = 0
    foreach ($proc in $browsers) {
        try {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
            $killed++
        } catch {}
    }
    Write-Status "Killed $killed orphan Playwright browser processes"
} else {
    Write-Status "No orphan Playwright browsers found"
}

# ── 3. Kill MCP server processes (only with -Kill flag) ──────────────────
if ($Kill) {
    $mcpProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'playwright.mcp|playwright\\mcp' }
    $cmdProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'npx.*@playwright/mcp' }

    $allMcp = @($mcpProcs) + @($cmdProcs) | Where-Object { $_ -ne $null }
    if ($allMcp) {
        $killed = 0
        foreach ($proc in $allMcp) {
            try {
                Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
                $killed++
            } catch {}
        }
        Write-Status "Killed $killed MCP server processes"
    } else {
        Write-Status "No MCP server processes found"
    }
}

Write-Status "Cleanup complete."
