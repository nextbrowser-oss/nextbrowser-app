param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$AppFile,
      [Parameter(Mandatory)][string]$AppFolder, [Parameter(Mandatory)][string]$RegistryKey,
      [ValidateSet('new','user','machine')][string]$InstallScope='new', [string]$ExistingDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore
$window = [Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-setup.xaml')))
$ui = @{}
foreach ($name in 'Watermark','Mark','Help','EmailSupport','EmailSupportLabel','EmailAddress','DiscordSupport','DiscordAddress','Language','LanguageLabel','MinimizeButton','CloseButton','Heading','Options','ChooseLabel','camoufox','dasbrowser','Consent','DriveLabel','DriveSpace','Drives','Location','LocationPath','AllUsers','Results','Description','Checks','Progress','Primary','Secondary','Status') {
    $ui[$name] = $window.FindName($name)
}
$logo = [xml][IO.File]::ReadAllText((Join-Path $PSScriptRoot 'nextbrowser-logo.svg'))
foreach ($name in 'Survey','SurveyChoices','SurveyAnswer','OtherField','OtherHint') { $ui[$name] = $window.FindName($name) }
$shape = [Windows.Media.Geometry]::Parse($logo.SelectSingleNode("//*[local-name()='path']").GetAttribute('d'))
$ui.Mark.Data = $ui.Watermark.Data = $shape
# Reuse the blurred wallpaper under the visible glass surface.
$driveCard = $window.FindName('DriveCard')
$glass = $window.FindName('BackdropGlass')
$glass.Clip = [Windows.Media.RectangleGeometry]::new([Windows.Rect]::Empty, 10, 10)
$window.Add_LayoutUpdated({
    $surface = if ($driveCard.IsVisible) { $driveCard } elseif ($ui.OtherField.IsVisible) { $ui.OtherField }
    $bounds = [Windows.Rect]::Empty
    if ($surface -and $surface.ActualWidth -gt 0) {
        $origin = $surface.TranslatePoint([Windows.Point]::new(0, 0), $glass)
        $bounds = [Windows.Rect]::new($origin, $surface.RenderSize)
    }
    if ($glass.Clip.Rect -ne $bounds) { $glass.Clip.Rect = $bounds }
})
$namesFile = Join-Path $PSScriptRoot 'language-names.json'
if (![IO.File]::Exists($namesFile)) { $namesFile = Join-Path $PSScriptRoot '../src/shared/lib/i18n/language-names.json' }
$languageNames = [IO.File]::ReadAllText($namesFile) | ConvertFrom-Json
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
$savedConsent = $null
if ([IO.File]::Exists($consentState)) {
    try {
        $saved = [IO.File]::ReadAllText($consentState) | ConvertFrom-Json
        if ($saved.enabled -is [bool]) { $savedConsent = $saved.enabled }
    } catch { } # A corrupt preferences file has no usable choice.
}
$ui.Consent.IsChecked = $savedConsent -ne $false
$id = [guid]::NewGuid().ToString('N')
$session = Join-Path ([IO.Path]::GetTempPath()) ('nextbrowser-setup-' + $id)
$env:NEXTBROWSER_SETUP_ARCHIVE = Join-Path $PSScriptRoot 'clawbrowser-win-amd64.zip'
$utf8 = New-Object Text.UTF8Encoding($false)
function Set-SetupLanguage([string]$locale) {
    $code = ($locale.Trim().ToLowerInvariant() -split '[-_]')[0]
    if (!$code -or !$languageNames.PSObject.Properties[$code]) { $code = 'en' }
    $script:setupLanguage = $code
    $script:messages = if ($code -ne 'en') {
        [IO.File]::ReadAllText((Join-Path $PSScriptRoot "windows-setup-locales/$code.json")) | ConvertFrom-Json
    }
    $tag = if ($code -eq 'zh') { 'zh-CN' } else { $code }
    $script:setupCulture = [Globalization.CultureInfo]::GetCultureInfo($tag)
    $window.Language = [Windows.Markup.XmlLanguage]::GetLanguage($tag)
    foreach ($item in $ui.Language.ContextMenu.Items) { $item.IsChecked = $item.Tag -eq $code }
}
function L([string]$source) {
    if ($source -and $messages) {
        $entry = $messages.PSObject.Properties[$source]
        if ($entry) { return $entry.Value }
    }
    return $source
}
function Set-OptionStatus([string]$source) {
    $ui.Status.Tag = $source
    $ui.Status.Text = L $source
}
function Show-DiagnosticsConfirmation {
    $content = $window.FindResource('DiagnosticsConfirmation').LoadContent()
    $content.DataContext = [pscustomobject]@{
        Title = L 'Are you sure?'
        Description = L 'We use error reports to find and fix bugs. We do not send these reports from the app to third parties.'
        Mission = L 'Our mission is to make Nextbrowser better for you.'
        ConfirmLabel = L 'Yes, stop sending data'
        CloseLabel = L 'Close'
    }
    $dialog = [Windows.Window]::new()
    $dialog.Owner = $window
    $dialog.Title = $content.DataContext.Title
    $dialog.Language = $window.Language
    $dialog.FontFamily = $window.FontFamily
    $dialog.FontSize = $window.FontSize
    $dialog.WindowStartupLocation = 'CenterOwner'
    $dialog.WindowStyle = 'None'
    $dialog.ResizeMode = 'NoResize'
    $dialog.AllowsTransparency = $true
    $dialog.Background = 'Transparent'
    $dialog.ShowInTaskbar = $false
    $dialog.Width = 424
    $dialog.SizeToContent = 'Height'
    $dialog.Content = $content
    $content.FindName('Confirm').Add_Click({
        param($sender, $event)
        [Windows.Window]::GetWindow($sender).DialogResult = $true
    })
    $opacity = $window.Content.Opacity
    $window.Content.Opacity = 0.45
    try { return $dialog.ShowDialog() }
    finally { $window.Content.Opacity = $opacity }
}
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
        [string]::Format($setupCulture, (L '{0:N0} GB free'), $freeSpace[$root])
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
    $window.Title = L 'Nextbrowser Setup'
    $ui.Help.Content = L 'Need help?'
    $ui.EmailSupportLabel.Text = L 'Email support'
    [Windows.Automation.AutomationProperties]::SetName($ui.EmailSupport, "$($ui.EmailSupportLabel.Text) · $($ui.EmailAddress.Text)")
    [Windows.Automation.AutomationProperties]::SetName($ui.DiscordSupport, 'Discord · Nextbrowser')
    $ui.LanguageLabel.Text = $languageNames.$setupLanguage
    $languageHint = L 'Interface language'
    Set-SetupHint $ui.Language $languageHint -Below
    [Windows.Automation.AutomationProperties]::SetName($ui.Language, "$languageHint · $($ui.LanguageLabel.Text)")
    Set-SetupHint $ui.MinimizeButton (L 'Minimize') -Below
    Set-SetupHint $ui.CloseButton (L 'Close') -Below
    [Windows.Automation.AutomationProperties]::SetName($ui.MinimizeButton, $ui.MinimizeButton.ToolTip.Content)
    [Windows.Automation.AutomationProperties]::SetName($ui.CloseButton, $ui.CloseButton.ToolTip.Content)
}
. (Join-Path $PSScriptRoot 'windows-setup-account.ps1')
function Show-Options {
    if (!$script:setupAccountKey) { return }
    $script:phase = 'options'
    $ui.Heading.Text = L 'Install Nextbrowser'
    $ui.ChooseLabel.Text = L 'Additional browsers'
    Set-SetupHint $ui.camoufox (L 'A Firefox-based browser for profiles that need the Gecko engine. Downloaded separately.')
    Set-SetupHint $ui.dasbrowser (L 'An alternative Chromium browser for Nextbrowser profiles. Downloaded separately.')
    $ui.Consent.Content = L 'Send diagnostic reports'
    Set-SetupHint $ui.Consent (L 'Send technical error reports to Nextbrowser. You can change this in Settings.')
    $ui.AllUsers.Content = L 'Install for all Windows users'
    $ui.DriveLabel.Text = L 'Install drive'
    [Windows.Automation.AutomationProperties]::SetName($ui.Drives, $ui.DriveLabel.Text)
    $ui.Location.Content = L 'Browse…'
    [Windows.Automation.AutomationProperties]::SetName($ui.LocationPath, (L 'Installation folder'))
    $ui.LocationPath.Text = $folders[$scope]
    Sync-Drive $folders[$scope]
    Set-WindowLabels
    $ui.Primary.Content = L 'Install'
    $ui.Primary.IsEnabled = $true
    $ui.Language.Visibility = 'Visible'
    $ui.Secondary.Visibility = $ui.Results.Visibility = 'Collapsed'
    $ui.Options.Visibility = 'Visible'
    $ui.Location.IsEnabled = $ui.LocationPath.IsEnabled = $ui.Drives.IsEnabled = $ui.AllUsers.IsEnabled = !$script:installed
    $ui.Progress.Visibility = 'Visible'
    $ui.Progress.IsIndeterminate = $false
    $ui.Progress.Value = 0
    Set-OptionStatus ''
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
            $line.Text = $names[$check.id] + '   ·   ' + (L 'Test page opened')
            $line.Foreground = '#A5E5BE'
        } else {
            $reason = if ($check.phase -eq 'test') { L 'Could not open the test page' } else { L 'Installation failed' }
            $line.Text = $names[$check.id] + '   ·   ' + $reason
            Set-SetupHint $line (L $check.message)
            $line.Foreground = '#FFADA7'
        }
        [void]$ui.Checks.Children.Add($line)
    }
}
function Show-Failure([string]$message) {
    $timer.Stop()
    $script:phase = 'failed'
    $ui.CloseButton.IsEnabled = $true
    Show-Work (L 'Setup needs attention') $message
    $ui.Progress.IsIndeterminate = $false
    $ui.Primary.Content = L 'Retry'
    $ui.Primary.IsEnabled = $true
    $ui.Secondary.Content = L 'Components'
    $ui.Secondary.Visibility = 'Visible'
    $ui.Status.Text = ''
}
function Start-Worker {
    $chosen = @(Get-SelectedBrowsers)
    $consent = $ui.Consent.IsChecked
    if ($null -ne $savedConsent -and $consent -eq $savedConsent) { $consent = $null }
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
                Set-OptionStatus 'Enter a full folder path on an available drive.'
                return
            }
            if (!(Test-SetupFolder $location)) {
                Set-OptionStatus 'Choose an empty installation folder.'
                return
            }
            $folders[$scope] = $location
        }
        $ui.CloseButton.IsEnabled = $false
        [void][IO.Directory]::CreateDirectory($session)
        Show-Work (L 'Installing Nextbrowser') (L 'Unpacking the application…')
        $ui.Checks.Children.Clear()
        $ui.Progress.IsIndeterminate = $true
        $ui.Status.Text = ''
        if ($script:installed) { Start-Worker }
        else {
            $targetExe = Join-Path $location $AppFile
            if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($AppFile)) -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $targetExe }) {
                throw (L 'Close Nextbrowser and retry.')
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
function Get-SurveyAnswer {
    foreach ($choice in $ui.SurveyChoices.Children) {
        if (!$choice.IsChecked) { continue }
        if ($choice.Tag -ne 'Other') { return $choice.Tag }
        $detail = $ui.SurveyAnswer.Text.Trim()
        if ($detail -and $detail -notmatch '\p{Cc}') { return "Other: $detail" }
    }
}
function Show-InstallerSurvey {
    $script:phase = 'survey'
    $ui.Heading.Text = L 'How did you hear about us?'
    foreach ($choice in $ui.SurveyChoices.Children) { $choice.Content = L $choice.Tag }
    $ui.OtherHint.Text = L 'Enter your source'
    [Windows.Automation.AutomationProperties]::SetName($ui.SurveyAnswer, $ui.OtherHint.Text)
    $ui.Results.Visibility = $ui.Options.Visibility = $ui.Secondary.Visibility = $ui.Progress.Visibility = 'Collapsed'
    $ui.Survey.Visibility = 'Visible'
    $ui.Primary.Content = L 'Continue'
    $ui.CloseButton.IsEnabled = $true
    $ui.Status.Text = ''
    $ui.Primary.IsEnabled = [bool](Get-SurveyAnswer)
}
function Show-SetupComplete {
    $script:phase = 'done'
    $script:exitCode = 0
    $script:setupAccountKey = $null
    $ui.Survey.Visibility = 'Collapsed'
    Show-Work (L 'Nextbrowser is ready') (L 'Installation and browser checks are complete.')
    $ui.Progress.IsIndeterminate = $false
    $ui.Progress.Value = 100
    $ui.Progress.Visibility = 'Visible'
    $ui.Primary.Content = L 'Open Nextbrowser'
    $ui.Secondary.Content = L 'Later'
    $ui.Secondary.Visibility = 'Visible'
    $ui.Primary.IsEnabled = $ui.CloseButton.IsEnabled = $true
    $ui.Status.Text = ''
}
function Show-SurveyRetry {
    $script:phase = 'survey'
    $ui.Survey.IsEnabled = $ui.Primary.IsEnabled = $ui.CloseButton.IsEnabled = $true
    $ui.Status.Text = L 'Could not save your answer. Please try again.'
}
function Submit-InstallerSurvey {
    if ($script:phase -ne 'survey') { return }
    $answer = Get-SurveyAnswer
    if (!$answer) { return }
    $script:phase = 'survey-saving'
    $ui.Survey.IsEnabled = $ui.Primary.IsEnabled = $ui.CloseButton.IsEnabled = $false
    $ui.Status.Text = L 'Saving your answer…'
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Put, "$accountApi/v1/installer-survey")
    try {
        $request.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $script:setupAccountKey)
        $payload = @{discovery_source=$answer} | ConvertTo-Json -Compress
        $request.Content = [Net.Http.StringContent]::new($payload, [Text.Encoding]::UTF8, 'application/json')
        $script:surveyTask = $accountHttp.SendAsync($request)
        $script:surveyMessage = $request
        $timer.Start()
    } catch {
        $request.Dispose()
        Show-SurveyRetry
    }
}
function Complete-SurveyRequest {
    if (!$script:surveyTask.IsCompleted) { return }
    $timer.Stop()
    try {
        $response = $script:surveyTask.GetAwaiter().GetResult()
        try { [void]$response.EnsureSuccessStatusCode() } finally { $response.Dispose() }
    } catch {
        Show-SurveyRetry
        return
    } finally {
        $script:surveyMessage.Dispose()
        $script:surveyTask = $script:surveyMessage = $null
    }
    Show-SetupComplete
}
foreach ($choice in $ui.SurveyChoices.Children) {
    $choice.Add_Checked({
        param($sender, $event)
        $ui.OtherField.Visibility = if ($sender.Tag -eq 'Other') { 'Visible' } else { 'Collapsed' }
        $ui.Status.Text = ''
        $ui.Primary.IsEnabled = [bool](Get-SurveyAnswer)
    })
}
$ui.SurveyAnswer.Add_TextChanged({
    if ($script:phase -eq 'survey') { $ui.Status.Text = ''; $ui.Primary.IsEnabled = [bool](Get-SurveyAnswer) }
})
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(350)
$timer.Add_Tick({
    if ($script:phase -eq 'survey-saving') { Complete-SurveyRequest; return }
    try {
        if ($script:phase -eq 'copy') {
            if (!$script:child.HasExited) { return }
            if ($script:child.ExitCode -ne 0 -or !(Test-Path -LiteralPath (Join-Path $folders[$scope] $AppFile))) {
                throw (L 'Application installation failed.')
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
            $ui.Description.Text = (L 'Preparing {0}…') -f $names[$s.id]
            $ui.Status.Text = "$($s.index + 1) / $($s.count)"
            $ui.Progress.IsIndeterminate = $null -eq $s.percent
            if ($null -ne $s.percent) { $ui.Progress.Value = ($s.index * 100 + $s.percent) / $s.count }
        } elseif ($s.stage -eq 'test') {
            Show-Work (L 'Browser check') ((L 'Opening a test page in {0}…') -f $names[$s.id])
            Show-Checks $s.checks
            $ui.Status.Text = ''
            $ui.Progress.IsIndeterminate = $true
        }
        if (!$ended) { return }
        $timer.Stop()
        Show-Checks $s.checks
        if ($s.stage -ne 'done' -or $script:child.ExitCode -ne 0) {
            $script:retryIds = @($s.checks | Where-Object { $_ -and !$_.ok } | ForEach-Object { $_.id })
            $message = if ($s.message) { L $s.message } elseif (!$s) { L 'Close Nextbrowser and retry.' } else { L 'Review the results below.' }
            Show-Failure $message
            return
        }
        if (!(Test-Path -LiteralPath $registry)) { [void](New-Item -Path $registry) }
        Remove-ItemProperty -LiteralPath $registry -Name SetupPending,SetupDirectory,SetupScope -ErrorAction SilentlyContinue
        Set-ItemProperty -LiteralPath $registry -Name SetupRuntimes -Value ((Get-SelectedBrowsers) -join ',')
        Show-InstallerSurvey
    } catch { Show-Failure $_.Exception.Message }
})
$ui.Primary.Add_Click({
    if ($script:phase -eq 'account') { Start-AccountSignIn }
    elseif ($script:phase -eq 'survey') { Submit-InstallerSurvey }
    elseif ($script:phase -eq 'done') {
        $location = $folders[$scope]
        Start-Process -FilePath (Join-Path $location $AppFile) -WorkingDirectory $location
        $window.Close()
    } elseif ($script:phase -in 'options','failed') { Start-Setup }
})
$ui.Secondary.Add_Click({
    if ($script:phase -eq 'done') { $window.Close() }
    elseif ($script:phase -eq 'failed') { Show-Options }
})
foreach ($language in $languageNames.PSObject.Properties) {
    $item = [Windows.Controls.MenuItem]::new()
    $item.Tag = $language.Name
    $item.Header = $language.Value
    $item.IsCheckable = $true
    $item.Add_Click({
        param($sender, $event)
        Set-SetupLanguage $sender.Tag
        if ($script:phase -eq 'account') { Show-Account }
        elseif ($script:phase -eq 'options') {
            $status = $ui.Status.Tag
            Show-Options
            Set-OptionStatus $status
        }
    })
    [void]$ui.Language.ContextMenu.Items.Add($item)
}
foreach ($button in $ui.Help, $ui.Language) {
    $button.Add_Click({
        param($sender, $event)
        $sender.ContextMenu.PlacementTarget = $sender
        $sender.ContextMenu.IsOpen = $true
    })
}
$ui.EmailAddress.Text = $ui.EmailSupport.Tag -replace '^mailto:', ''
$ui.DiscordAddress.Text = $ui.DiscordSupport.Tag -replace '^https://', ''
foreach ($contact in $ui.EmailSupport, $ui.DiscordSupport) {
    $contact.Add_Click({
        param($sender, $event)
        try { Start-Process -FilePath $sender.Tag }
        catch {
            $address = $sender.Tag -replace '^mailto:', ''
            $notice = (L 'Open this address manually.') + [Environment]::NewLine + $address
            [void][Windows.MessageBox]::Show($window, $notice, $ui.Help.Content, 'OK', 'Information')
        }
    })
}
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
    Set-OptionStatus ''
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
        $selected = [SetupFolderPicker]::Choose($owner, $start, (L 'Choose an installation folder'))
        if ($selected) {
            $ui.LocationPath.Text = $selected
            $ui.LocationPath.Focus() | Out-Null
        }
    } catch { Set-OptionStatus 'Could not open the folder picker. Enter the folder path instead.' }
})
$ui.Consent.Add_Unchecked({
    if ($script:phase -eq 'options' -and !(Show-DiagnosticsConfirmation)) { $ui.Consent.IsChecked = $true }
})
$ui.AllUsers.Add_Checked({ $script:scope = 'machine'; Show-Options })
$ui.AllUsers.Add_Unchecked({ $script:scope = 'user'; Show-Options })
$window.Add_Closing({ param($sender,$e) if ($script:phase -in 'copy','worker','survey-saving') { $e.Cancel = $true } })
$window.Add_Closed({ Stop-AccountSignIn; $accountHttp.Dispose(); $script:setupAccountKey = $null })
$initialLocale = if ($env:NEXTBROWSER_SETUP_LANGUAGE) { $env:NEXTBROWSER_SETUP_LANGUAGE } else { (Get-UICulture).Name }
Set-SetupLanguage $initialLocale
Show-Account
[void]$window.ShowDialog()
if ([IO.Directory]::Exists($session)) { [IO.Directory]::Delete($session, $true) }
exit $script:exitCode
