param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$AppFile,
      [Parameter(Mandatory)][string]$AppFolder, [Parameter(Mandatory)][string]$RegistryKey,
      [ValidateSet('new','user','machine')][string]$InstallScope='new', [string]$ExistingDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore
$window = [Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-setup.xaml')))
$ui = @{}
foreach ($name in 'Watermark','Mark','Language','MinimizeButton','CloseButton','Heading','Options','ChooseLabel','camoufox','dasbrowser','Consent','DriveLabel','DriveSpace','Drives','Location','LocationPath','AllUsers','Results','Description','Checks','Progress','Primary','Secondary','Status') {
    $ui[$name] = $window.FindName($name)
}
$logo = [xml][IO.File]::ReadAllText((Join-Path $PSScriptRoot 'nextbrowser-logo.svg'))
$shape = [Windows.Media.Geometry]::Parse($logo.SelectSingleNode("//*[local-name()='path']").GetAttribute('d'))
$ui.Mark.Data = $ui.Watermark.Data = $shape
# Clip the blurred wallpaper to the card after WPF measures its localized contents.
$driveCard = $window.FindName('DriveCard')
$driveGlass = $window.FindName('DriveGlass')
$driveGlass.Clip = [Windows.Media.RectangleGeometry]::new([Windows.Rect]::Empty, $driveCard.CornerRadius.TopLeft, $driveCard.CornerRadius.TopLeft)
$driveCard.Add_LayoutUpdated({
    if ($ui.Options.Visibility -ne 'Visible' -or $driveCard.ActualWidth -le 0) { return }
    $origin = $driveCard.TranslatePoint([Windows.Point]::new(0, 0), $driveGlass)
    $bounds = [Windows.Rect]::new($origin, $driveCard.RenderSize)
    if ($driveGlass.Clip.Rect -ne $bounds) { $driveGlass.Clip.Rect = $bounds }
})
$ru = if ($env:NEXTBROWSER_SETUP_LANGUAGE) { $env:NEXTBROWSER_SETUP_LANGUAGE -eq 'ru' } else { (Get-UICulture).TwoLetterISOLanguageName -eq 'ru' }
$phase = 'account'
$installed = $false
$exitCode = 1
$optionalBrowsers = @('camoufox','dasbrowser')
$names = @{clawbrowser='Clawbrowser'; camoufox='Camoufox'; dasbrowser='DasBrowser'}
$retryIds = @()
$registry = 'HKCU:\' + $RegistryKey
$folders = @{
    user = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Programs\' + $AppFolder)
    machine = Join-Path $env:ProgramW6432 $AppFolder
}
$scope = if ($InstallScope -eq 'machine') { 'machine' } else { 'user' }
$pending = Get-ItemProperty -LiteralPath $registry -ErrorAction SilentlyContinue
if ($InstallScope -ne 'new') {
    $folders[$scope] = $ExistingDirectory
    $ui.AllUsers.IsChecked = $InstallScope -eq 'machine'
    if ($null -ne $pending.SetupRuntimes) {
        foreach ($job in $optionalBrowsers) { $ui[$job].IsChecked = $job -in ($pending.SetupRuntimes -split ',') }
    }
} elseif ($pending.SetupPending -and $pending.SetupDirectory) {
    if ($pending.SetupScope -eq 'machine') { $scope = 'machine'; $ui.AllUsers.IsChecked = $true }
    $folders[$scope] = $pending.SetupDirectory
}
$profileDirectory = if ($env:NEXTBROWSER_DEV_DATA_ROOT) { Join-Path $env:NEXTBROWSER_DEV_DATA_ROOT 'app' } else { Join-Path $env:APPDATA $AppFolder }
$consentState = Join-Path $profileDirectory 'client-errors/state.json'
$ui.Consent.IsChecked = $InstallScope -eq 'new'
if ([IO.File]::Exists($consentState)) {
    try {
        $saved = [IO.File]::ReadAllText($consentState) | ConvertFrom-Json
        if ($saved.enabled -is [bool]) { $ui.Consent.IsChecked = $saved.enabled }
    } catch { } # A corrupt preferences file has no usable choice.
}
$initialConsent = $ui.Consent.IsChecked
$id = [guid]::NewGuid().ToString('N')
$session = Join-Path ([IO.Path]::GetTempPath()) ('nextbrowser-setup-' + $id)
$env:NEXTBROWSER_SETUP_ARCHIVE = Join-Path $PSScriptRoot 'clawbrowser-win-amd64.zip'
$utf8 = New-Object Text.UTF8Encoding($false)
function L([string]$english, [string]$russian) { if ($script:ru) { $russian } else { $english } }
$driveFolders = @{user=@{}; machine=@{}}
$freeSpace = @{}
$syncingDrive = $false
function Get-SelectedBrowsers {
    'clawbrowser'
    $optionalBrowsers | Where-Object { $ui[$_].IsChecked }
}
function Get-SetupPath([string]$text) {
    $path = $text.Trim().Replace('/', '\')
    if ($path -notmatch '^(?:[A-Za-z]:\\|\\\\[^\\?.][^\\]*\\[^\\]+)' -or $path -match '[<>"|?*\x00-\x1f]' -or
        $path.Substring(2).Contains(':') -or $path -match '(?:^|\\)[^\\]*[. ](?:\\|$)') { return }
    try {
        $full = [IO.Path]::GetFullPath($path)
        $root = [IO.Path]::GetPathRoot($full)
        if ($full.TrimEnd('\') -ne $root.TrimEnd('\') -and [IO.Directory]::Exists($root)) { return $full.TrimEnd('\') }
    } catch { return }
}
function Test-SetupFolder([string]$folder) {
    if (!(Test-Path -LiteralPath $folder)) { return $true }
    if (!(Test-Path -LiteralPath $folder -PathType Container)) { return $false }
    if ($scope -eq $InstallScope -and $folder -eq $ExistingDirectory) { return $true }
    return $null -eq (Get-ChildItem -LiteralPath $folder -Force -ErrorAction Stop | Select-Object -First 1)
}
function Sync-Drive([string]$path) {
    $root = if ($path -match '^([A-Za-z]):[\\/]') { $Matches[1].ToUpperInvariant() + ':\' }
    if ($ui.Drives.SelectedItem.Tag -ne $root) {
        $script:syncingDrive = $true
        try { $ui.Drives.SelectedValue = $root } finally { $script:syncingDrive = $false }
    }
    $ui.DriveSpace.Text = if ($root -and $freeSpace.ContainsKey($root)) {
        (L '{0:N0} GB free' 'Свободно {0:N0} ГБ') -f $freeSpace[$root]
    } else { '' }
}
function Set-SetupHint($owner, [string]$text, [switch]$Below) {
    $hint = New-Object Windows.Controls.ToolTip
    $hint.Style = $window.FindResource('SetupHint')
    $hint.Content = $text
    $hint.Placement = if ($Below) { 'Bottom' } else { 'Top' }
    $hint.PlacementTarget = $owner
    [Windows.Controls.ToolTipService]::SetInitialShowDelay($owner, 180)
    [Windows.Automation.AutomationProperties]::SetHelpText($owner, $text)
    $owner.ToolTip = $hint
}
function Set-WindowLabels {
    $ui.Language.Content = L 'Русский' 'English'
    Set-SetupHint $ui.MinimizeButton (L 'Minimize' 'Свернуть') -Below
    Set-SetupHint $ui.CloseButton (L 'Close' 'Закрыть') -Below
    [Windows.Automation.AutomationProperties]::SetName($ui.MinimizeButton, $ui.MinimizeButton.ToolTip.Content)
    [Windows.Automation.AutomationProperties]::SetName($ui.CloseButton, $ui.CloseButton.ToolTip.Content)
}
. (Join-Path $PSScriptRoot 'windows-setup-account.ps1')
function Show-Options {
    if (!$script:setupAccountKey) { return }
    $script:phase = 'options'
    $ui.Heading.Text = L 'Install Nextbrowser' 'Установка Nextbrowser'
    $ui.ChooseLabel.Text = L 'Additional browsers' 'Дополнительные браузеры'
    Set-SetupHint $ui.camoufox (L 'A Firefox-based browser for profiles that need the Gecko engine. Downloaded separately.' 'Браузер на базе Firefox для профилей, которым нужен движок Gecko. Скачивается отдельно.')
    Set-SetupHint $ui.dasbrowser (L 'An alternative Chromium browser for Nextbrowser profiles. Downloaded separately.' 'Альтернативный браузер на базе Chromium для профилей Nextbrowser. Скачивается отдельно.')
    $ui.Consent.Content = L 'Send diagnostic reports' 'Отправлять отчёты об ошибках'
    Set-SetupHint $ui.Consent (L 'Send technical error reports to Nextbrowser. You can change this in Settings.' 'Отправлять в Nextbrowser отчёты об ошибках. Выбор можно изменить в настройках.')
    $ui.AllUsers.Content = L 'Install for all Windows users' 'Установить для всех пользователей Windows'
    $ui.DriveLabel.Text = L 'Install drive' 'Диск установки'
    [Windows.Automation.AutomationProperties]::SetName($ui.Drives, $ui.DriveLabel.Text)
    $ui.Location.Content = L 'Browse…' 'Обзор…'
    [Windows.Automation.AutomationProperties]::SetName($ui.LocationPath, (L 'Installation folder' 'Папка установки'))
    $ui.LocationPath.Text = $folders[$scope]
    Sync-Drive $folders[$scope]
    Set-WindowLabels
    $ui.Primary.Content = L 'Install' 'Установить'
    $ui.Primary.IsEnabled = $true
    $ui.Language.Visibility = 'Visible'
    $ui.Secondary.Visibility = $ui.Results.Visibility = 'Collapsed'
    $ui.Options.Visibility = 'Visible'
    $ui.Location.IsEnabled = $ui.LocationPath.IsEnabled = $ui.Drives.IsEnabled = $ui.AllUsers.IsEnabled = !$script:installed
    $ui.Progress.Visibility = 'Visible'
    $ui.Progress.IsIndeterminate = $false
    $ui.Progress.Value = 0
    $ui.Status.Text = ''
}
function Show-Work([string]$heading, [string]$detail) {
    $ui.Options.Visibility = $ui.Language.Visibility = $ui.Secondary.Visibility = 'Collapsed'
    $ui.Results.Visibility = 'Visible'
    $ui.Primary.IsEnabled = $false
    $ui.Heading.Text = $heading
    $ui.Description.Text = $detail
}
function Show-Checks($checks) {
    $ui.Checks.Children.Clear()
    foreach ($check in $checks) {
        $line = New-Object Windows.Controls.TextBlock
        $line.TextWrapping = 'Wrap'
        $line.Margin = '0,4,0,4'
        if ($check.ok) {
            $line.Text = $names[$check.id] + '   ·   ' + (L 'Test page opened' 'Тестовая страница открылась')
            $line.Foreground = '#A5E5BE'
        } else {
            $reason = if ($check.phase -eq 'test') { L 'Could not open the test page' 'Не удалось открыть тестовую страницу' } else { L 'Installation failed' 'Не удалось установить' }
            $line.Text = $names[$check.id] + '   ·   ' + $reason
            Set-SetupHint $line $check.message
            $line.Foreground = '#FFADA7'
        }
        [void]$ui.Checks.Children.Add($line)
    }
}
function Show-Failure([string]$message) {
    $timer.Stop()
    $script:phase = 'failed'
    $ui.CloseButton.IsEnabled = $true
    Show-Work (L 'Setup needs attention' 'Не удалось завершить установку') $message
    $ui.Progress.IsIndeterminate = $false
    $ui.Primary.Content = L 'Retry' 'Повторить'
    $ui.Primary.IsEnabled = $true
    $ui.Secondary.Content = L 'Components' 'Компоненты'
    $ui.Secondary.Visibility = 'Visible'
    $ui.Status.Text = ''
}
function Start-Worker {
    $chosen = @(Get-SelectedBrowsers)
    $consent = $ui.Consent.IsChecked
    if ($InstallScope -ne 'new' -and $consent -eq $initialConsent) { $consent = $null }
    $opts = @{runtimes=$chosen; diagnostics=$consent; retry=$script:retryIds; connectAccount=[bool]$script:setupAccountKey}
    [IO.File]::WriteAllText((Join-Path $session 'options.json'), ($opts | ConvertTo-Json -Compress), $utf8)
    $statusFile = Join-Path $session 'status.json'
    if ([IO.File]::Exists($statusFile)) { [IO.File]::Delete($statusFile) }
    $script:phase = 'worker'
    $location = $folders[$scope]
    if ($opts.connectAccount) {
        Add-Type -AssemblyName System.Security
        $sealed = [Security.Cryptography.ProtectedData]::Protect($utf8.GetBytes($script:setupAccountKey), $null, 'CurrentUser')
        [IO.File]::WriteAllBytes((Join-Path $session 'account.bin'), $sealed)
    }
    $script:child = Start-Process -FilePath (Join-Path $location $AppFile) -WorkingDirectory $location -ArgumentList ("--windows-setup=" + $id) -WindowStyle Hidden -PassThru
}
function Start-Setup {
    try {
        $location = Get-SetupPath $folders[$scope]
        if (!$script:installed) {
            if (!$location) {
                $ui.Status.Text = L 'Enter a full folder path on an available drive.' 'Укажите полный путь к папке на доступном диске.'
                return
            }
            if (!(Test-SetupFolder $location)) {
                $ui.Status.Text = L 'Choose an empty installation folder.' 'Выберите пустую папку для установки.'
                return
            }
            $folders[$scope] = $location
        }
        $ui.CloseButton.IsEnabled = $false
        [void][IO.Directory]::CreateDirectory($session)
        Show-Work (L 'Installing Nextbrowser' 'Установка Nextbrowser') (L 'Unpacking the application…' 'Распаковываем приложение…')
        $ui.Checks.Children.Clear()
        $ui.Progress.IsIndeterminate = $true
        $ui.Status.Text = ''
        if ($script:installed) { Start-Worker }
        else {
            $targetExe = Join-Path $location $AppFile
            if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($AppFile)) -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $targetExe }) {
                throw (L 'Close Nextbrowser and retry.' 'Закройте Nextbrowser и повторите установку.')
            }
            if (!(Test-Path -LiteralPath $registry)) { [void](New-Item -Path $registry) }
            Set-ItemProperty -LiteralPath $registry -Name SetupPending -Value 1
            Set-ItemProperty -LiteralPath $registry -Name SetupDirectory -Value $location
            Set-ItemProperty -LiteralPath $registry -Name SetupScope -Value $scope
            $script:phase = 'copy'
            # NSIS requires /D to be the last argument, with spaces unquoted.
            $flag = if ($scope -eq 'machine') { '/allusers' } else { '/currentuser' }
            $launch = @{ FilePath = $Installer; ArgumentList = "/S $flag --setup-from-wizard /D=$location"; PassThru = $true }
            if ($scope -eq 'machine') { $launch.Verb = 'RunAs' }
            $script:child = Start-Process @launch -WindowStyle Hidden
        }
        $timer.Start()
    } catch { Show-Failure $_.Exception.Message }
}
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(350)
$timer.Add_Tick({
    try {
        if ($script:phase -eq 'copy') {
            if (!$script:child.HasExited) { return }
            if ($script:child.ExitCode -ne 0 -or !(Test-Path -LiteralPath (Join-Path $folders[$scope] $AppFile))) {
                throw (L 'Application installation failed.' 'Не удалось установить приложение.')
            }
            $script:installed = $true
            Start-Worker
        }
        $ended = $script:child.HasExited
        $s = $null
        $file = Join-Path $session 'status.json'
        if ([IO.File]::Exists($file)) {
            try { $s = [IO.File]::ReadAllText($file) | ConvertFrom-Json } catch { if (!$ended) { return } }
        }
        if ($s.stage -eq 'install') {
            $ui.Description.Text = (L 'Preparing ' 'Подготавливаем ') + $names[$s.id] + '…'
            $ui.Status.Text = "$($s.index + 1) / $($s.count)"
            $ui.Progress.IsIndeterminate = $null -eq $s.percent
            if ($null -ne $s.percent) { $ui.Progress.Value = ($s.index * 100 + $s.percent) / $s.count }
        } elseif ($s.stage -eq 'test') {
            Show-Work (L 'Browser check' 'Проверка браузеров') ((L 'Opening a test page in ' 'Открываем тестовую страницу в ') + $names[$s.id] + '…')
            Show-Checks $s.checks
            $ui.Status.Text = ''
            $ui.Progress.IsIndeterminate = $true
        }
        if (!$ended) { return }
        $timer.Stop()
        Show-Checks $s.checks
        if ($s.stage -ne 'done' -or $script:child.ExitCode -ne 0) {
            $script:retryIds = @($s.checks | Where-Object { $_ -and !$_.ok } | ForEach-Object { $_.id })
            $message = if ($s.message) { $s.message } elseif (!$s) { L 'Close Nextbrowser and retry.' 'Закройте Nextbrowser и повторите установку.' } else { L 'Review the results below.' 'Проверьте результат ниже.' }
            Show-Failure $message
            return
        }
        if (!(Test-Path -LiteralPath $registry)) { [void](New-Item -Path $registry) }
        Remove-ItemProperty -LiteralPath $registry -Name SetupPending,SetupDirectory,SetupScope -ErrorAction SilentlyContinue
        Set-ItemProperty -LiteralPath $registry -Name SetupRuntimes -Value ((Get-SelectedBrowsers) -join ',')
        $script:phase = 'done'
        $ui.CloseButton.IsEnabled = $true
        $script:exitCode = 0
        $script:setupAccountKey = $null
        Show-Work (L 'Nextbrowser is ready' 'Nextbrowser готов') (L 'Installation and browser checks are complete.' 'Установка и проверка браузеров завершены.')
        $ui.Progress.IsIndeterminate = $false
        $ui.Progress.Value = 100
        $ui.Status.Text = ''
        $ui.Primary.Content = L 'Open Nextbrowser' 'Открыть Nextbrowser'
        $ui.Primary.IsEnabled = $true
        $ui.Secondary.Content = L 'Later' 'Позже'
        $ui.Secondary.Visibility = 'Visible'
    } catch { Show-Failure $_.Exception.Message }
})
$ui.Primary.Add_Click({
    if ($script:phase -eq 'account') { Start-AccountSignIn }
    elseif ($script:phase -eq 'done') {
        $location = $folders[$scope]
        Start-Process -FilePath (Join-Path $location $AppFile) -WorkingDirectory $location
        $window.Close()
    } else { Start-Setup }
})
$ui.Secondary.Add_Click({
    if ($script:phase -eq 'done') { $window.Close() }
    elseif ($script:phase -eq 'failed') { Show-Options }
})
$ui.Language.Add_Click({ $script:ru = !$script:ru; if ($script:phase -eq 'account') { Show-Account } else { Show-Options } })
$ui.MinimizeButton.Add_Click({ $window.WindowState = 'Minimized' })
$ui.CloseButton.Add_Click({ $window.Close() })
foreach ($drive in [IO.DriveInfo]::GetDrives()) {
    if ($drive.DriveType -in 'Fixed','Removable','Network','Ram' -and $drive.IsReady) {
        $item = New-Object Windows.Controls.ListBoxItem
        $item.Tag = $drive.Name
        $item.Content = $drive.Name.TrimEnd('\')
        try { $freeSpace[$drive.Name] = $drive.AvailableFreeSpace / 1GB } catch { } # The volume may have been ejected.
        [void]$ui.Drives.Items.Add($item)
    }
}
foreach ($mode in 'user','machine') {
    $path = Get-SetupPath $folders[$mode]
    if ($path) { $driveFolders[$mode][[IO.Path]::GetPathRoot($path)] = $path }
}
$ui.LocationPath.Add_TextChanged({
    $path = $ui.LocationPath.Text
    $folders[$scope] = $path
    Sync-Drive $path
    $ui.Status.Text = ''
})
$ui.Drives.Add_SelectionChanged({
    $root = $ui.Drives.SelectedItem.Tag
    if ($script:syncingDrive -or !$root) { return }
    $previous = Get-SetupPath $folders[$scope]
    if ($previous) { $driveFolders[$scope][[IO.Path]::GetPathRoot($previous)] = $previous }
    $target = $driveFolders[$scope][$root]
    if (!$target) { $target = Join-Path $root $AppFolder }
    $ui.LocationPath.Text = $target
})
$ui.Location.Add_Click({
    try {
        if (!('SetupFolderPicker' -as [type])) {
            # NSIS also contains a native System.dll; compile from the CLR directory.
            $framework = [Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
            $previousDirectory = [Environment]::CurrentDirectory
            Push-Location -LiteralPath $framework
            try {
                [Environment]::CurrentDirectory = $framework
                Add-Type -Path (Join-Path $PSScriptRoot 'SetupFolderPicker.cs')
            } finally { Pop-Location; [Environment]::CurrentDirectory = $previousDirectory }
        }
        $start = Get-SetupPath $folders[$scope]
        while ($start -and ![IO.Directory]::Exists($start)) { $start = [IO.Path]::GetDirectoryName($start) }
        $owner = ([Windows.Interop.WindowInteropHelper]::new($window)).Handle
        $selected = [SetupFolderPicker]::Choose($owner, $start, (L 'Choose an installation folder' 'Выберите папку установки'))
        if ($selected) {
            $ui.LocationPath.Text = $selected
            $ui.LocationPath.Focus() | Out-Null
        }
    } catch { $ui.Status.Text = $_.Exception.Message }
})
$ui.AllUsers.Add_Checked({ $script:scope = 'machine'; Show-Options })
$ui.AllUsers.Add_Unchecked({ $script:scope = 'user'; Show-Options })
$window.Add_Closing({ param($sender,$e) if ($script:phase -in 'copy','worker') { $e.Cancel = $true } })
$window.Add_Closed({ Stop-AccountSignIn; $accountHttp.Dispose(); $script:setupAccountKey = $null })
Show-Account
[void]$window.ShowDialog()
if ([IO.Directory]::Exists($session)) { [IO.Directory]::Delete($session, $true) }
exit $script:exitCode
