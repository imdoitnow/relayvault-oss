$ErrorActionPreference='Stop'
try {[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)} catch {}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$exe=$env:RV_SETUP
$pc=$env:RV_PC
$base=[Environment]::GetFolderPath('LocalApplicationData')
$device=Join-Path $base 'RelayVault\device.dpapi'
$managed=Join-Path $base 'RelayVaultRemote'
$legacy=Join-Path ([Environment]::GetFolderPath('UserProfile')) 'RelayVault-client'
$portable=Join-Path ([Environment]::GetFolderPath('UserProfile')) 'RelayVault-Connect'
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\RelayVaultPC'
$link=Join-Path ([Environment]::GetFolderPath('Programs')) 'RelayVault PC.lnk'
function note($message) {
 [void][Windows.Forms.MessageBox]::Show($form,$message,'RelayVault','OK','Information')
}
function confirmAction($message) {
 return [Windows.Forms.MessageBox]::Show($form,$message,'RelayVault','YesNo','Warning','Button2') -eq 'Yes'
}
function registration {
 $cli=Get-Command codex.exe,codex.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
 if(!$cli){throw 'Codex CLI'}
 $rows=(& $cli.Source mcp list --json 2>$null | Out-String | ConvertFrom-Json)
 if($LASTEXITCODE -ne 0){throw 'Codex MCP'}
 return $rows
}
function check($local) {
 $id=if($local){'relayvault-pc'}else{'relayvault-browser'}
 $row=@(registration | Where-Object {$_.name -eq $id})
 if($row.Count -ne 1 -or !$row[0].enabled){throw 'MCP'}
 $t=$row[0].transport
 if($t.type -ne 'stdio' -or $t.args.Count -ne 2 -or $t.args[1] -ne 'serve'){throw 'MCP'}
 if($local){
   $dir=$pc
   $entry='scripts\pc-client.mjs'
 }else{
   $entry='scripts\windows.mjs'
   $dir=if($t.args[0] -eq (Join-Path $managed $entry)){$managed}elseif($t.args[0] -eq (Join-Path $portable $entry)){$portable}else{$legacy}
 }
 if($t.args[0] -ne (Join-Path $dir $entry)){throw 'path'}
 $node=Join-Path $dir 'node.exe'
 if($dir -eq $legacy -or $dir -eq $portable){$node=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source}
 if($t.command -ne $node){throw 'node'}
 return @{node=$node;entry=$t.args[0];dir=$dir}
}
function diagnose($local) {
 $c=check $local
 $info=New-Object Diagnostics.ProcessStartInfo
 $info.FileName=$c.node
 $info.WorkingDirectory=$c.dir
 $info.Arguments='--input-type=module - "'+$c.entry+'"'
 $info.UseShellExecute=$false
 $info.CreateNoWindow=$true
 $info.RedirectStandardInput=$info.RedirectStandardOutput=$info.RedirectStandardError=$true
 $proc=[Diagnostics.Process]::Start($info)
 try{
  $proc.BeginErrorReadLine()
  $output=$proc.StandardOutput.ReadToEndAsync()
  $proc.StandardInput.WriteLine("import {checkDevice} from './scripts/device.mjs'; try {console.log((await checkDevice(process.argv[2])).length)} catch {process.exitCode=1}")
  $proc.StandardInput.Close()
  if(!$proc.WaitForExit(85000)){$proc.Kill();throw 'timeout'}
  $out=$output.Result.Trim()
  if($proc.ExitCode -ne 0 -or $out -notmatch '^\d+$'){throw 'list'}
  return $out
 }finally{$proc.Dispose()}
}
function remoteIdentity {
 $c=check $false
 $info=New-Object Diagnostics.ProcessStartInfo
 $info.FileName=$c.node
 $info.WorkingDirectory=$c.dir
 $info.Arguments='"'+$c.entry+'" identity'
 $info.UseShellExecute=$false
 $info.CreateNoWindow=$true
 $info.RedirectStandardOutput=$info.RedirectStandardError=$true
 $info.StandardOutputEncoding=[Text.Encoding]::UTF8
 $proc=[Diagnostics.Process]::Start($info)
 try{
  $proc.BeginErrorReadLine()
  $output=$proc.StandardOutput.ReadToEndAsync()
  if(!$proc.WaitForExit(35000)){$proc.Kill();throw 'timeout'}
  $text=$output.Result.Trim()
  if($proc.ExitCode -eq 0 -and $text -match '^서비스 계정 · .{1,65} · [a-f0-9]{12}$'){return $text}
  return '기기 이름과 ID 확인 불가 · 연결 도구 버전을 확인하세요'
 }finally{$proc.Dispose()}
}
function refreshView {
 $script:installed=Test-Path -LiteralPath (Join-Path $pc 'identity.json')
 $script:paired=Test-Path -LiteralPath $device
 $svc=Get-Service -Name RelayVaultPC -ErrorAction SilentlyContinue
 $localLabel.Text=if(!$installed){'설치되지 않음'}elseif($svc.Status -eq 'Running'){'서비스 실행 중 · 승인 상태는 연결 진단에서 확인'}else{'서비스 중지 또는 확인 불가'}
 $identityLabel.Text=''
 $remoteLabel.Text=if($paired){'기기 등록 파일 있음 · 서버 연결은 진단에서 확인'}else{'기기 등록 파일 없음 · 기존 HTTPS 서버가 필요합니다'}
 $open.Text=if($installed){'웹 관리 열기'}else{'PC 볼트 설치'}
 $localTest.Enabled=$remove.Enabled=$shortcut.Enabled=$installed
 $remoteTest.Enabled=$disconnect.Enabled=$paired
 $connect.Enabled=!$paired
}
function runCheck($local) {
 $target=if($local){$localLabel}else{$remoteLabel}
 if(!$local){try{$identityLabel.Text=remoteIdentity}catch{$identityLabel.Text='기기 정보 확인 불가'}}
 $target.Text='연결 확인 중…'
 $target.Refresh()
 try {
   $n=diagnose $local
   $target.Text="연결 정상 · 허용 계정 "+$n+"개"
   if($n -eq '0'){$target.Text+=' · 관리 화면에서 계정별 권한을 부여하세요'}
 }catch{
   $target.Text='진단 실패 · Codex 등록 경로와 기기 승인, 서비스 상태를 확인하세요'
 }
}
function addLinks {
 $shell=New-Object -ComObject WScript.Shell
 $s=$shell.CreateShortcut($link)
 $s.TargetPath=$exe
 $s.Arguments='manage'
 $s.Save()
 $reg=New-Item -Path $key -Force
 Set-ItemProperty -LiteralPath $key -Name DisplayName -Value 'RelayVault PC'
 Set-ItemProperty -LiteralPath $key -Name UninstallString -Value ('"'+$exe+'" uninstall-ui')
}
function removeLocal {
 if(!$installed -or !(confirmAction "이 PC의 볼트와 암호화 키를 영구 삭제할까요? 원격 연결은 유지됩니다. 관리 창과 Codex를 먼저 닫으세요. 다음 창에서 DELETE를 입력해야 삭제됩니다.")){return}
 try {
   $rows=registration
   $exists=@($rows | Where-Object {$_.name -eq 'relayvault-pc'}).Count -gt 0
   if($exists){
     [void](check $true)
     $p=Start-Process -FilePath $exe -ArgumentList 'unregister' -Wait -PassThru
     if($p.ExitCode -ne 0){throw 'unregister'}
   }
   $p=Start-Process -FilePath $exe -ArgumentList 'remove' -Wait -PassThru
   if($p.ExitCode -ne 0){
     if($exists -and (Test-Path -LiteralPath (Join-Path $pc 'identity.json'))){Start-Process -FilePath $exe -ArgumentList 'register'}
     throw 'remove'
   }
   if(Test-Path -LiteralPath $link){Remove-Item -LiteralPath $link}
   if(Test-Path -LiteralPath $key){Remove-Item -LiteralPath $key}
   note 'PC 볼트를 제거했습니다. 설치 파일은 별도로 삭제할 수 있습니다.'
 }catch{note '제거가 취소되었거나 완료되지 않았습니다. 서비스와 Codex 등록을 확인하세요.'}
 refreshView
}
$form=New-Object Windows.Forms.Form
$form.Text='RelayVault  |  연결 관리'
$form.Font=New-Object Drawing.Font('Malgun Gothic',10)
$form.ClientSize=New-Object Drawing.Size(610,410)
$form.StartPosition='CenterScreen'
$form.FormBorderStyle='FixedDialog'
$form.MaximizeBox=$false
$form.BackColor=[Drawing.Color]::White
function control($kind,$caption,$x,$y,$w,$h,$fn){
 $b=New-Object ('Windows.Forms.'+$kind)
 $b.Text=$caption
 $b.SetBounds($x,$y,$w,$h)
 if($fn){$b.Add_Click($fn);$b.UseVisualStyleBackColor=$true}
 $form.Controls.Add($b)
 return $b
}
[void](control Label '이 PC의 볼트   /   Windows 서비스' 24 22 560 26)
$localLabel=control Label '' 24 55 570 30
$open=control Button '' 24 90 132 39 {
 if($installed){Start-Process -FilePath $exe -ArgumentList 'manage'}
 else{Start-Process -FilePath $exe -ArgumentList 'install' -Wait;refreshView;if($installed){addLinks}}
}
$localTest=control Button '연결 진단' 165 90 112 39 {runCheck $true}
$shortcut=control Button '시작 메뉴에 등록' 286 90 161 39 {
 try{addLinks;note '시작 메뉴 및 설치된 앱에 등록했습니다. 이 설치 파일은 이동하거나 삭제하지 마세요.'}catch{note '등록에 실패했습니다.'}
}
$remove=control Button 'PC 볼트 제거' 456 90 130 39 {removeLocal}
[void](control Label '원격 볼트   /   Codex 연결 도구만 사용' 24 168 565 26)
$remoteLabel=control Label '' 24 202 570 30
$connect=control Button '새 기기 연결' 24 237 132 39 {Start-Process -FilePath $exe -ArgumentList 'remote' -Wait;refreshView}
$remoteTest=control Button '연결 진단' 165 237 112 39 {runCheck $false}
$disconnect=control Button '원격 연결 해제' 286 237 161 39 {
 try{
  $c=check $false
  $identityLabel.Text=remoteIdentity
  if(!(confirmAction ($identityLabel.Text + [Environment]::NewLine + '원격 관리 화면에서 ID를 대조해 이 기기만 폐기하세요. 이 PC의 원격 MCP 등록과 기기 토큰을 삭제할까요? 서버 계정과 브라우저 세션은 유지됩니다.'))){return}
  & $c.node $c.entry disconnect | Out-Null
  if($LASTEXITCODE -ne 0){throw 'disconnect'}
  refreshView
  note '이 PC의 원격 연결을 해제했습니다.'
 }catch{note '기존 클라이언트 경로 및 Codex 등록을 확인하세요. 원래 클라이언트에서도 해제할 수 있습니다.'}
}
$identityLabel=control Label '' 24 279 565 35
$identityLabel.UseMnemonic=$false
[void](control Label '테스트 계정 전용  ·  두 볼트의 계정과 권한은 서로 공유되지 않습니다.' 24 315 570 32)
[void](control Button '새로 고침' 456 354 130 36 {refreshView})
refreshView
switch($env:RV_MODE){
 'diagnose' {foreach($local in @($true,$false)){try{$n=diagnose $local;Write-Output "local=$local count=$n"}catch{$reason=$_.Exception.Message;if($reason -notin @('list','timeout','node','path','MCP','Codex MCP','Codex CLI')){$reason="line "+$_.InvocationInfo.ScriptLineNumber};Write-Output "local=$local failed $reason";$script:bad=$true}};if($bad){exit 1}}
 'ui-test' {if($connect.Enabled -eq $paired -or $localTest.Enabled -ne $installed){exit 1};Write-Output "installed=$installed paired=$paired controls=$($form.Controls.Count)"}
 'uninstall-ui' {removeLocal}
 default {[void]$form.ShowDialog()}
}
$form.Dispose()
