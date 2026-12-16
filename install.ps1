# Installs ASAP Local (the osionos desktop app) on Windows 10/11 x64 from this repository's
# newest asap-local release:
#
#   irm https://raw.githubusercontent.com/Univers42/asap/main/install.ps1 | iex
#
# macOS and Linux have install.sh: PowerShell is not preinstalled there, sh and curl are.
# Written for the Windows PowerShell 5.1 that ships with Windows, so nothing is installed first.
#
#   $env:ASAP_VERSION = '0.6.92'   install that release instead of the newest
#
# Caveat: the SHA-256 check proves the download is the file the release lists, not who built
# it. `gh attestation verify <file> -R Univers42/asap` proves that, and this script does not
# run it.
# Caveat: "newest" comes from the repository's release feed, which holds its 10 latest
# releases. If 10 releases of other products follow the last asap-local one, no version is
# found: set $env:ASAP_VERSION.
# It also adds the app's folder to your user PATH, so `osionos` starts it from a terminal.
# Uninstalling the app leaves that PATH entry behind.
#
# Caveat: whether Smart App Control is on is read from a registry value Microsoft does not
# document (VerifiedAndReputablePolicyState, 1 = on). If that value moves, the script takes it
# as off and Windows shows its own block instead of the explanation below.
# Caveat: a file PowerShell downloads carries no "from the internet" mark, so SmartScreen does
# not ask before the unsigned installer runs. The SHA-256 check is the only gate here.

# WHY a script block and throw, never exit: under `irm | iex` an exit closes the user's window.
& {
    $ErrorActionPreference = 'Stop'
    $sacOn = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -ErrorAction SilentlyContinue).VerifiedAndReputablePolicyState -eq 1
    $sacHelp = 'Windows Smart App Control is on. It only runs apps signed with a certificate Windows trusts, it has no "run anyway", and ASAP Local is not signed yet, so Windows blocks it. To install it, turn Smart App Control off (Windows Security > App & browser control > Smart App Control settings > Off) and run this command again. ASAP Local runs only while Smart App Control stays off.'
    # WHY before anything else: under Smart App Control or a company policy PowerShell runs in a
    # restricted language mode, where the lines below stop with an error that names neither.
    if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
        if ($sacOn) { throw $sacHelp }
        throw "A policy on this computer restricts PowerShell ($($ExecutionContext.SessionState.LanguageMode) mode), so this installer cannot run here. Download the installer from https://github.com/Univers42/asap/releases instead."
    }
    # WHY: Windows PowerShell 5.1 redraws its progress bar on every chunk, which slows a large
    # download.
    $ProgressPreference = 'SilentlyContinue'
    # WHY: 5.1 on an older Windows 10 offers TLS 1.0 first, and GitHub refuses it.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $repo = 'Univers42/asap'
    if ($env:OS -ne 'Windows_NT') {
        throw "install.ps1 is for Windows. On macOS and Linux: curl -fsSL https://raw.githubusercontent.com/$repo/main/install.sh | sh"
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'ASAP Local needs 64-bit Windows.' }

    $version = $env:ASAP_VERSION
    if (-not $version) {
        $feed = (Invoke-WebRequest "https://github.com/$repo/releases.atom" -UseBasicParsing).Content
        $version = [regex]::Matches($feed, 'releases/tag/asap-local-v(\d+\.\d+\.\d+)"') |
            ForEach-Object { [version]$_.Groups[1].Value } | Sort-Object | Select-Object -Last 1
    }
    $version = "$version"
    if ($version -notmatch '^\d+\.\d+\.\d+$') {
        throw "No asap-local release found (got '$version'). Set `$env:ASAP_VERSION = 'x.y.z' and run this again."
    }

    $setupName = "osionos-Setup-$version.exe"
    $base = "https://github.com/$repo/releases/download/asap-local-v$version"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) "asap-install-$([guid]::NewGuid())"
    New-Item -ItemType Directory -Path $tmp | Out-Null
    try {
        $setup = Join-Path $tmp $setupName
        $sums = Join-Path $tmp 'SHA256SUMS.txt'
        Write-Host "Downloading $setupName (about 160 MB)..."
        Invoke-WebRequest "$base/$setupName" -OutFile $setup -UseBasicParsing
        Invoke-WebRequest "$base/SHA256SUMS.txt" -OutFile $sums -UseBasicParsing
        $line = Get-Content $sums | Where-Object { ($_ -split '\s+')[1] -eq $setupName }
        if (-not $line) { throw "SHA256SUMS.txt of release $version does not list $setupName." }
        if ((Get-FileHash $setup -Algorithm SHA256).Hash -ne ($line -split '\s+')[0]) {
            throw "$setupName does not match its SHA-256 in the release; nothing was installed."
        }
        # A signed build passes this by itself: the check reads the file, not the version.
        if ($sacOn -and (Get-AuthenticodeSignature $setup).Status -ne 'Valid') { throw $sacHelp }
        Write-Host "Installing ASAP Local $version..."
        $run = Start-Process $setup -ArgumentList '/S', '/currentuser' -Wait -PassThru
        if ($run.ExitCode -ne 0) { throw "The installer stopped with exit code $($run.ExitCode)." }
    }
    finally {
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    $installed = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like 'osionos*' -and $_.DisplayVersion -eq $version }
    if (-not $installed) {
        throw "The installer finished, but Windows does not list osionos $version as installed."
    }

    # The setup puts nothing on the PATH, so a terminal would not find the osionos command.
    $dir = Split-Path (@($installed)[0].UninstallString -replace '^"([^"]+)".*$', '$1')
    if (-not (Test-Path (Join-Path $dir 'osionos.exe'))) {
        Write-Host "ASAP Local $version is installed. Start it from the Start menu: osionos"
        return
    }
    # WHY the raw registry value: [Environment]::GetEnvironmentVariable expands the %NAMES% in
    # the user PATH, and writing that back would freeze them (a %NVM_HOME% entry stops following
    # its variable).
    $userPath = (Get-Item 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    if (($userPath -split ';') -notcontains $dir) {
        $newPath = (@($userPath.TrimEnd(';'), $dir) | Where-Object { $_ }) -join ';'
        Set-ItemProperty 'HKCU:\Environment' -Name Path -Value $newPath -Type ExpandString
        # WHY: clearing a variable that does not exist changes nothing, but it makes .NET
        # broadcast "the environment changed"; without that, terminals opened from the Start
        # menu keep the old PATH until the next sign-in.
        [Environment]::SetEnvironmentVariable('ASAP_INSTALL_PATH_REFRESH', $null, 'User')
    }
    if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$($env:Path.TrimEnd(';'));$dir" }
    Write-Host "ASAP Local $version is installed. Start it from the Start menu, or type: osionos"
}
