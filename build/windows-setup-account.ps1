Add-Type -AssemblyName System.Net.Http
$accountHandler = [Net.Http.HttpClientHandler]::new()
$accountHandler.AllowAutoRedirect = $false
$accountHttp = [Net.Http.HttpClient]::new($accountHandler)
$accountHttp.Timeout = [TimeSpan]::FromSeconds(15)
$accountApi = @($env:NEXTBROWSER_DEV_API_BASE_URL, $env:NEXTBROWSER_API_BASE_URL, $env:CLAWBROWSER_API_BASE_URL, 'https://api.nextbrowser.com') |
    Where-Object { $_ } | Select-Object -First 1
$accountApi = $accountApi.TrimEnd('/')
$accountTimer = [Windows.Threading.DispatcherTimer]::new()
$accountTimer.Interval = [TimeSpan]::FromMilliseconds(250)
$setupAccountKey = $null

function Show-Account {
    $script:phase = 'account'
    Set-WindowLabels
    $ui.Heading.Text = L 'Welcome to Nextbrowser'
    $ui.Options.Visibility = $ui.Progress.Visibility = $ui.Secondary.Visibility = 'Collapsed'
    $ui.Results.Visibility = $ui.Language.Visibility = 'Visible'
    $ui.Primary.IsEnabled = $null -ne $script:accountPair -or $null -eq $script:accountRequest
    $ui.Primary.Content = if ($script:accountPair) { L 'Reopen browser' } else { L 'Sign in or create an account' }
    $ui.Description.Text = L 'Sign in or create an account, then choose where to install Nextbrowser.'
    $ui.Status.Text = if ($script:accountPair) { L 'Waiting for confirmation in your browser…' }
        elseif ($script:accountRequest) { L 'Opening sign-in…' } else { L $script:accountError }
}

function Stop-AccountSignIn {
    $accountTimer.Stop()
    $accountHttp.CancelPendingRequests()
    $script:accountRequest = $null
    $script:accountPair = $null
    $script:accountUrl = $null
}

function Show-AccountError([string]$message) {
    Stop-AccountSignIn
    $script:accountError = $message
    Show-Account
}

function Open-AccountPage {
    # As in accountLoginURL in the desktop app, the login page offers registration
    # and returns to the original pairing URL, including its approval code.
    Start-Process -FilePath $script:accountUrl
}

function Start-AccountSignIn {
    try {
        if ($script:accountPair) { Open-AccountPage; return }
        if ($script:accountRequest) { return }
        $script:accountError = $null
        $base = [uri]$accountApi
        if (!$base.IsAbsoluteUri -or ($base.Scheme -ne 'https' -and !($base.Scheme -eq 'http' -and $base.IsLoopback))) { throw 'Invalid API address' }
        $payload = @{display_name='Nextbrowser Desktop'; runtime_name='nextbrowser-desktop'; platform='win32'; metadata=@{app='Nextbrowser'}} | ConvertTo-Json -Compress
        $body = [Net.Http.StringContent]::new($payload, [Text.Encoding]::UTF8, 'application/json')
        $script:accountRequest = $accountHttp.PostAsync("$accountApi/v1/pairing-requests/browser", $body)
        Show-Account
        $accountTimer.Start()
    } catch {
        Show-AccountError 'Could not open sign-in. Try again.'
    }
}

function Update-AccountSignIn {
    if ($script:phase -ne 'account') { return }
    try {
        if ($script:accountPair -and [DateTimeOffset]::UtcNow -ge $script:accountExpiry) {
            Show-AccountError 'Sign-in expired. Start again.'
            return
        }
        if (!$script:accountRequest) {
            if (!$script:accountPair -or [DateTimeOffset]::UtcNow -lt $script:nextAccountPoll) { return }
            $pairId = [uri]::EscapeDataString($script:accountPair.pairing_id)
            $token = [uri]::EscapeDataString($script:accountPair.poll_token)
            $script:accountRequest = $accountHttp.GetAsync("$accountApi/v1/pairing-requests/${pairId}?poll_token=$token")
        }
        if (!$script:accountRequest.IsCompleted) { return }
        $response = $script:accountRequest.GetAwaiter().GetResult()
        try {
            [void]$response.EnsureSuccessStatusCode()
            $result = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        } finally { $response.Dispose() }
        $script:accountRequest = $null
        if (!$script:accountPair) {
            $verify = [uri]$result.verification_url
            if (!$result.pairing_id -or !$result.poll_token -or !$verify.IsAbsoluteUri -or $verify.Scheme -ne 'https' -or $verify.UserInfo) { throw 'Invalid pairing' }
            $script:accountExpiry = [DateTimeOffset]::Parse($result.expires_at)
            $script:accountUrl = $verify.GetLeftPart([UriPartial]::Authority) + '/api/session/login?next=' + [uri]::EscapeDataString($verify.PathAndQuery)
            $script:accountPair = $result
            Open-AccountPage
            Show-Account
        } elseif ($result.pairing_id -ne $script:accountPair.pairing_id) {
            throw 'Unexpected pairing'
        } elseif ($result.status -in 'approved','completed' -and $result.api_key) {
            $script:setupAccountKey = $result.api_key
            Stop-AccountSignIn
            Show-Options
            Set-OptionStatus 'Account connected'
            return
        } elseif ($result.status -notin 'pending','approved') {
            Show-AccountError 'Sign-in was not confirmed. Start again.'
            return
        }
        $delay = [Math]::Min(30000, [Math]::Max(1000, [int]$result.poll_after_ms))
        $script:nextAccountPoll = [DateTimeOffset]::UtcNow.AddMilliseconds($delay)
    } catch {
        Show-AccountError 'Could not confirm sign-in. Check your connection and try again.'
    }
}
$accountTimer.Add_Tick({ Update-AccountSignIn })
