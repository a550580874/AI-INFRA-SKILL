#requires -Version 5.1
[CmdletBinding()]
param([switch]$SelfTest, [switch]$VerifyTargets)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Base = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'CodexBridge'))
if ($PSScriptRoot -ne $Base -or $Base.StartsWith('\\')) { throw 'Use the local Windows copy.' }
if ($SelfTest -and $VerifyTargets) { throw 'Use one mode at a time.' }
$Bridge = '__DG_PR_BRIDGE_ID__'
$Release = '1.0.0'
$Utf8 = [Text.UTF8Encoding]::new($false, $true)
$UserName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$Machine = [Environment]::MachineName
$Instance = [guid]::NewGuid().ToString('D')
$IdPattern = '\A[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\z'
$AliasPattern = '\A[A-Za-z0-9][A-Za-z0-9_.-]{0,62}\z'
$Targets = @{}
$Auth = @{}
$Active = $null
$NextBeat = [long]0
$IsConnected = $false
$LogPath = Join-Path $Base 'worker.log'
$Store = Join-Path $Base "data\$Bridge"
$StopPath = Join-Path $Base 'stop.request'
$MaxRequest = 65536
$MaxOutput = 65536

function Now-Seconds { return [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }

function Log-Event([string]$Text) {
    $line = [DateTime]::UtcNow.ToString('o') + ' ' + $Text
    Write-Host $line
    try { [IO.File]::AppendAllText($LogPath, $line + [Environment]::NewLine, $Utf8) }
    catch { Write-Warning 'Could not append to the local worker log.' }
}

function Get-Digest([byte[]]$Data) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Data))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Read-Bytes([string]$Path, [int]$Limit) {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        if ($stream.Length -gt $Limit) { throw 'size_limit' }
        $bytes = [byte[]]::new([int]$stream.Length)
        $offset = 0
        while ($offset -lt $bytes.Length) {
            $count = $stream.Read($bytes, $offset, $bytes.Length - $offset)
            if ($count -lt 1) { throw 'incomplete_read' }
            $offset += $count
        }
        return ,$bytes
    } finally { $stream.Dispose() }
}

function Read-ObjectFile([string]$Path) {
    $data = Read-Bytes $Path 1048576
    return (ConvertFrom-Json -InputObject ($Utf8.GetString($data).TrimStart([char]0xFEFF)) -ErrorAction Stop)
}

