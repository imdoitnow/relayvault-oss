import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// Test the installed access masks on a disposable pipe, never the real service.
test(
  "Windows pipe grants metadata reads without granting instance creation",
  { skip: process.platform !== "win32" },
  () => {
    const source = readFileSync(
      new URL("./scripts/pc-pipe.mjs", import.meta.url),
      "utf8",
    );
    const rights = source.match(
      /^\$rights=\[IO.Pipes.PipeAccessRights\]'[a-zA-Z,]+'$/m,
    );
    const access = source.match(
      /^\$access=\$rights -bor \[IO.Pipes.PipeAccessRights\]::ReadAttributes$/m,
    );
    assert.ok(rights && access);
    const script = String.raw`
 $ErrorActionPreference='Stop'
 ${rights[0]}
 ${access[0]}
 if([int]$access -ne 0x120083){throw 'Unexpected rights'}
 $name='RelayVault-test-'+[guid]::NewGuid().ToString('N')
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
 $acl=[IO.Pipes.PipeSecurity]::new()
 $acl.SetAccessRuleProtection($true,$false)
 $acl.SetOwner($sid)
 $acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($sid,'FullControl','Allow'))
 $server=[IO.Pipes.NamedPipeServerStream]::new($name,'InOut',1,'Byte','Asynchronous',8192,8192,$acl,'None','ChangePermissions')
 try{
   $acl=$server.GetAccessControl()
   $acl.SetAccessRule([IO.Pipes.PipeAccessRule]::new($sid,$access,'Allow'))
   $server.SetAccessControl($acl)
   $wait=$server.BeginWaitForConnection($null,$null)
   $client=[IO.Pipes.NamedPipeClientStream]::new('.',$name,$rights,'None','Identification','None')
   try{
     $client.Connect(3000)
     $server.EndWaitForConnection($wait)
     if(!$client.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Equals($sid)){throw 'Owner'}
   } finally {$client.Dispose()}
 } finally {$server.Dispose()}
 `;
    const result = spawnSync(
      join(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      [
        "-NonInteractive",
        "-NoProfile",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { timeout: 15000, windowsHide: true },
    );
    assert.equal(result.status, 0);
  },
);
