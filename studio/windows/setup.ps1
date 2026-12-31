<#
  Turns a clean Windows Server 2022 machine into a SyncDAW studio.
  scripts/build-studio.sh runs this for you. The last line it prints is STUDIO-OK.
#>
param(
  [Parameter(Mandatory)] [string] $Daw,
  [Parameter(Mandatory)] [string] $AgentUrl,
  [Parameter(Mandatory)] [string] $InstallerUrl,
  [Parameter(Mandatory)] [string] $AudioDriverUrl
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$root = 'C:\SyncDAW'
$temp = 'C:\SyncDAW-setup'
New-Item -ItemType Directory -Force $root, $temp | Out-Null

function Get-File($url, $to) { Invoke-WebRequest -UseBasicParsing $url -OutFile $to }
function Install-Exe($path, $arguments) {
  $p = Start-Process $path -ArgumentList $arguments -Wait -PassThru
  if ($p.ExitCode -notin 0, 1641, 3010) { throw "$path failed with code $($p.ExitCode)" }
}

# ── The studio's own user, signed in automatically so there's a desktop to stream ──
Add-Type -AssemblyName System.Web
$password = [System.Web.Security.Membership]::GeneratePassword(28, 4)
New-LocalUser -Name studio -Password (ConvertTo-SecureString $password -AsPlainText -Force) -PasswordNeverExpires -AccountNeverExpires | Out-Null
# Artists install their own plugins here, and most plugin installers need this.
Add-LocalGroupMember -Group Administrators -Member studio
$logon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Set-ItemProperty $logon AutoAdminLogon '1'
Set-ItemProperty $logon DefaultUserName 'studio'
Set-ItemProperty $logon DefaultPassword $password
Set-ItemProperty $logon DefaultDomainName '.'

# ── A quiet desktop: no lock screen, sleep, updates mid-session, or first-run windows ──
powercfg /change monitor-timeout-ac 0
powercfg /change standby-timeout-ac 0
reg add 'HKLM\SOFTWARE\Policies\Microsoft\Windows\Personalization' /v NoLockScreen /t REG_DWORD /d 1 /f | Out-Null
reg add 'HKLM\SOFTWARE\Policies\Microsoft\Windows\System' /v DisableLockWorkstation /t REG_DWORD /d 1 /f | Out-Null
reg add 'HKLM\SOFTWARE\Microsoft\ServerManager' /v DoNotOpenServerManagerAtLogon /t REG_DWORD /d 1 /f | Out-Null
reg add 'HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' /v NoAutoRebootWithLoggedOnUsers /t REG_DWORD /d 1 /f | Out-Null
reg add 'HKLM\SYSTEM\CurrentControlSet\Control\Network\NewNetworkWindowOff' /f | Out-Null
Set-Service Audiosrv -StartupType Automatic
Start-Service Audiosrv
Get-ScheduledTask -TaskName ServerManager -ErrorAction SilentlyContinue | Disable-ScheduledTask | Out-Null

# ── A sound card: cloud machines don't have one ──
Get-File $AudioDriverUrl "$temp\audio.zip"
Expand-Archive "$temp\audio.zip" "$temp\audio" -Force
Get-ChildItem "$temp\audio" -Recurse -Include *.cat, *.sys | ForEach-Object {
  $sig = Get-AuthenticodeSignature $_.FullName
  if ($sig.Status -ne 'Valid') { throw "The audio driver isn't validly signed: $($_.Name) ($($sig.Status))" }
  # Trusting the publisher up front avoids a prompt nobody is there to answer.
  $store = New-Object System.Security.Cryptography.X509Certificates.X509Store('TrustedPublisher', 'LocalMachine')
  $store.Open('ReadWrite'); $store.Add($sig.SignerCertificate); $store.Close()
}
$silentSetup = Get-ChildItem "$temp\audio" -Recurse -Filter 'VBCABLE_Setup_x64.exe' | Select-Object -First 1
if ($silentSetup) { Install-Exe $silentSetup.FullName '-i -h' }
else {
  $inf = Get-ChildItem "$temp\audio" -Recurse -Filter *.inf | Select-Object -First 1
  if (-not $inf) { throw 'No driver (.inf) was found in the audio driver download.' }
  pnputil /add-driver $inf.FullName /install
}

# ── The DAW ──
$ext = [IO.Path]::GetExtension(([Uri]$InstallerUrl).AbsolutePath).ToLower()
if (-not $ext) { $ext = '.exe' }
Get-File $InstallerUrl "$temp\daw$ext"
if ($ext -eq '.zip') {
  Expand-Archive "$temp\daw.zip" "$temp\daw" -Force
  $installer = Get-ChildItem "$temp\daw" -Recurse -Include *.msi, *.exe | Sort-Object Length -Descending | Select-Object -First 1
} else { $installer = Get-Item "$temp\daw$ext" }
if ($installer.Extension -eq '.msi') { Install-Exe msiexec.exe "/i `"$($installer.FullName)`" /qn /norestart" }
else {
  $silent = @{ 'fl-studio' = '/S'; 'ableton-live' = '/quiet /norestart'; 'studio-one' = '/S'; 'cubase' = '/quiet /norestart'; 'pro-tools' = '/s /v"/qn /norestart"' }[$Daw]
  Install-Exe $installer.FullName $silent
}
$find = @{
  'fl-studio'    = 'C:\Program Files\Image-Line\FL Studio*\FL64.exe'
  'ableton-live' = 'C:\ProgramData\Ableton\Live *\Program\Ableton Live *.exe'
  'studio-one'   = 'C:\Program Files\PreSonus\Studio One*\Studio One.exe'
  'cubase'       = 'C:\Program Files\Steinberg\Cubase *\Cubase*.exe'
  'pro-tools'    = 'C:\Program Files\Avid\Pro Tools\ProTools.exe'
}[$Daw]
$exe = Get-Item $find -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $exe) { throw "$Daw was installed but its program wasn't found at $find" }

# ── SyncDAW's studio app ──
$node = (Invoke-RestMethod 'https://nodejs.org/dist/index.json' | Where-Object { $_.version -like 'v22.*' } | Select-Object -First 1).version
Get-File "https://nodejs.org/dist/$node/node-$node-x64.msi" "$temp\node.msi"
Install-Exe msiexec.exe "/i `"$temp\node.msi`" /qn /norestart"
$env:Path += ';C:\Program Files\nodejs'
New-Item -ItemType Directory -Force "$root\agent" | Out-Null
Get-File $AgentUrl "$temp\agent.tgz"
tar -xzf "$temp\agent.tgz" -C "$root\agent"
Push-Location "$root\agent"
cmd /c 'npm install --omit=dev --no-audit --no-fund --loglevel=error 2>&1'
if ($LASTEXITCODE) { throw 'npm install failed' }
cmd /c 'node node_modules\electron\install.js 2>&1'
Pop-Location
$electron = "$root\agent\node_modules\electron\dist\electron.exe"
if (-not (Test-Path $electron)) { throw 'The studio app is incomplete.' }

# Keeps the DAW and the studio app running for as long as the machine is on.
@"
`$session = "`$env:USERPROFILE\SyncDAW\Session"
New-Item -ItemType Directory -Force `$session | Out-Null
function Running(`$path) { Get-CimInstance Win32_Process -Filter "ExecutablePath='`$(`$path.Replace('\','\\'))'" }
while (`$true) {
  if (-not (Running '$electron')) { Start-Process '$electron' -WorkingDirectory '$root\agent' -ArgumentList '.', '--studio-agent', '--autoplay-policy=no-user-gesture-required' }
  if (-not (Running '$($exe.FullName)')) { Start-Process '$($exe.FullName)' -WorkingDirectory `$session -WindowStyle Maximized }
  Start-Sleep 3
}
"@ | Set-Content "$root\run.ps1" -Encoding UTF8

$action = New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File $root\run.ps1"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User studio
# Same level as the DAW and its plugins, or Windows would block the shared mouse and keyboard.
$principal = New-ScheduledTaskPrincipal -UserId studio -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0 -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName SyncDAW -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue
Write-Output 'STUDIO-OK'
