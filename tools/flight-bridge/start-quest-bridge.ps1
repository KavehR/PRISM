<#
.SYNOPSIS
  Bathymetric Flight - Quest pilot + PC spectator, one command.

.DESCRIPTION
  1. Finds adb (Meta Quest Developer Hub) and the Quest (USB, or wireless
     adb if already connected).
  2. adb reverse tcp:8080->80 and tcp:8765 - inside the Quest,
     http://localhost:8080 is this PC's Apache and ws://localhost:8765 the
     relay.  localhost is a secure context, which WebXR requires.  (Android
     forbids binding ports below 1024, hence 8080 on the Quest side.)
  3. Starts the relay (tools/flight-bridge/relay.mjs) unless it is running.
  4. Opens the pilot page in the Quest browser and the spectator page here.

.PARAMETER Wireless
  Switch the Quest to wireless adb (while still on USB), then unplug.

.PARAMETER Watch
  Stay running: every few seconds, reconnect wireless adb and re-create the
  two tunnels if they are gone.  The Quest drops its adb connections when
  it sleeps (headset taken off), and a reconnected device has no tunnels.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\flight-bridge\start-quest-bridge.ps1
  powershell -ExecutionPolicy Bypass -File tools\flight-bridge\start-quest-bridge.ps1 -Wireless
  powershell -ExecutionPolicy Bypass -File tools\flight-bridge\start-quest-bridge.ps1 -Wireless -Watch
#>
param([switch]$Wireless, [switch]$NoSpectator, [switch]$Watch)

$ErrorActionPreference = 'Stop'
$root  = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$adb   = 'C:\Program Files\Meta Quest Developer Hub\resources\bin\adb.exe'
if (-not (Test-Path $adb)) { $adb = (Get-Command adb -ErrorAction SilentlyContinue).Source }
if (-not $adb) { throw 'adb not found (install Meta Quest Developer Hub).' }

$questApp  = 'http://localhost:8080/prism/programs/bathymetric-flight/'
$pcApp     = 'http://localhost/prism/programs/bathymetric-flight/'
$pilotUrl  = "${questApp}?bridge=pilot"
$specUrl   = "${pcApp}?bridge=spectate"
$relayPort = 8765

function Get-Quest {
    $lines = & $adb devices | Select-Object -Skip 1 | Where-Object { $_ -match '\S' }
    foreach ($l in $lines) {
        $serial, $state = $l -split '\s+'
        if ($state -eq 'device') { return $serial }
        if ($state -eq 'unauthorized') {
            throw "Quest $serial is unauthorized: put the headset on and accept 'Allow USB debugging' (tick 'Always allow')."
        }
    }
    throw 'No Quest found. Plug the USB cable (Developer Mode on), or connect wireless adb first.'
}

$q = Get-Quest
Write-Host "Quest: $q"

if ($Wireless) {
    $ip = ((& $adb -s $q shell 'ip -f inet addr show wlan0') -join ' ') -replace '.*inet (\d+\.\d+\.\d+\.\d+).*', '$1'
    if ($ip -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Quest has no Wi-Fi address.' }
    & $adb -s $q tcpip 5555 | Out-Null
    Start-Sleep -Seconds 2
    & $adb connect "${ip}:5555"
    $q = "${ip}:5555"
    Write-Host "Wireless adb: $q - the USB cable can be unplugged."
}

& $adb -s $q reverse tcp:8080 tcp:80
if ($LASTEXITCODE -ne 0) { throw 'adb reverse tcp:8080 failed.' }
& $adb -s $q reverse "tcp:$relayPort" "tcp:$relayPort"
if ($LASTEXITCODE -ne 0) { throw "adb reverse tcp:$relayPort failed." }
Write-Host 'Tunnels:'; & $adb -s $q reverse --list

$listening = Get-NetTCPConnection -LocalPort $relayPort -State Listen -ErrorAction SilentlyContinue
if (-not $listening) {
    Start-Process -FilePath 'node' -ArgumentList "`"$root\tools\flight-bridge\relay.mjs`" $relayPort" -WindowStyle Minimized
    Start-Sleep -Seconds 1
    Write-Host "Relay started on :$relayPort"
} else {
    Write-Host "Relay already running on :$relayPort"
}

& $adb -s $q shell am start -a android.intent.action.VIEW -d "`"$pilotUrl`"" com.oculus.browser | Out-Null
Write-Host "Quest browser -> $pilotUrl   (press ENTER VR in the headset)"

if (-not $NoSpectator) {
    Start-Process $specUrl
    Write-Host "Spectator     -> $specUrl"
}

if ($Watch) {
    $ErrorActionPreference = 'Continue'
    Write-Host "Watching $q - tunnels are restored if they drop (Ctrl+C to stop)."
    while ($true) {
        Start-Sleep -Seconds 3
        $state = (& $adb -s $q get-state 2>$null)
        if ($state -ne 'device') {
            if ($q -match ':\d+$') { & $adb connect $q 2>$null | Out-Null }
            continue
        }
        $list = (& $adb -s $q reverse --list 2>$null) -join ' '
        if ($list -notmatch 'tcp:8080' -or $list -notmatch "tcp:$relayPort") {
            & $adb -s $q reverse tcp:8080 tcp:80 | Out-Null
            & $adb -s $q reverse "tcp:$relayPort" "tcp:$relayPort" | Out-Null
            Write-Host "$(Get-Date -Format HH:mm:ss) tunnels restored"
        }
    }
}
