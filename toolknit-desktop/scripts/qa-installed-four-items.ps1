param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$Evidence)
$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $Installer).Path
$root = [IO.Path]::GetFullPath($Evidence)
New-Item -ItemType Directory -Path $root -Force | Out-Null
if (Test-Path -LiteralPath (Join-Path $root 'state.json')) { throw 'Use a fresh evidence directory' }
$account = 'TkFour' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$profilePath = Join-Path "$env:SystemDrive\Users" $account
$localData = Join-Path $profilePath 'AppData\Local'
$roaming = Join-Path $profilePath 'AppData\Roaming'
$appRoot = Join-Path $localData 'ToolKnitFourQA'
$appPath = Join-Path $appRoot 'toolknit-four-item-acceptance.exe'
$proxy = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$portProbe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$qaUser = $null
try {
    if (Test-Path -LiteralPath $profilePath) { throw 'Temporary profile already exists' }
    $password = ConvertTo-SecureString ('Tk!' + [guid]::NewGuid().ToString('N') + '9z') -AsPlainText -Force
    $qaUser = New-LocalUser -Name $account -Password $password -AccountExpires (Get-Date).AddHours(2) -Description 'Temporary ToolKnit installed acceptance'
    $qaSid = $qaUser.SID.Value
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if (!(Get-LocalGroupMember -Group $users | Where-Object { $_.SID.Value -eq $qaSid })) { Add-LocalGroupMember -Group $users -Member $qaUser }
    $credential = [pscredential]::new("$env:COMPUTERNAME\$account", $password)
    $proxy.Start(); $portProbe.Start()
    $debugPort = $portProbe.LocalEndpoint.Port
    $portProbe.Stop()
    $environment = @{
        USERPROFILE=$profilePath; APPDATA=$roaming; LOCALAPPDATA=$localData
        TEMP=(Join-Path $localData 'Temp'); TMP=(Join-Path $localData 'Temp')
        PATH="$env:WINDIR\System32;$env:WINDIR"; TOOLKNIT_FFMPEG_PATH=$null
        HTTPS_PROXY="http://127.0.0.1:$($proxy.LocalEndpoint.Port)"
        NO_PROXY='hqyx.website,localhost,127.0.0.1'
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$debugPort --remote-debugging-address=127.0.0.1"
    }
    $launch = @{Credential=$credential; LoadUserProfile=$true; PassThru=$true; Environment=$environment}
    $installerProcess = Start-Process @launch -FilePath $package -WindowStyle Hidden -ArgumentList "/S /CurrentUser /D=$appRoot"
    if (!$installerProcess.WaitForExit(120000) -or $installerProcess.ExitCode -ne 0) { throw 'Isolated installer failed' }
    if (!(Test-Path -LiteralPath $appPath) -or (Test-Path -LiteralPath (Join-Path $roaming 'ToolKnit'))) { throw 'Expected a clean dependency profile' }
    $output = Join-Path $root 'outputs'
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $roaming 'ToolKnit') -Force | Out-Null
    @{output_root=$output} | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $roaming 'ToolKnit/output-location.json')
    $app = Start-Process @launch -FilePath $appPath -WorkingDirectory $appRoot -WindowStyle Normal
    $state = @{debugPort=$debugPort; app=$appPath; pid=$app.Id; profile=$profilePath; output=$output; cleanDependencies=$true; installerSha256=(Get-FileHash -LiteralPath $package).Hash; appSha256=(Get-FileHash -LiteralPath $appPath).Hash}
    $state | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $root 'state.json')
    Write-Output "Installed clean-profile candidate. CDP port: $debugPort"
    $failures = 0
    $deadline = (Get-Date).AddMinutes(45)
    while ((Get-Date) -lt $deadline -and !$app.HasExited -and !(Test-Path -LiteralPath (Join-Path $root 'done'))) {
        while ($proxy.Pending()) {
            $client = $proxy.AcceptTcpClient()
            try {
                $client.ReceiveTimeout = 1500
                $stream = $client.GetStream()
                $reader = [IO.StreamReader]::new($stream)
                $request = $reader.ReadLine()
                if ($request -match '^CONNECT toolknit-downloads-u1ll6equ\.cdn\.7caiyun\.com:443 HTTP/') {
                    $failures++
                    @{at=[DateTime]::UtcNow.ToString('o'); failure=$failures; host='primary'; status=503} | ConvertTo-Json -Compress | Add-Content (Join-Path $root 'primary-failures.jsonl')
                    Write-Output "Injected primary-source failure $failures."
                }
                $reply = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 503 Service Unavailable`r`nContent-Length: 0`r`nConnection: close`r`n`r`n")
                $stream.Write($reply, 0, $reply.Length)
            } catch [IO.IOException] {} finally { $client.Dispose() }
        }
        Start-Sleep -Milliseconds 100
    }
    if (!(Test-Path -LiteralPath (Join-Path $root 'done'))) { throw 'Installed acceptance did not finish' }
    Write-Output "Installed acceptance completed with $failures injected primary failures."
} finally {
    $proxy.Stop(); $portProbe.Stop()
    if ($qaUser) {
        foreach ($process in Get-CimInstance Win32_Process) {
            if ($process.Name -notmatch '^(toolknit-four-item-acceptance|msedgewebview2|mtranserver|whisper-cli|soffice.*|ToolKnit Four Item Acceptance_3\.4\.0_x64-setup)\.exe$') { continue }
            $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -ErrorAction SilentlyContinue
            if ($owner.Sid -eq $qaSid) { Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue }
        }
        $profile = Get-CimInstance Win32_UserProfile -Filter "SID = '$qaSid'"
        for ($i=0; $i -lt 20 -and $profile.Loaded; $i++) { Start-Sleep -Milliseconds 300; $profile=Get-CimInstance Win32_UserProfile -Filter "SID = '$qaSid'" }
        if ($profile -and !$profile.Special -and !$profile.Loaded -and $profile.LocalPath -eq $profilePath) { Remove-CimInstance -InputObject $profile }
        Remove-LocalUser -SID $qaUser.SID
        @{temporaryProfileRemoved=(!(Test-Path -LiteralPath $profilePath)); at=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json | Set-Content (Join-Path $root 'cleanup.json')
    }
}
