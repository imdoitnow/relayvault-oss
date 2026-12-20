// Windows PowerShell 5.1 exposes the .NET Framework pipe ACL constructors.
// Fixed code only. Requests and replies travel on redirected streams, never argv.
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { workerEnv } from "./device-worker.mjs";

// Keep the installer preflight independent of npm packages.
const sid = /^S-1-5-21-(?:[1-9][0-9]{0,9}-){3}[1-9][0-9]{0,9}$/;
const serviceSid = /^S-1-5-80-(?:[0-9]{1,10}-){4}[0-9]{1,10}$/;
export function peers(owner, agent) {
  if (
    typeof owner !== "string" ||
    typeof agent !== "string" ||
    (!sid.test(owner) && !serviceSid.test(owner)) ||
    !sid.test(agent) ||
    owner === agent
  )
    throw Error("Separate users required");
}

const prelude = String.raw`
$ErrorActionPreference='Stop'
$me=[Security.Principal.WindowsIdentity]::GetCurrent()
# A filtered administrator token can hide deny-only groups from Identity.Groups.
if ($env:RV_OWNER -like 'S-1-5-80-*') {
  $known=[Security.Principal.NTAccount]::new('NT SERVICE','RelayVaultPC').Translate([Security.Principal.SecurityIdentifier])
  if ($known.Value -cne $env:RV_OWNER) {throw 'Unknown service'}
  if ([Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Elevated'}
} else {
$groups=& "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh
if ($LASTEXITCODE -ne 0 -or !$groups -or $groups -match '"S-1-5-32-544"') {throw 'Standard user required'}
}
$sid=$me.User
`;
const pipe = String.raw`
$name='RelayVault-PC-'+$env:RV_OWNER+'-'+$env:RV_AGENT
$rights=[IO.Pipes.PipeAccessRights]'ReadData,WriteData,ReadPermissions,Synchronize'
function Send-Line($p,$text) {
  $bytes=[Text.Encoding]::ASCII.GetBytes($text+[char]10)
  $p.Write($bytes,0,$bytes.Length)
  $p.Flush()
}
function Read-Line($p,$limit) {
  $s=[Text.StringBuilder]::new()
  while($s.Length -le $limit) {
    $b=$p.ReadByte()
    if($b -eq 10){return $s.ToString()}
    if($b -lt 32 -or $b -gt 126){throw 'Invalid message'}
    [void]$s.Append([char]$b)
  }
  throw 'Size'
}
`;
const server =
  pipe +
  String.raw`
if ($sid.Value -cne $env:RV_OWNER) {throw 'Owner'}
$agent=[Security.Principal.SecurityIdentifier]::new($env:RV_AGENT)
$acl=[IO.Pipes.PipeSecurity]::new()
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true,$false)
$network=[Security.Principal.SecurityIdentifier]::new('S-1-5-2')
$acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($network,'FullControl','Deny'))
$acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($sid,'FullControl','Allow'))
# Windows checks FILE_READ_ATTRIBUTES during Connect, even for explicit data rights.
$access=$rights -bor [IO.Pipes.PipeAccessRights]::ReadAttributes
$acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($agent,$access,'Allow'))
$parent=[Diagnostics.Process]::GetProcessById([int]$env:RV_PARENT)
$p=[IO.Pipes.NamedPipeServerStream]::new($name,'InOut',1,'Byte','Asynchronous',8192,8192,$acl)
try {
  [Console]::WriteLine('ready')
  $wait=$p.BeginWaitForConnection($null,$null)
  while(!$wait.AsyncWaitHandle.WaitOne(1000)){if($parent.HasExited){throw 'Closed'}}
  $p.EndWaitForConnection($wait)
  [Console]::WriteLine('connected')
  $request=Read-Line $p 32768
  $peer=[Security.Principal.NTAccount]::new($p.GetImpersonationUserName()).Translate([Security.Principal.SecurityIdentifier])
  if($peer.Value -cne $agent.Value){throw 'Peer'}
  [Console]::WriteLine($request)
  $reply=[Console]::ReadLine()
  if(!$reply){throw 'Closed'}
  Send-Line $p $reply
  $p.WaitForPipeDrain()
} finally { $p.Dispose() }
`;
const client =
  pipe +
  String.raw`
if ($sid.Value -cne $env:RV_AGENT) {throw 'Agent'}
$p=[IO.Pipes.NamedPipeClientStream]::new('.',$name,$rights,'None','Identification','None')
try {
  $p.Connect(5000)
  if ($p.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $env:RV_OWNER){throw 'Owner'}
  Send-Line $p ([Console]::ReadLine())
  [Console]::WriteLine((Read-Line $p 131072))
} finally { $p.Dispose() }
`;
function args(code, env = {}) {
  if (process.platform !== "win32") throw Error("Windows only");
  return [
    join(
      process.env.SystemRoot,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(prelude + code, "utf16le").toString("base64"),
    ],
    { windowsHide: true, env: { ...workerEnv(process.env), ...env } },
  ];
}
export function windowsCheck(code = "", env = {}) {
  const result = spawnSync(
    ...args(code + "\n[Console]::Write($sid.Value)", env),
  );
  if (result.status !== 0)
    throw Error("Check standard user and folder permissions");
  return result.stdout.toString().trim();
}
export function serviceIdentity(owner) {
  if (!serviceSid.test(owner)) throw Error();
  return windowsCheck("", { RV_OWNER: owner });
}
function start(code, owner, agent) {
  peers(owner, agent);
  const child = spawn(
    ...args(code, {
      RV_OWNER: owner,
      RV_AGENT: agent,
      RV_PARENT: String(process.pid),
    }),
  );
  child.stderr.resume();
  child.stdin.on("error", () => child.kill());
  return child;
}
const encode = (obj) =>
  Buffer.from(JSON.stringify(obj)).toString("base64") + "\n";
const parse = (line) => JSON.parse(Buffer.from(line, "base64").toString());
export function pcWorker(owner, agent) {
  return (op) =>
    new Promise((resolve, reject) => {
      const child = start(client, owner, agent);
      const timer = setTimeout(() => child.kill(), 70000);
      let output = "";
      child.stdout.on("data", (data) => (output += data));
      child.once("error", reject);
      child.once("close", (code) => {
        clearTimeout(timer);
        try {
          if (code !== 0) throw Error();
          const reply = parse(output);
          if (!reply.ok) throw Error();
          resolve(reply.value);
        } catch {
          reject(Error("Local device unavailable or denied"));
        }
      });
      child.stdin.end(encode(op));
    });
}

export async function servePC(owner, agent, dispatch, signal, ready) {
  while (!signal.aborted) {
    const child = start(server, owner, agent);
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
    let connected = false;
    let timer = setTimeout(stop, 15000);
    const closed = new Promise((resolve) => {
      child.once("error", stop);
      child.once("close", resolve);
    });
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        if (line === "ready") {
          clearTimeout(timer);
          ready?.();
          ready = undefined;
        } else if (line === "connected") {
          connected = true;
          timer = setTimeout(stop, 65000);
        } else {
          try {
            const value = await dispatch(parse(line));
            if (!signal.aborted) child.stdin.end(encode({ ok: true, value }));
          } catch {
            child.stdin.end(encode({ ok: false }));
          }
        }
      }
      await closed;
      if (!connected && !signal.aborted)
        throw Error("Cannot open private pipe");
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      stop();
    }
  }
}
