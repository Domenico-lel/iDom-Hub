$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('idom rollout ' + [guid]::NewGuid())
$directory = Join-Path $root 'iDom Launcher'
$backup = Join-Path $root '.iDom-Launcher-backup-fixture'
$job = Join-Path $root 'job'
$result = Join-Path $root 'last-result.json'
$helper = Join-Path $PSScriptRoot '../src/update-helpers/windows.ps1'
try {
  New-Item -ItemType Directory -Path $directory, $job | Out-Null
  $target = Join-Path $directory 'iDom Launcher.exe'
  $installer = Join-Path $job 'installer.exe'
  Add-Type -TypeDefinition @'
using System;
using System.IO;
public static class FailedInstaller {
  public static int Main(string[] args) {
    string command = Environment.CommandLine;
    int start = command.IndexOf("/D=", StringComparison.Ordinal);
    if (start < 0) return 7;
    string directory = command.Substring(start + 3);
    File.WriteAllText(Path.Combine(directory, "old.txt"), "overwritten");
    File.WriteAllText(Path.Combine(directory, "new.txt"), "new file from failed installer");
    return 17;
  }
}
'@ -OutputAssembly $installer -OutputType ConsoleApplication
  'original' | Set-Content -LiteralPath (Join-Path $directory 'old.txt')
  Copy-Item -LiteralPath $directory -Destination $backup -Recurse
  $digest = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
  @{
    archive=$installer; backup=$backup; digest=$digest; parentPid=2147483647;
    result=$result; target=$target; timeout=2; token='fixture'; version='1.0.9'
  } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $job 'manifest.json')

  & (Join-Path $PSHOME 'powershell.exe') -NoProfile -NonInteractive -File $helper -Job $job
  if ($LASTEXITCODE -ne 1) { throw "Expected a failing installer, exit code was $LASTEXITCODE" }
  $outcome = Get-Content -LiteralPath $result -Raw | ConvertFrom-Json
  if ($outcome.success) { throw 'Partial installation was reported as successful' }
  if ((Get-Content -LiteralPath (Join-Path $directory 'old.txt')) -ne 'original') {
    throw 'Previous file was not restored'
  }
  if (Test-Path -LiteralPath (Join-Path $directory 'new.txt')) {
    throw 'A file from the failed installation remained in the restored directory'
  }
  if (-not (Select-String -Quiet -SimpleMatch 'Installer failed: 17' -LiteralPath (Join-Path $job 'helper.log'))) {
    throw 'Fixture did not exercise the installer failure path'
  }
  Write-Output 'PASS Windows: failed installer changes are removed and previous files are restored.'
} finally {
  if (Test-Path -LiteralPath $root) {
    $fixture = (Resolve-Path -LiteralPath $root).Path
    $tempDirectory = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
    if ((Split-Path -Parent $fixture).TrimEnd('\') -ne $tempDirectory.TrimEnd('\') -or
        (Split-Path -Leaf $fixture) -notmatch '^idom rollout [0-9a-f-]{36}$') {
      throw 'Unexpected fixture directory'
    }
    Remove-Item -LiteralPath $fixture -Recurse -Force
  }
}
exit 0
