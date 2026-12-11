param([Parameter(Mandatory)][string]$App)
$ErrorActionPreference = 'Stop'
$id = [guid]::NewGuid().ToString('N')
$session = Join-Path ([IO.Path]::GetTempPath()) ('nextbrowser-setup-' + $id)
[void][IO.Directory]::CreateDirectory($session)
try {
    [IO.File]::WriteAllText((Join-Path $session 'options.json'), '{"runtimes":["clawbrowser"],"diagnostics":false}')
    $env:NEXTBROWSER_SETUP_ARCHIVE = Join-Path $PSScriptRoot 'clawbrowser-win-amd64.zip'
    $worker = Start-Process -FilePath $App -WorkingDirectory (Split-Path -Parent $App) -ArgumentList ("--windows-setup=" + $id) -WindowStyle Hidden -PassThru -Wait
    exit $worker.ExitCode
} finally {
    [IO.Directory]::Delete($session, $true)
}
