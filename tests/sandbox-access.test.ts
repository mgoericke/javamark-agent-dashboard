import { expect, it, vi } from "vitest";
import { createSandboxAccess, type SbxRule } from "../src/lib/sandbox-access";

const rule = (resources: string[], extra: Partial<SbxRule> = {}): SbxRule => ({
  resource_type: "network", decision: "allow", scope: "global", editable: true, resources, ...extra,
});
function setup(rules: SbxRule[] = []) {
  const secret = (name: string, scope = "global") => ({ name, scope, hint: "abc…", hosts: [], updatedAt: "" });
  const backend = {
    listSecrets: vi.fn(async () => [secret("github"), secret("mcp:idea-safe:token")]),
    setSecret: vi.fn(async (name: string) => secret(name)),
    removeSecret: vi.fn(async () => {}),
    listDomains: vi.fn(async () => [{ domain: "a.example", builtin: false }, { domain: "default.example", builtin: true }]),
    addDomain: vi.fn(async (domain: string) => ({ domain, builtin: false })),
    removeDomain: vi.fn(async () => {}),
    networkLog: vi.fn(async () => []),
  };
  return { backend, access: createSandboxAccess(backend, async () => rules) };
}

it("passes a secret on unchanged and splits its hosts", async () => {
  const { backend, access } = setup();
  await access.setSecret({ name: " NEXUS_TOKEN ", value: " with spaces ", hosts: "a.example, *.b.example", scope: "box" });
  expect(backend.setSecret).toHaveBeenCalledWith("NEXUS_TOKEN", " with spaces ", ["a.example", "*.b.example"], "box");
  await access.setSecret({ name: "github", value: "12345678" });
  expect(backend.setSecret).toHaveBeenLastCalledWith("github", "12345678", [], "global");
});

it("never touches the secrets sbx manages for MCP servers", async () => {
  const { backend, access } = setup();
  expect((await access.secrets()).map((s) => s.internal)).toEqual([false, true]);
  await expect(access.removeSecret("mcp:idea-safe:token", "global")).rejects.toThrow(/manages/);
  await expect(access.setSecret({ name: "mcp:x", value: "12345678" })).rejects.toThrow(/manages/);
  expect(backend.removeSecret).not.toHaveBeenCalled();
  expect(backend.setSecret).not.toHaveBeenCalled();
});

it("removes domains that share a rule only if the user knew about all of them", async () => {
  const { backend, access } = setup([
    rule(["a.example", "scoped.example"], { scope: "sandbox:box" }),
    rule(["a.example", "fixed.example"], { editable: false }),
    rule(["a.example", "b.example"]),
  ]);
  expect(await access.domains()).toEqual([
    { domain: "a.example", builtin: false, together: ["b.example"] },
    { domain: "default.example", builtin: true, together: [] },
  ]);
  await expect(access.removeDomain("a.example", [])).rejects.toMatchObject({ status: 409 });
  expect(backend.removeDomain).not.toHaveBeenCalled();
  await access.removeDomain("a.example", ["b.example"]);
  expect(backend.removeDomain).toHaveBeenCalledWith("a.example");
});
