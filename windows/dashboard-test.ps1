# Windows PowerShell 5.1. Exercise only controls created in this process.
$ErrorActionPreference='Stop'
$env:RV_PC=Join-Path $env:ProgramFiles 'RelayVaultPC'
$env:RV_MODE='ui-test'
$env:RV_SETUP=Join-Path $env:TEMP 'RelayVault-UI-Test.exe'
$source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'setup\dashboard.ps1'))
$test=@'
try{
 if(!$installed -or !$paired -or $connect.Enabled){throw 'Unexpected fixture'}
 $form.Show()
 [Windows.Forms.Application]::DoEvents()
 $localTest.PerformClick()
 $remoteTest.PerformClick()
 foreach($label in @($localLabel,$remoteLabel)){
   if($label.Text -notmatch '연결 정상 · 허용 계정 (\d+)개'){throw 'Diagnosis label'}
   Write-Output ('count='+$Matches[1])
 }
 function confirmAction($message){$script:asked++;return $false}
 function Start-Process {throw 'Unexpected process'}
 function note($message){$script:errors++}
 $script:asked=0
 $script:errors=0
 $remove.PerformClick()
 $disconnect.PerformClick()
 if($asked -ne 2 -or $errors){throw 'Cancel'}
 Write-Output 'cancel PASS'
}finally{$form.Close();$form.Dispose()}
'@
$target=$source.LastIndexOf('$form.Dispose()')
if($target -lt 0){throw 'Missing test hook'}
& ([ScriptBlock]::Create($source.Substring(0,$target)+$test))
