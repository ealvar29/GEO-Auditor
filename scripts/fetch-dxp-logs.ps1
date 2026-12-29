# Downloads Optimizely DXP web-server (HTTP) logs for `geo-audit logs`.
# Adapted from DXP-MultiClient/scripts/Get-DxpLogs.ps1.
#
# Credentials come ONLY from environment variables in the calling process; never pass them as arguments
# (arguments show up in process listings and shell history):
#   $env:DXP_CLIENT_KEY / $env:DXP_CLIENT_SECRET  = a DXP API key with access to -Environment
#
# Usage:
#   .\scripts\fetch-dxp-logs.ps1 -ProjectId <guid> -Environment Production -Days 7 -OutDir C:\temp\oxychem-logs
#   npm run audit -- logs C:\temp\oxychem-logs --site www.example.com
#
# Keep -OutDir OUTSIDE any git repository: logs contain visitor IPs and URLs.

param(
    [Parameter(Mandatory)] [string]$ProjectId,
    [ValidateSet('Integration', 'Preproduction', 'Production')] [string]$Environment = 'Production',
    [ValidateRange(1, 30)] [int]$Days = 7,
    [string]$Container = 'insights-logs-appservicehttplogs',
    [Parameter(Mandatory)] [string]$OutDir,
    # Deployment slots serve warmup traffic, not visitors.
    [switch]$IncludeSlots
)

$ErrorActionPreference = 'Stop'
if (-not $env:DXP_CLIENT_KEY -or -not $env:DXP_CLIENT_SECRET) { throw 'Set $env:DXP_CLIENT_KEY and $env:DXP_CLIENT_SECRET first.' }

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$module = Get-Module -ListAvailable EpiCloud | Select-Object -First 1 -ExpandProperty Path
if (-not $module) { throw 'EpiCloud is not installed: Install-Module EpiCloud -Scope CurrentUser' }
Import-Module $module

# Out-Null: Connect-EpiCloud echoes an object that includes the ClientKey.
Connect-EpiCloud -ClientKey $env:DXP_CLIENT_KEY -ClientSecret $env:DXP_CLIENT_SECRET -ProjectId $ProjectId | Out-Null

$available = (Get-EpiStorageContainer -Environment $Environment).storageContainers
if ($available -notcontains $Container) { throw "No '$Container' in $Environment. Available: $($available -join ', ')" }

$sas = (Get-EpiStorageContainerSasLink -Environment $Environment -StorageContainer $Container -RetentionHours 1).sasLink
$base, $query = $sas -split '\?', 2
$since = (Get-Date).ToUniversalTime().AddDays(-$Days)

# Page through the listing (max 5000 per page); strip any BOM before the XML declaration.
$blobs = @(); $marker = ''
do {
    $raw = (Invoke-WebRequest -UseBasicParsing "$($base)?restype=container&comp=list&$query$(if ($marker) { "&marker=$marker" })").Content
    [xml]$list = $raw -replace '^[^<]+', ''
    $blobs += $list.EnumerationResults.Blobs.Blob | Where-Object {
        [DateTimeOffset]::Parse($_.Properties.'Last-Modified').UtcDateTime -gt $since -and ($IncludeSlots -or $_.Name -notlike '*/SLOTS/*')
    }
    $marker = $list.EnumerationResults.NextMarker
} while ($marker)

$totalMb = [math]::Round((($blobs | ForEach-Object { [long]$_.Properties.'Content-Length' }) | Measure-Object -Sum).Sum / 1MB, 1)
Write-Host "$Environment / $Container : $($blobs.Count) file(s), $totalMb MB, last $Days day(s)"

$dest = Join-Path $OutDir $Container
New-Item -ItemType Directory -Force $dest | Out-Null
foreach ($blob in $blobs) {
    # Hourly blobs are all named PT1H.json; flatten the y=/m=/d=/h= path into the file name.
    $target = Join-Path $dest (($blob.Name -replace '^.*?/(y=)', '$1') -replace '[/\\=]', '_')
    if (-not (Test-Path $target)) { Invoke-WebRequest -UseBasicParsing "$base/$($blob.Name)?$query" -OutFile $target }
}
Write-Host "Saved to $dest"
