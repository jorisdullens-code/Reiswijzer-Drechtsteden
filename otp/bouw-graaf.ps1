# Haalt de nieuwste dienstregeling op, knipt die terug tot de regio en bouwt de graaf opnieuw (ongeveer 5 minuten).
# De dienstregeling van OVapi loopt ongeveer een maand vooruit: draai dit minstens elke paar weken.
# Het script stopt de OV-planner eerst; start hem daarna opnieuw met start-otp.ps1.
$otp = $PSScriptRoot
$java = Get-ChildItem (Join-Path $otp 'jdk-*') -Directory | Select-Object -First 1
$jar = Get-ChildItem (Join-Path $otp 'otp-shaded-*.jar') | Select-Object -First 1
if (-not $java -or -not $jar) { Write-Host 'Java of OpenTripPlanner ontbreekt in de map otp. Zie otp/README.md.'; exit 1 }
$javaExe = Join-Path $java.FullName 'bin/java.exe'
$python = Join-Path (Split-Path $otp -Parent) '.venv/Scripts/python.exe'
$landelijk = Join-Path $env:TEMP 'gtfs-nl.zip'

Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }

Write-Host 'Dienstregeling ophalen bij OVapi...'
curl.exe -sL --compressed -A 'Reiswijzer-Drechtsteden studentenprototype' -o $landelijk https://gtfs.ovapi.nl/nl/gtfs-nl.zip
& $python (Join-Path $otp 'filter_gtfs.py') $landelijk (Join-Path $otp 'data/regio.gtfs.zip')
Remove-Item $landelijk

Write-Host 'Graaf bouwen...'
Push-Location $otp
& $javaExe -Xmx8g -jar $jar.Name --build --save data *> (Join-Path $otp 'build.log')
Pop-Location
Get-Content (Join-Path $otp 'build.log') -Tail 3
Write-Host 'Klaar. Start de OV-planner opnieuw met start-otp.ps1.'