function Write-Document([string]$Path, $Object, [switch]$Shared, [switch]$Replace) {
    $json = ConvertTo-Json -InputObject $Object -Compress -Depth 10
    $data = $Utf8.GetBytes($json + "`n")
    $dir = [IO.Path]::GetDirectoryName($Path)
    $tmp = [IO.Path]::Combine($dir, ('.' + [guid]::NewGuid().ToString('N') + '.tmp'))
    try {
        $s = [IO.File]::Open($tmp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try {
            $s.Write($data, 0, $data.Length)
            if (!$Shared) { $s.Flush($true) } else { $s.Flush() }
        } finally { $s.Dispose() }
        if ($Replace -and [IO.File]::Exists($Path)) {
            $backup = $tmp + '.bak'
            try {
                [IO.File]::Replace($tmp, $Path, $backup, $true)
            } catch {
                # RDP providers may not implement ReplaceFile. Publish only a closed file.
                if (!$Shared -or ![IO.File]::Exists($tmp)) { throw }
                if ([IO.File]::Exists($Path)) { [IO.File]::Delete($Path) }
                [IO.File]::Move($tmp, $Path)
            }
            if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
        } else {
            [IO.File]::Move($tmp, $Path)
        }
    } finally {
        if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
    }
}

function Assert-Fields($Object, [string[]]$Keys) {
    if ($Object -isnot [pscustomobject]) { throw 'invalid_object' }
    $actual = @($Object.PSObject.Properties.Name)
    if ($actual.Count -ne $Keys.Count) { throw 'unexpected_fields' }
    foreach ($name in $Keys) { if ($actual -cnotcontains $name) { throw 'unexpected_fields' } }
}

function Is-Integer($Value) { return ($Value -is [int] -or $Value -is [long]) }

function Assert-Release($Value) {
    if ($Value.bridge_id -isnot [string] -or $Value.bridge_id -cne $Bridge) { throw 'wrong_bridge' }
    if (!(Is-Integer $Value.protocol_version) -or $Value.protocol_version -ne 1 -or
        $Value.deployment_version -isnot [string] -or $Value.deployment_version -cne $Release) {
        throw 'wrong_version'
    }
}

function Load-Config {
    $cfg = Read-ObjectFile (Join-Path $Base 'config.json')
    Assert-Fields $cfg @('bridge_id','share','ssh_path','targets')
    if ($cfg.bridge_id -isnot [string] -or $cfg.bridge_id -cne $Bridge -or $cfg.share -isnot [string] -or
        $cfg.share -notmatch '\A\\\\tsclient\\[^\\/:*?"<>|]+(?:\\[^\\/:*?"<>|]+)*\z' -or
        $cfg.share -match '(?:^|\\)\.{1,2}(?:\\|$)') { throw 'Invalid bridge ID or RDP folder.' }
    $script:Share = $cfg.share
    if ($cfg.ssh_path -isnot [string] -or $cfg.ssh_path -notmatch '\A[A-Za-z]:\\[^"]+\\ssh\.exe\z') {
        throw 'Use an absolute local path to OpenSSH ssh.exe.'
    }
    $script:SshPath = [IO.Path]::GetFullPath($cfg.ssh_path)
    if ($cfg.targets -isnot [array] -or $cfg.targets.Count -gt 32) { throw 'Invalid targets array.' }
    foreach ($item in $cfg.targets) {
        Assert-Fields $item @('alias','destination','port')
        if ($item.alias -isnot [string] -or $item.alias -cnotmatch $AliasPattern -or
            $Targets.ContainsKey($item.alias) -or $item.alias -in @('Keys','Count','Values','PSBase','PSObject','ContainsKey')) {
            throw 'Invalid, reserved or duplicate local target alias.'
        }
        if ($item.destination -isnot [string] -or
            $item.destination -cnotmatch '\A(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}@)?[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}\z') {
            throw 'Use a simple OpenSSH host alias or user@host.'
        }
        if ($null -ne $item.port -and (!(Is-Integer $item.port) -or $item.port -lt 1 -or $item.port -gt 65535)) {
            throw 'Invalid port.'
        }
        $Targets[$item.alias] = $item
        $Auth[$item.alias] = 'unverified'
    }
}

function Confirm-Share {
    if ($SelfTest) { return }
    $cfg = Read-ObjectFile ([IO.Path]::Combine($Share,'bridge.json'))
    Assert-Release $cfg
    $file = [IO.Path]::Combine($Share,'deployment.ready.json')
    if ((Get-Digest (Read-Bytes $file 65536)) -cne $ManifestHash) { throw 'share_release_mismatch' }
}

function Send-Heartbeat([switch]$Force, [switch]$Stopped) {
    if ($SelfTest) { return }
    $now = Now-Seconds
    if (!$Force -and $now -lt $script:NextBeat) { return }
    $script:NextBeat = $now + 5
    Confirm-Share
    $state = 'idle'
    if ($script:Active) { $state = 'busy' }
    if ($Stopped) { $state = 'stopped' }
    $client = [IO.File]::Exists($SshPath)
    $ready = @($Auth.Keys | Where-Object { $Auth[$_] -eq 'verified' -and $client })
    $msg = [ordered]@{
        bridge_id=$Bridge; protocol_version=1; deployment_version=$Release; instance_id=$Instance
        user=$UserName; host=$Machine; pid=$PID; heartbeat_at=(Now-Seconds); state=$state
        active_id=$script:Active; file_channel='ok'; targets=@($Targets.Keys | Sort-Object)
        ssh_client_present=$client; ssh_ready=($ready.Count -gt 0); ssh_by_target=$Auth
    }
    Write-Document ([IO.Path]::Combine($Share,'status','worker.json')) $msg -Shared -Replace
}

function Parse-Request([byte[]]$Raw, [string]$Id) {
    if (!$Raw.Length -or $Raw.Length -gt $MaxRequest) { throw 'size_limit' }
    try {
        $text = $Utf8.GetString($Raw)
        # The protocol only permits a flat object with plain ASCII field names.
        # Exclude string values before counting keys to catch duplicate JSON fields.
        $outside = [regex]::Replace($text, '"(?:[^"\\]|\\.)*"', '""')
        if ($outside -notmatch '\A\s*\{[^{}\[\]]*\}\s*\z') { throw 'invalid_json' }
        $req = ConvertFrom-Json -InputObject $text -ErrorAction Stop
        if ($req -isnot [pscustomobject]) { throw 'invalid_json' }
        if ([regex]::Matches($outside, '""\s*:').Count -ne @($req.PSObject.Properties.Name).Count) {
            throw 'invalid_json'
        }
    } catch { throw 'invalid_json' }
    $keys = @('bridge_id','protocol_version','deployment_version','id','op','created_at','expires_at','timeout_s')
    if ($req.PSObject.Properties.Name -cnotcontains 'op' -or $req.op -isnot [string]) { throw 'unsupported_op' }
    if ($req.op -ceq 'ping') { $keys += 'nonce' }
    elseif ($req.op -ceq 'ssh_exec') { $keys += @('target','script') }
    else { throw 'unsupported_op' }
    Assert-Fields $req $keys
    Assert-Release $req
    if ($req.id -isnot [string] -or $req.id -cne $Id -or $Id -cnotmatch $IdPattern) { throw 'wrong_id' }
    foreach ($key in @('created_at','expires_at','timeout_s')) {
        if (!(Is-Integer $req.$key)) { throw 'invalid_time' }
    }
    $now = Now-Seconds
    if ($req.expires_at -le $now) { throw 'expired' }
    if ($req.created_at -gt ($now + 15) -or $req.expires_at -le $req.created_at -or
        ($req.expires_at - $req.created_at) -gt 900 -or $req.timeout_s -lt 1 -or $req.timeout_s -gt 300) {
        throw 'invalid_time'
    }
    if ($req.op -ceq 'ping') {
        if ($req.nonce -isnot [string] -or $req.nonce -cnotmatch '\A[0-9a-f]{32}\z') { throw 'invalid_nonce' }
    } else {
        if ($req.target -isnot [string] -or $req.target -cnotmatch $AliasPattern -or
            !$Targets.ContainsKey($req.target) -or $Targets[$req.target].alias -cne $req.target) { throw 'unknown_target' }
        if ($req.script -isnot [string] -or [string]::IsNullOrWhiteSpace($req.script) -or
            $req.script.Contains([char]0) -or $req.script.Contains("`r") -or !$req.script.EndsWith("`n") -or
            $Utf8.GetByteCount($req.script) -gt 32768) { throw 'invalid_script' }
    }
    return $req
}

function New-Record([string]$Id, [string]$Hash) {
    return [ordered]@{
        bridge_id=$Bridge; protocol_version=1; deployment_version=$Release; instance_id=$Instance
        id=$Id; request_sha256=$Hash; state='running'; op=$null; target=$null; nonce=$null
        host=$Machine; user=$UserName; started_at=(Now-Seconds); ended_at=$null; reason=$null
        exit_code=$null; ssh_exit_code=$null; stdout=''; stderr=''; truncated=$false
        stdout_bytes=[long]0; stderr_bytes=[long]0; stdout_truncated=$false; stderr_truncated=$false
    }
}

function New-Drain($Stream) {
    $buffer = [byte[]]::new(8192)
    return @{
        stream=$Stream; buffer=$buffer; keep=[IO.MemoryStream]::new()
        total=[long]0; pending=$Stream.ReadAsync($buffer, 0, $buffer.Length)
    }
}

function Read-Drain($Channel) {
    $n = 0
    while ($null -ne $Channel.pending -and $Channel.pending.IsCompleted -and $n -lt 32) {
        $got = $Channel.pending.GetAwaiter().GetResult()
        $Channel.pending = $null
        if ($got -eq 0) { break }
        $Channel.total += $got
        $count = [Math]::Min([int]$got, [int]($MaxOutput - $Channel.keep.Length))
        if ($count -gt 0) { $Channel.keep.Write($Channel.buffer, 0, $count) }
        $Channel.pending = $Channel.stream.ReadAsync($Channel.buffer, 0, $Channel.buffer.Length)
        $n++
    }
}

function Save-Drain($Channel, $Record, [string]$Name) {
    if ($null -eq $Channel) { return }
    $Record[$Name] = [Text.Encoding]::UTF8.GetString($Channel.keep.ToArray())
    $Record[$Name + '_bytes'] = $Channel.total
    $cut = ($Channel.total -gt $MaxOutput -or $null -ne $Channel.pending)
    $Record[$Name + '_truncated'] = $cut
    if ($cut) { $Record.truncated = $true }
    $Channel.keep.Dispose()
}

function Invoke-Target($Record, [string]$Code, [int]$Timeout) {
    if ($SelfTest) { throw 'SSH is disabled in the offline test.' }
    if (!$Targets.ContainsKey($Record.target)) { throw 'Unconfigured target.' }
    $t = $Targets[$Record.target]
    $parts = @('-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no',
               '-o','ConnectTimeout=8','-o','ConnectionAttempts=1','-o','ClearAllForwardings=yes',
               '-o','ForwardAgent=no','-o','ForwardX11=no','-o','PermitLocalCommand=no',
               '-o','ControlMaster=no','-o','ControlPath=none')
    if ($null -ne $t.port) { $parts += @('-p',[string]$t.port) }
    # Only the Windows-local, validated ASCII destination enters the command line.
    $parts += @($t.destination,'sh','-s')
    $proc = [Diagnostics.Process]::new()
    $proc.StartInfo.FileName = $SshPath
    $proc.StartInfo.Arguments = $parts -join ' '
    $proc.StartInfo.UseShellExecute = $false
    $proc.StartInfo.CreateNoWindow = $true
    $proc.StartInfo.RedirectStandardInput = $true
    $proc.StartInfo.RedirectStandardOutput = $true
    $proc.StartInfo.RedirectStandardError = $true
    $didStart = $false
    $outPipe = $null
    $errPipe = $null
    $Record.state = 'unknown'
    $Record.reason = 'ssh_io_error'
    try {
        if (![IO.File]::Exists($SshPath)) { throw 'missing_ssh' }
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $didStart = $proc.Start()
        if (!$didStart) { throw 'ssh_start_failed' }
        $outPipe = New-Drain $proc.StandardOutput.BaseStream
        $errPipe = New-Drain $proc.StandardError.BaseStream
        $bytes = $Utf8.GetBytes($Code)
        $stdinPipe = $proc.StandardInput.BaseStream
        $writing = $stdinPipe.WriteAsync($bytes,0,$bytes.Length)
        $writeFault = $false
        while ($true) {
            Read-Drain $outPipe
            Read-Drain $errPipe
            if ($null -ne $writing -and $writing.IsCompleted) {
                try { [void]$writing.GetAwaiter().GetResult() } catch { $writeFault = $true }
                $stdinPipe.Close()
                $writing = $null
            }
            if ($proc.HasExited -and $null -eq $outPipe.pending -and $null -eq $errPipe.pending -and $null -eq $writing) {
                $Record.ssh_exit_code = $proc.ExitCode
                if ($proc.ExitCode -eq 255) { $Record.reason = 'ssh_255' }
                elseif ($writeFault) { $Record.reason = 'stdin_error' }
                else {
                    $Record.exit_code = $proc.ExitCode
                    if ($proc.ExitCode -eq 0) { $Record.state = 'succeeded'; $Record.reason = $null }
                    else { $Record.state = 'failed'; $Record.reason = 'remote_nonzero' }
                }
                break
            }
            if ($watch.Elapsed.TotalSeconds -ge $Timeout) { $Record.reason = 'timeout'; break }
            try { Send-Heartbeat } catch { $script:IsConnected = $false }
            Start-Sleep -Milliseconds 15
        }
    } catch {
        if (!$didStart) { $Record.state = 'failed'; $Record.reason = 'ssh_start_failed' }
        else { $Record.state = 'unknown'; $Record.reason = 'ssh_io_error' }
    } finally {
        if ($didStart) {
            try {
                if (!$proc.HasExited) { $proc.Kill(); [void]$proc.WaitForExit(1500) }
                if ($proc.HasExited) { $Record.ssh_exit_code = $proc.ExitCode }
            } catch { $Record.state = 'unknown'; $Record.reason = 'ssh_io_error' }
            foreach ($channel in @($outPipe,$errPipe)) {
                if ($null -ne $channel) { try { Read-Drain $channel } catch { $Record.truncated = $true } }
            }
        }
        Save-Drain $outPipe $Record 'stdout'
        Save-Drain $errPipe $Record 'stderr'
        $proc.Dispose()
    }
    if ($Record.state -eq 'succeeded' -or $Record.reason -eq 'remote_nonzero') {
        $Auth[$Record.target] = 'verified'
    } else { $Auth[$Record.target] = 'unverified' }
}

function Send-Receipt($Record, [bool]$Cached) {
    $receipt = [ordered]@{
        bridge_id=$Bridge; protocol_version=1; deployment_version=$Release
        id=$Record.id; request_sha256=$Record.request_sha256; state=$Record.state
        started_at=$Record.started_at; instance_id=$Instance; receipt_id=[guid]::NewGuid().ToString('D')
        updated_at=(Now-Seconds); cached=$Cached; reason=$Record.reason
    }
    Write-Document ([IO.Path]::Combine($Share,'status','jobs',($Record.id + '.json'))) $receipt -Shared -Replace
}

function Send-Final($Record, [bool]$Cached) {
    Confirm-Share
    $path = [IO.Path]::Combine($Share,'responses',($Record.id + '.json'))
    if (![IO.File]::Exists($path)) {
        Write-Document $path $Record -Shared
    } else {
        $previous = Read-ObjectFile $path
        Assert-Release $previous
        if ($previous.request_sha256 -cne $Record.request_sha256 -or $previous.id -cne $Record.id) {
            throw 'unexpected_existing_response'
        }
    }
    Send-Receipt $Record $Cached
}

function Restore-Records {
    foreach ($file in [IO.Directory]::GetFiles($StartedDir,'*.json')) {
        $key = [IO.Path]::GetFileNameWithoutExtension($file)
        if ($key -cnotmatch $IdPattern) { throw 'Invalid local journal name.' }
        $result = Join-Path $ResultsDir ($key + '.json')
        if (![IO.File]::Exists($result)) {
            $old = Read-ObjectFile $file
            Assert-Release $old
            if ($old.id -cne $key -or $old.state -cne 'running') { throw 'Invalid local running record.' }
            $old.state = 'unknown'
            $old.reason = 'interrupted'
            $old.ended_at = Now-Seconds
            Write-Document $result $old
            Log-Event "Recovered as unknown $key"
        }
    }
}

function Flush-Outbox {
    foreach ($file in [IO.Directory]::GetFiles($ResultsDir,'*.json')) {
        $key = [IO.Path]::GetFileNameWithoutExtension($file)
        if ($key -cnotmatch $IdPattern) { throw 'Invalid local result name.' }
        $ack = Join-Path $AckDir ($key + '.json')
        if ([IO.File]::Exists($ack)) { continue }
        $record = Read-ObjectFile $file
        Assert-Release $record
        if ($record.id -cne $key) { throw 'Invalid local result ID.' }
        Send-Final $record $true
        Write-Document $ack @{published_at=(Now-Seconds)}
        Send-Heartbeat
    }
}

function Invoke-JobFile([string]$File) {
    $id = [IO.Path]::GetFileNameWithoutExtension($File)
    if ($id -cnotmatch $IdPattern) { return }
    $raw = Read-Bytes $File $MaxRequest
    $hash = Get-Digest $raw
    $path = Join-Path $ResultsDir ($id + '.json')
    $start = Join-Path $StartedDir ($id + '.json')
    $ack = Join-Path $AckDir ($id + '.json')
    $cached = [IO.File]::Exists($path)
    if ($cached) {
        $rec = Read-ObjectFile $path
        Assert-Release $rec
        if ($rec.id -cne $id) { throw 'Invalid result ID.' }
    } elseif ([IO.File]::Exists($start)) {
        # Never resume running work. Recovery is performed without an SSH call.
        Restore-Records
        $rec = Read-ObjectFile $path
        $cached = $true
    } else {
        if ([IO.File]::Exists($ack) -or [IO.File]::Exists([IO.Path]::Combine($Share,'responses',"$id.json")) -or
            [IO.File]::Exists([IO.Path]::Combine($Share,'status','jobs',"$id.json"))) {
            throw 'Local journal missing for an existing task. Refusing execution.'
        }
        $rec = New-Record $id $hash
        $req = $null
        try { $req = Parse-Request $raw $id }
        catch {
            $rec.state = 'rejected'
            $reason = $_.Exception.Message
            if ($reason -cnotmatch '\A[a-z_]{1,40}\z') { $reason = 'invalid_request' }
            $rec.reason = $reason
        }
        if ($null -ne $req) {
            $rec.op = $req.op
            if ($req.op -eq 'ssh_exec') { $rec.target = $req.target }
            $script:Active = $id
            try {
                Write-Document $start $rec
                Log-Event "Running $id $($rec.op)"
                try { Send-Receipt $rec $false; Send-Heartbeat -Force }
                catch { $script:IsConnected = $false }
                if ($req.expires_at -le (Now-Seconds)) {
                    $rec.state = 'rejected'; $rec.reason = 'expired'
                } elseif ($req.op -eq 'ping') {
                    $rec.state = 'succeeded'; $rec.nonce = $req.nonce; $rec.exit_code = 0
                } elseif (!$script:IsConnected) {
                    $rec.state = 'rejected'; $rec.reason = 'channel_unavailable'
                } else {
                    Invoke-Target $rec $req.script $req.timeout_s
                }
            } finally { $script:Active = $null }
        }
        $rec.ended_at = Now-Seconds
        Write-Document $path $rec
        Log-Event "Finished $id $($rec.state) $($rec.reason)"
    }
    if ($rec.request_sha256 -cne $hash) {
        $conflict = New-Record $id $hash
        $conflict.state = 'rejected'; $conflict.reason = 'id_conflict'; $conflict.ended_at = Now-Seconds
        $conflictFile = [IO.Path]::Combine($Share,'status','conflicts',"$id.$hash.json")
        Confirm-Share
        Write-Document $conflictFile $conflict -Shared -Replace
        Log-Event "Rejected conflicting ID $id"
    } else {
        Send-Final $rec $cached
        if (![IO.File]::Exists($ack)) { Write-Document $ack @{published_at=(Now-Seconds)} }
        if ($cached) { Log-Event "Cached $id" }
    }
    # Remove just this delivery after publishing. requests/sent remains untouched.
    if ([IO.File]::Exists($File) -and (Get-Digest (Read-Bytes $File $MaxRequest)) -ceq $hash) {
        [IO.File]::Delete($File)
    }
    Send-Heartbeat -Force
}

function Initialize-Store {
    $script:StartedDir = Join-Path $Store 'started'
    $script:ResultsDir = Join-Path $Store 'results'
    $script:AckDir = Join-Path $Store 'ack'
    $script:ProbeDir = Join-Path $Store 'probes'
    foreach ($dir in @($StartedDir,$ResultsDir,$AckDir,$ProbeDir)) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
}

function Run-Probes {
    $checks = @()
    foreach ($name in $Targets.Keys) {
        if ([IO.File]::Exists($StopPath)) { break }
        $key = [guid]::NewGuid().ToString('D')
        $probe = New-Record $key 'local-probe'
        $probe.op = 'ssh_exec'; $probe.target = $name
        $script:Active = $key
        try {
            Write-Document (Join-Path $ProbeDir "$key.start.json") $probe
            Send-Heartbeat -Force
            Invoke-Target $probe "hostname && whoami && pwd`n" 20
            $probe.ended_at = Now-Seconds
            Write-Document (Join-Path $ProbeDir "$key.result.json") $probe
            $checks += [ordered]@{
                id=$key; target=$name; state=$probe.state; reason=$probe.reason
                ssh_exit_code=$probe.ssh_exit_code; ended_at=$probe.ended_at
            }
            Log-Event "SSH check $name $($probe.state) $($probe.reason). See probes\$key.result.json"
        } finally { $script:Active = $null }
        Send-Heartbeat -Force
        $summary = [ordered]@{
            bridge_id=$Bridge; protocol_version=1; deployment_version=$Release; instance_id=$Instance
            checks=$checks
        }
        Write-Document ([IO.Path]::Combine($Share,'status','ssh-probes.json')) $summary -Shared -Replace
    }
}

function Assert-Test([bool]$Ok, [string]$Description) {
    if (!$Ok) { throw "Self-test failed $Description" }
    Write-Host "PASS $Description"
}

function Run-OfflineTest {
    # Test only a new, local profile folder. No RDP, real task, SSH or worker heartbeat.
    $testDir = Join-Path $Base ("offline-" + $Instance)
    if ([IO.Directory]::Exists($testDir)) { throw 'Test folder exists.' }
    $script:Share = Join-Path $testDir 'fixture'
    $script:Store = Join-Path $testDir 'data'
    $script:LogPath = Join-Path $testDir 'test.log'
    try {
        Initialize-Store
        foreach ($child in @('requests','responses','status\jobs','status\conflicts')) {
            [void][IO.Directory]::CreateDirectory((Join-Path $Share $child))
        }
        $id = [guid]::NewGuid().ToString('D')
        $now = Now-Seconds
        $req = [ordered]@{
            bridge_id=$Bridge; protocol_version=1; deployment_version=$Release; id=$id
            op='ping'; created_at=$now; expires_at=($now + 120); timeout_s=20
            nonce=[guid]::NewGuid().ToString('N')
        }
        $file = Join-Path $Share "requests\$id.json"
        Write-Document $file $req
        $original = Read-Bytes $file $MaxRequest
        Invoke-JobFile $file
        $result = Read-ObjectFile (Join-Path $Share "responses\$id.json")
        Assert-Test ($result.nonce -ceq $req.nonce -and $result.state -ceq 'succeeded') 'local ping roundtrip'
        Write-Document $file $req
        Invoke-JobFile $file
        $receipt = Read-ObjectFile (Join-Path $Share "status\jobs\$id.json")
        Assert-Test ($receipt.cached -eq $true) 'identical ID uses saved result'
        $req.nonce = [guid]::NewGuid().ToString('N')
        Write-Document $file $req
        $changed = Get-Digest (Read-Bytes $file $MaxRequest)
        Invoke-JobFile $file
        $conflict = Read-ObjectFile (Join-Path $Share "status\conflicts\$id.$changed.json")
        Assert-Test ($conflict.reason -eq 'id_conflict') 'changed bytes rejected'
        $req.expires_at = $now - 1
        Write-Document $file $req
        $reason = ''
        try { $null = Parse-Request (Read-Bytes $file $MaxRequest) $id } catch { $reason = $_.Exception.Message }
        Assert-Test ($reason -eq 'expired') 'expiry'
        $req.expires_at = $now + 120
        $req.bridge_id = [guid]::NewGuid().ToString('D')
        $reason = ''
        try { $null = Parse-Request ($Utf8.GetBytes((ConvertTo-Json $req -Compress))) $id }
        catch { $reason = $_.Exception.Message }
        Assert-Test ($reason -eq 'wrong_bridge') 'wrong bridge'
        $req.bridge_id = $Bridge
        $req.Remove('nonce')
        $req.op = 'ssh_exec'; $req['target'] = 'not-configured'; $req['script'] = "pwd`n"
        $reason = ''
        try { $null = Parse-Request ($Utf8.GetBytes((ConvertTo-Json $req -Compress))) $id }
        catch { $reason = $_.Exception.Message }
        Assert-Test ($reason -eq 'unknown_target') 'unknown target rejected before SSH'
        $Targets['offline'] = [pscustomobject]@{alias='offline'; destination='offline.invalid'; port=$null}
        $req['target'] = 'offline'
        $req['script'] = "echo " + [char]0x6D4B + [char]0x8BD5 + [char]10
        $fixture = Parse-Request ($Utf8.GetBytes((ConvertTo-Json $req -Compress))) $id
        Assert-Test ($fixture.script -ceq $req['script']) 'UTF-8 script without execution'
        $req['ssh_args'] = 'invalid'
        $reason = ''
        try { $null = Parse-Request ($Utf8.GetBytes((ConvertTo-Json $req -Compress))) $id }
        catch { $reason = $_.Exception.Message }
        Assert-Test ($reason -eq 'unexpected_fields') 'extra SSH parameters rejected'
        $key = [guid]::NewGuid().ToString('D')
        $rec = New-Record $key (Get-Digest $original)
        Write-Document (Join-Path $StartedDir "$key.json") $rec
        Restore-Records
        Flush-Outbox
        $recovered = Read-ObjectFile (Join-Path $Share "responses\$key.json")
        Assert-Test ($recovered.state -eq 'unknown') 'interruption and outbox recovery'
        $memory = [IO.MemoryStream]::new([byte[]]::new(70000))
        $drain = New-Drain $memory
        Read-Drain $drain
        Save-Drain $drain $rec 'stdout'
        $memory.Dispose()
        Assert-Test ($rec.truncated -and $rec.stdout_bytes -eq 70000 -and $rec.stdout.Length -eq $MaxOutput) 'bounded stream'
        Write-Host 'Offline self-test completed. No SSH connection or shared heartbeat was created.'
    } finally {
        if ([IO.Directory]::Exists($testDir)) { [IO.Directory]::Delete($testDir, $true) }
    }
}

if ($SelfTest) { Run-OfflineTest; return }
Load-Config
$ManifestHash = Get-Digest (Read-Bytes (Join-Path $Base 'deployment.ready.json') 65536)
$lockPath = Join-Path $Base 'worker.lock'
$lock = [IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    Initialize-Store
    Restore-Records
    if ([IO.File]::Exists($StopPath)) { [IO.File]::Delete($StopPath) }
    $inbox = [IO.Path]::Combine($Share,'requests')
    $probePending = [bool]$VerifyTargets
    $ignored = @{}
    $retryAt = @{}
    $lastRetry = 0
    Log-Event "Starting $Release user=$UserName instance=$Instance pid=$PID"
    if (![IO.File]::Exists($SshPath)) { Log-Event 'SSH client missing. File channel only.' }
    if (!$Targets.Count) { Log-Event 'No SSH target configured. File channel only.' }
    Write-Host 'To stop after the current job, create stop.request in the local CodexBridge directory.'
    while (![IO.File]::Exists($StopPath)) {
        try {
            if (!$script:IsConnected) {
                Confirm-Share
                foreach ($dir in @('requests','responses','status','status\jobs','status\conflicts')) {
                    if (![IO.Directory]::Exists([IO.Path]::Combine($Share,$dir))) { throw "Missing share directory $dir" }
                }
                Send-Heartbeat -Force
                $script:IsConnected = $true
                Flush-Outbox
                Log-Event 'File channel connected and release verified.'
            }
            if ($probePending) {
                $probePending = $false
                Run-Probes
            }
            Send-Heartbeat
            $files = [IO.Directory]::GetFiles($inbox,'*.json')
            foreach ($file in $files) {
                if ([IO.File]::Exists($StopPath) -or !$script:IsConnected) { break }
                $job = [IO.Path]::GetFileNameWithoutExtension($file)
                if ($job -cnotmatch $IdPattern -or [IO.Path]::GetExtension($file) -cne '.json') { continue }
                if ($retryAt.ContainsKey($job) -and $retryAt[$job] -gt (Now-Seconds)) { continue }
                Confirm-Share
                try {
                    $info = [IO.FileInfo]::new($file)
                    if (!$info.Exists) { continue }
                    if ($info.Length -gt $MaxRequest -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                        if (!$ignored.ContainsKey($job)) {
                            $reject = New-Record $job ''
                            $reject.state = 'rejected'; $reject.reason = 'unsafe_file_or_size'; $reject.ended_at = Now-Seconds
                            $notice = [IO.Path]::Combine($Share,'status','conflicts',"$job.invalid.json")
                            Write-Document $notice $reject -Shared -Replace
                            Log-Event "Oversized or unsafe input $job"
                            $ignored[$job] = $true
                        }
                        continue
                    }
                    Invoke-JobFile $file
                    $retryAt.Remove($job)
                } catch {
                    $retryAt[$job] = (Now-Seconds) + 15
                    Log-Event "Job $job temporarily blocked. $($_.Exception.Message)"
                    $script:IsConnected = $false
                    break
                }
            }
            Start-Sleep -Milliseconds 1200
        } catch {
            if ($script:IsConnected -or !$lastRetry -or (Now-Seconds) -gt ($lastRetry + 30)) {
                Log-Event "Channel or local I/O blocked. $($_.Exception.Message)"
                $lastRetry = Now-Seconds
            }
            $script:IsConnected = $false
            Start-Sleep -Seconds 5
        }
    }
} finally {
    try {
        if ([IO.File]::Exists($StopPath)) { [IO.File]::Delete($StopPath) }
        try { Send-Heartbeat -Force -Stopped } catch { Write-Warning 'Could not publish stopped state.' }
        Log-Event 'Stopped.'
    } finally { $lock.Dispose() }
}
