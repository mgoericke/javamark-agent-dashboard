import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/integrations/route";
import { integrations } from "@/lib/integrations";

vi.mock("@/lib/integrations", () => ({
  integrations: vi.fn(async () => ({ mirror: false })),
}));
describe("host discovery endpoint", () => {
  function request(host: string, site = "same-origin") {
    return GET(
      new Request("http://127.0.0.1/api/integrations", {
        headers: { host, "sec-fetch-site": site },
      }),
    );
  }
  it("rejects nonlocal hosts and cross-site browser requests before discovery", async () => {
    expect((await request("localhost.example.com")).status).toBe(403);
    expect((await request("127.0.0.1:3744", "cross-site")).status).toBe(403);
    expect(integrations).not.toHaveBeenCalled();
  });
  it("returns uncached metadata on loopback", async () => {
    const r = await request("127.0.0.1:3744");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(await r.json()).toEqual({ mirror: false });
  });
});
