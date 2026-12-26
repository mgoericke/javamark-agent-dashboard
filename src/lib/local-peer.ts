import { execFile } from "node:child_process";
import type { Socket } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// A same-account port forwarder (including Docker Desktop) is not a browser.
// Names are an extra filter for accidental forwarding, not code signatures.
// A hostile process already running under this account is outside this boundary.
const browserNames = new Set([
  "Codex",
  "Google Chrome",
  "Chromium",
  "Brave Browser",
  "Microsoft Edge",
  "Firefox",
  "Safari",
  "Arc",
  "Vivaldi",
  "Opera",
  "Zen",
  "Orion",
  "com.apple.WebKit.Networking",
  "WebKitNetworkProcess",
  "WebKitNetworkPr",
  "Socket Process",
  "firefox",
  "firefox-esr",
  "chrome",
  "chromium",
  "chromium-browser",
  "brave",
  "brave-browser",
  "msedge",
  "microsoft-edge",
  "vivaldi-bin",
  "opera",
  "zen",
]);

export function browserProcess(name: string) {
  const base = name
    .replace(/\.exe$/i, "")
    .replace(/ \((?:Aperitif|Renderer|Plugin|GPU|Network|Utility)\)$/, "")
    .replace(/ Helper$/, "");
  return browserNames.has(base);
}

// lsof is already restricted to the dashboard uid. Match the CLIENT end
// within the correct process record. The server end is always our own.
export function browserOwnsSocket(
  output: string,
  client: number,
  server: number,
) {
  const target = `n127.0.0.1:${client}->127.0.0.1:${server}`;
  let browser = false;
  for (const field of output.split("\n")) {
    if (field.startsWith("p")) browser = false;
    if (field.startsWith("c")) browser = browserProcess(field.slice(1));
    if (browser && field === target) return true;
  }
  return false;
}

async function ownsConnection(client: number, server: number) {
  if (process.platform === "win32") {
    const ps = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const script = [
      "$ErrorActionPreference='Stop'",
      `$peer=Get-NetTCPConnection -State Established -LocalAddress 127.0.0.1 -RemoteAddress 127.0.0.1 -LocalPort ${client} -RemotePort ${server}`,
      '$proc=Get-CimInstance Win32_Process -Filter "ProcessId=$($peer.OwningProcess)"',
      "$sid=(Invoke-CimMethod -InputObject $proc -MethodName GetOwnerSid).Sid",
      "if ($sid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { $proc.Name }",
    ].join("; ");
    const { stdout } = await run(
      ps,
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 10000 },
    );
    return browserProcess(stdout.trim());
  }
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  const lsof =
    process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof";
  const { stdout } = await run(
    lsof,
    [
      "-nP",
      "+c",
      "0",
      "-a",
      "-u",
      String(uid),
      "-iTCP@127.0.0.1:" + client,
      "-sTCP:ESTABLISHED",
      "-Fpcn",
    ],
    { timeout: 6000 },
  );
  return browserOwnsSocket(stdout, client, server);
}

const connections = new WeakMap<Socket, Promise<boolean>>();
export async function sameLocalUser(
  socket: Socket,
  port: number,
): Promise<boolean> {
  const client = socket.remotePort;
  if (
    !client ||
    socket.destroyed ||
    socket.localPort !== port ||
    socket.remoteAddress !== "127.0.0.1" ||
    socket.localAddress !== "127.0.0.1"
  )
    return false;
  let check = connections.get(socket);
  if (!check) {
    check = ownsConnection(client, port).catch(() => false);
    connections.set(socket, check);
  }
  const verified = await check;
  if (!verified) connections.delete(socket);
  return verified && !socket.destroyed;
}
