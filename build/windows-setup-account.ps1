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
    $ui.Heading.Text = L 'Welcome to Nextbrowser' 'Добро пожаловать в Nextbrowser'
    $ui.Options.Visibility = $ui.Progress.Visibility = 'Collapsed'
    $ui.Results.Visibility = $ui.Language.Visibility = $ui.Secondary.Visibility = 'Visible'
    $ui.Secondary.Content = L 'Skip for now' 'Пропустить пока'
    $ui.Primary.IsEnabled = $null -ne $script:accountPair -or $null -eq $script:accountRequest
    $ui.Primary.Content = if ($script:accountPair) { L 'Reopen browser' 'Снова открыть браузер' } else { L 'Sign in or create an account' 'Войти или создать аккаунт' }
    $ui.Description.Text = L 'Connect your Nextbrowser account before choosing where to install.' 'Войдите в аккаунт или создайте новый. Затем выберите место установки.'
    $ui.Status.Text = if ($script:accountPair) { L 'Waiting for confirmation in your browser…' 'Ждём подтверждения в браузере…' }
        elseif ($script:accountRequest) { L 'Opening sign-in…' 'Открываем страницу входа…' } else { '' }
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
    Show-Account
    $ui.Status.Text = $message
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
        $base = [uri]$accountApi
        if (!$base.IsAbsoluteUri -or ($base.Scheme -ne 'https' -and !($base.Scheme -eq 'http' -and $base.IsLoopback))) { throw 'Invalid API address' }
        $payload = @{display_name='Nextbrowser Desktop'; runtime_name='nextbrowser-desktop'; platform='win32'; metadata=@{app='Nextbrowser'}} | ConvertTo-Json -Compress
        $body = [Net.Http.StringContent]::new($payload, [Text.Encoding]::UTF8, 'application/json')
        $script:accountRequest = $accountHttp.PostAsync("$accountApi/v1/pairing-requests/browser", $body)
        Show-Account
        $accountTimer.Start()
    } catch {
        Show-AccountError (L 'Could not open sign-in. Try again.' 'Не удалось открыть страницу входа. Попробуйте ещё раз.')
    }
}

function Update-AccountSignIn {
    if ($script:phase -ne 'account') { return }
    try {
        if ($script:accountPair -and [DateTimeOffset]::UtcNow -ge $script:accountExpiry) {
            Show-AccountError (L 'Sign-in expired. Start again.' 'Время входа истекло. Попробуйте ещё раз.')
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
            $ui.Status.Text = L 'Account connected' 'Аккаунт подключён'
            return
        } elseif ($result.status -notin 'pending','approved') {
            Show-AccountError (L 'Sign-in was not confirmed. Start again.' 'Вход не подтверждён. Попробуйте ещё раз.')
            return
        }
        $delay = [Math]::Min(30000, [Math]::Max(1000, [int]$result.poll_after_ms))
        $script:nextAccountPoll = [DateTimeOffset]::UtcNow.AddMilliseconds($delay)
    } catch {
        Show-AccountError (L 'Could not confirm sign-in. Check your connection and try again.' 'Не удалось подтвердить вход. Проверьте соединение и попробуйте ещё раз.')
    }
}
$accountTimer.Add_Tick({ Update-AccountSignIn })
