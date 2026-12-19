param([switch]$WholeMachine)
$ErrorActionPreference = 'Stop'
$appRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $appRoot
$binary = Get-ChildItem -LiteralPath (Join-Path $appRoot 'src-tauri/target/debug/deps') -Filter 'toolknit_desktop_lib-*.exe' |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (!$binary) { throw 'Run cargo test --manifest-path src-tauri/Cargo.toml --lib --no-run first.' }
$testTemp = Join-Path $appRoot 'tmp/test-runs'
New-Item -ItemType Directory -Force -Path $testTemp | Out-Null
$fixtureRoot = Join-Path $testTemp ('ToolKnit-search-special-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixtureRoot | Out-Null
Copy-Item -LiteralPath $binary.FullName -Destination (Join-Path $fixtureRoot 'search-tests.exe')
$serviceScript = @'
$ErrorActionPreference='Continue'
Set-Location -LiteralPath $PSScriptRoot
$env:TOOLKNIT_TEST_NTFS_SERVICE='1'
& ./search-tests.exe --exact native_runtime::file_search::accelerator::integration_tests::installed_service_scans_catches_up_and_stops --ignored --nocapture --test-threads=1 *> service.log
exit $LASTEXITCODE
'@
$servicePath = Join-Path $fixtureRoot 'service.ps1'
Set-Content -LiteralPath $servicePath -Value $serviceScript -Encoding UTF8
$target = Join-Path $appRoot 'tmp/search-special'
New-Item -ItemType Directory -Force -Path $target | Out-Null
& (Join-Path $PSScriptRoot 'lib/run-restricted-test.ps1') -Script $servicePath
$serviceExit = $LASTEXITCODE
Copy-Item -LiteralPath (Join-Path $fixtureRoot 'service.log') -Destination $target
$wholeExit = $null
if ($WholeMachine -and $serviceExit -eq 0) {
  $wholeScript = $serviceScript.Replace('accelerator::integration_tests::installed_service_scans_catches_up_and_stops', 'automatic_tests::automatic_discovery_indexes_local_volumes_and_resumes').Replace('service.log', 'whole-machine.log')
  $wholePath = Join-Path $fixtureRoot 'whole-machine.ps1'
  Set-Content -LiteralPath $wholePath -Value $wholeScript -Encoding UTF8
  & (Join-Path $PSScriptRoot 'lib/run-restricted-test.ps1') -Script $wholePath
  $wholeExit = $LASTEXITCODE
  Copy-Item -LiteralPath (Join-Path $fixtureRoot 'whole-machine.log') -Destination $target
}
@{ measuredAt=[DateTime]::UtcNow.ToString('o'); context='same account, filtered non-elevated medium-integrity token'; serviceExit=$serviceExit; wholeMachineExit=$wholeExit; remoteSmb='not tested' } |
  ConvertTo-Json | Set-Content -LiteralPath (Join-Path $target 'report.json') -Encoding UTF8
$resolvedFixture = (Resolve-Path -LiteralPath $fixtureRoot).Path
$resolvedTemp = (Resolve-Path -LiteralPath $testTemp).Path.TrimEnd('\') + '\'
if (!$resolvedFixture.StartsWith($resolvedTemp, [StringComparison]::OrdinalIgnoreCase) -or
    !(Split-Path -Leaf $resolvedFixture).StartsWith('ToolKnit-search-special-')) { throw 'Unexpected test cleanup path' }
Remove-Item -LiteralPath $resolvedFixture -Recurse -Force
if ($serviceExit -ne 0 -or ($null -ne $wholeExit -and $wholeExit -ne 0)) { exit 1 }
Write-Output "File search acceptance passed. Evidence: $target"
