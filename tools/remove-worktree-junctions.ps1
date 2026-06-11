# Safely remove the junctions that bridge this worktree to the main
# checkout's untracked assets (node_modules, data\IHO, data\TS, ...).
#
# WHY THIS SCRIPT EXISTS: PowerShell 5.1 `Remove-Item -Recurse` FOLLOWS
# junctions and deletes the TARGET's real files — running it on data\IHO
# would wipe the main checkout's IHO data. `cmd /c rmdir` removes only
# the link itself. This script only touches reparse points, so it cannot
# delete real directories or any file content.
#
# Usage: powershell -ExecutionPolicy Bypass -File tools/remove-worktree-junctions.ps1

$root = Split-Path $PSScriptRoot -Parent
$candidates = @(Join-Path $root 'node_modules')
$dataDir = Join-Path $root 'data'
if (Test-Path $dataDir) {
    $candidates += Get-ChildItem $dataDir -Directory -Force | Select-Object -ExpandProperty FullName
}

$removed = 0
foreach ($p in $candidates) {
    $item = Get-Item $p -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        cmd /c rmdir "$p"
        Write-Host "removed junction: $p"
        $removed++
    }
}
Write-Host "$removed junction(s) removed."
