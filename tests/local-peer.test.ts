import { expect, it } from "vitest";
import { Socket } from "node:net";
import {
  browserOwnsSocket,
  browserProcess,
  sameLocalUser,
} from "../src/lib/local-peer";

it("requires a browser on the client end of the exact loopback connection", () => {
  const server = "p1\ncnode\nf54\nn127.0.0.1:3744->127.0.0.1:59167\n";
  const client =
    "p2\ncGoogle Chrome Helper (Aperitif)\nf22\nn127.0.0.1:59167->127.0.0.1:3744\n";
  expect(browserOwnsSocket(server + client, 59167, 3744)).toBe(true);
  expect(browserOwnsSocket(server + client, 3744, 59167)).toBe(false);
  expect(browserOwnsSocket(server + client, 59167, 3745)).toBe(false);
  for (const name of [
    "com.docker.backend",
    "gvproxy",
    "pasta",
    "ssh",
    "curl",
    "node",
  ]) {
    expect(
      browserOwnsSocket(
        "p9\ncSafari\n" +
          client.replace("Google Chrome Helper (Aperitif)", name),
        59167,
        3744,
      ),
    ).toBe(false);
  }
});

it("recognizes desktop browser helpers and rejects unknown Windows processes", () => {
  for (const name of [
    "Codex (Aperitif)",
    "Google Chrome Helper",
    "com.apple.WebKit.Networking",
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
  ]) {
    expect(browserProcess(name)).toBe(true);
  }
  expect(browserProcess("com.docker.backend.exe")).toBe(false);
  expect(browserProcess("chrome.exe.proxy")).toBe(false);
});

it("refuses a connection without local endpoint data", async () => {
  const s = new Socket();
  expect(await sameLocalUser(s, 3744)).toBe(false);
  s.destroy();
  expect(await sameLocalUser(s, 3744)).toBe(false);
});
