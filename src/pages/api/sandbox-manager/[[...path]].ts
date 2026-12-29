import type { NextApiRequest, NextApiResponse } from "next";
import { UserError } from "@/lib/agent-sandbox/backend/types";
import { sameLocalUser } from "@/lib/local-peer";
import { listFolders, sandboxServices } from "@/lib/sandbox-manager";
import { fromDashboard } from "@/lib/sandbox-manager-request";

// A Pages API route, because only it gives access to the client's socket.
export const config = { api: { bodyParser: { sizeLimit: "256kb" } } };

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

  const { manager, editor, access, kits } = sandboxServices();
  const [resource = "", name = "", action = ""] = [req.query.path ?? []].flat();
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const query = (key: string) => [req.query[key] ?? ""].flat()[0];
  const accepted = () => res.status(202).json({ ok: true });
  const done = () => res.json({ ok: true });
  try {
    switch (`${method} ${resource}${name && "/:name"}${action && "/" + action}`) {
      case "GET folders":
        return res.json(await listFolders(query("dir")));

      case "GET sandboxes":
        return res.json(await manager.overview());
      case "POST sandboxes":
        await manager.create(body);
        return accepted();
      case "POST sandboxes/:name/start":
        await manager.start(name);
        return accepted();
      case "POST sandboxes/:name/stop":
        await manager.stop(name);
        return accepted();
      case "POST sandboxes/:name/dismiss":
        manager.dismiss(name);
        return done();
      case "DELETE sandboxes/:name":
        await manager.remove(name);
        return accepted();

      case "GET sandboxes/:name/details":
        return res.json(await editor.details(name));
      case "GET sandboxes/:name/own":
        return res.json(await editor.own(name));
      case "POST sandboxes/:name/ports":
        manager.checkIdle(name);
        await editor.addPort(name, body);
        return done();
      case "DELETE sandboxes/:name/ports":
        manager.checkIdle(name);
        await editor.removePort(name, query("spec"));
        return done();
      case "POST sandboxes/:name/folders":
        manager.checkIdle(name);
        await editor.addFolder(name, body);
        return done();
      case "DELETE sandboxes/:name/folders":
        manager.checkIdle(name);
        await editor.removeFolder(name, query("target"));
        return done();
      case "POST sandboxes/:name/recreate":
        await manager.recreate(name, await editor.prepareRecreate(name, body));
        return accepted();

      case "GET secrets":
        return res.json(await access.secrets());
      case "POST secrets":
        await access.setSecret(body);
        return done();
      case "DELETE secrets":
        await access.removeSecret(query("name"), query("scope"));
        return done();

      case "GET domains":
        return res.json(await access.domains());
      case "POST domains":
        await access.addDomain(body);
        return done();
      case "DELETE domains":
        await access.removeDomain(query("domain"), [req.query.with ?? []].flat());
        return done();

      case "GET network-log":
        return res.json(await access.networkLog());

      case "GET kit-settings":
        return res.json(await kits.settings());
      case "PUT kit-settings/:name":
        await kits.setSetting(name, body.value);
        return done();
      case "DELETE kit-settings/:name":
        await kits.resetSetting(name);
        return done();
      case "POST kit-check":
        return res.json(await kits.inspect(body.kit));

      case "GET env-file":
        return res.json(await kits.envFile(query("dir")));
      case "PUT env-file":
        return res.json(await kits.saveEnvFile(body));
      case "POST env-draft":
        return res.json(kits.draftEnvFile(body));
      case "POST env-check":
        return res.json(await kits.checkEnvFile(body.dir));
    }
    return res.status(404).json({ error: "Unknown path" });
  } catch (e) {
    if (e instanceof UserError) return res.status(e.status).json({ error: e.message });
    console.error("Sandbox manager:", e);
    return res.status(500).json({ error: "Unexpected error. See the dashboard terminal." });
  }
}
