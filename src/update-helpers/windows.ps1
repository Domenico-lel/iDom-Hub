param([string]$Job)
$ErrorActionPreference = 'Stop'
$m = Get-Content -LiteralPath (Join-Path $Job 'manifest.json') -Raw | ConvertFrom-Json
[IO.File]::WriteAllText((Join-Path $Job 'ready.json'), (@{token=$m.token} | ConvertTo-Json -Compress))
$changed = $false
$candidate = $null
$confirmed = $false
$directory = Split-Path -Parent $m.target
$failedDirectory = Join-Path (Split-Path -Parent $directory) ('.iDom-Launcher-failed-' + $m.token)
function Write-Result([bool]$Success, [string]$Message) {
  @{version=$m.version; token=$m.token; success=$Success; message=$Message} | ConvertTo-Json -Compress | Set-Content -LiteralPath ($m.result + '.tmp') -Encoding UTF8
  Move-Item -LiteralPath ($m.result + '.tmp') -Destination $m.result -Force
}
try {
  $parentProcess = Get-Process -Id $m.parentPid -ErrorAction SilentlyContinue
  if ($null -ne $parentProcess) {
    if ($parentProcess.Path -ne $m.target) { throw 'Parent identity mismatch' }
    if (-not $parentProcess.WaitForExit(60000)) { throw 'Launcher did not exit' }
  }
  $remaining = 0
  while ($remaining -lt 10) {
    $sameApp = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $m.target })
    if ($sameApp.Count -eq 0) { break }
    Start-Sleep -Seconds 1
    $remaining++
  }
  if ($remaining -eq 10) { throw 'Another launcher instance is running' }
  $stream = [IO.File]::OpenRead($m.archive)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $actualDigest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha.Dispose() }
  if ($actualDigest -ne $m.digest) { throw 'Installer checksum mismatch' }
  # NSIS requires /D last, with its full path unquoted even when it contains spaces.
  $installer = Start-Process -FilePath $m.archive -ArgumentList ("/S /currentuser /D=" + $directory) -WindowStyle Hidden -PassThru
  $changed = $true
  if (-not $installer.WaitForExit(300000)) {
    $installer.Kill()
    $installer.WaitForExit()
    throw 'Installer timed out'
  }
  if ($installer.ExitCode -ne 0) { throw "Installer failed: $($installer.ExitCode)" }
  $candidate = Start-Process -FilePath $m.target -ArgumentList ('"--idom-update-job=' + $Job + '"') -PassThru
  for ($i=0; $i -lt $m.timeout; $i++) {
    $ackPath = Join-Path $Job 'ack.json'
    if (Test-Path -LiteralPath $ackPath) {
      $ack = Get-Content -LiteralPath $ackPath -Raw | ConvertFrom-Json
      if ($ack.version -eq $m.version -and $ack.token -eq $m.token) { $confirmed = $true; break }
    }
    Start-Sleep -Seconds 1
  }
  if (-not $confirmed) { throw 'New launcher did not confirm startup' }
  Write-Result $true 'iDom Launcher è stato aggiornato e riavviato.'
  Remove-Item -LiteralPath $m.backup -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $m.archive -Force -ErrorAction SilentlyContinue
} catch {
  $_ | Out-String | Add-Content -LiteralPath (Join-Path $Job 'helper.log')
  if ($confirmed) { exit 0 }
  if ($changed) {
    try {
      if ($null -ne $candidate -and -not $candidate.HasExited) {
        $candidate.Kill()
        if (-not $candidate.WaitForExit(10000)) { throw 'Launcher did not stop' }
      }
      if (Test-Path -LiteralPath $directory) {
        [IO.Directory]::Move($directory, $failedDirectory)
      }
      try {
        [IO.Directory]::Move($m.backup, $directory)
      } catch {
        if (Test-Path -LiteralPath $failedDirectory) {
          [IO.Directory]::Move($failedDirectory, $directory)
        }
        throw
      }
      Remove-Item -LiteralPath $failedDirectory -Recurse -Force -ErrorAction SilentlyContinue
      Write-Result $false 'Aggiornamento non riuscito. La versione precedente è stata ripristinata.'
    } catch {
      $_ | Out-String | Add-Content -LiteralPath (Join-Path $Job 'helper.log')
      Write-Result $false 'Ripristino non riuscito. La copia precedente è ancora disponibile nella cartella di installazione superiore.'
      exit 1
    }
  } else {
    Remove-Item -LiteralPath $m.backup -Recurse -Force -ErrorAction SilentlyContinue
    Write-Result $false 'Aggiornamento non riuscito. La versione precedente è stata conservata.'
  }
  Remove-Item -LiteralPath $m.archive -Force -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $m.target) { Start-Process -FilePath $m.target }
  exit 1
}
