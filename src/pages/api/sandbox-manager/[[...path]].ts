import type { NextApiRequest, NextApiResponse } from "next";
import { UserError } from "@/lib/agent-sandbox/backend/types";
import { sameLocalUser } from "@/lib/local-peer";
import { listFolders, sandboxManager } from "@/lib/sandbox-manager";
import { fromDashboard } from "@/lib/sandbox-manager-request";

// A Pages API route, because only it gives access to the client's socket.
export const config = { api: { bodyParser: { sizeLimit: "16kb" } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const method = req.method ?? "GET";
  const port = req.socket.localPort;
  if (!fromDashboard(method, req.headers, port)) {
    return res.status(403).json({ error: "Open Sandboxes from the local dashboard." });
  }
  if (!(await sameLocalUser(req.socket, port!))) {
    return res.status(403).json({
      error:
        "Could not verify the browser. Open the dashboard directly in Chrome, Edge, Firefox or Safari under your own user account. Linux needs lsof.",
    });
  }

  const manager = sandboxManager();
  const [name = "", action = ""] = [req.query.path ?? []].flat();
  try {
    switch (`${method} ${name && ":name"}${action && "/" + action}`) {
      case "GET ":
        return res.json(await manager.overview());
      case "GET :name":
        if (name !== "folders") break;
        return res.json(await listFolders(String(req.query.dir ?? "")));
      case "POST ":
        await manager.create(req.body && typeof req.body === "object" ? req.body : {});
        return res.status(202).json({ ok: true });
      case "POST :name/start":
        await manager.start(name);
        return res.status(202).json({ ok: true });
      case "POST :name/stop":
        await manager.stop(name);
        return res.status(202).json({ ok: true });
      case "POST :name/dismiss":
        manager.dismiss(name);
        return res.json({ ok: true });
      case "DELETE :name":
        await manager.remove(name);
        return res.status(202).json({ ok: true });
    }
    return res.status(404).json({ error: "Unknown path" });
  } catch (e) {
    if (e instanceof UserError) return res.status(e.status).json({ error: e.message });
    console.error("Sandbox manager:", e);
    return res.status(500).json({ error: "Unexpected error. See the dashboard terminal." });
  }
}
