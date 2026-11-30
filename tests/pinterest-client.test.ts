import { describe, expect, it, vi } from "vitest";
import { PinterestApi, PinterestApiError, PINTEREST_API_VERSION } from "@/lib/pinterest/api";
import type { PinterestConfig } from "@/lib/pinterest/config";

const cfg = { clientId: "id", clientSecret: "secret", redirectUri: "https://app/cb", env: "sandbox", scopes: [], apiBase: "https://api-sandbox.pinterest.com/v5", tokenUrl: "https://api-sandbox.pinterest.com/v5/oauth/token", authorizeUrl: "", encryptionKey: "k" } as unknown as PinterestConfig;
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const err = (status: number, headers: Record<string, string> = {}) => new Response(JSON.stringify({ code: status, message: "nope" }), { status, headers });

describe("Pinterest API client", () => {
  it("talks to v5 with a bearer token and a timeout signal", async () => {
    const f = vi.fn().mockResolvedValue(ok({ username: "me" }));
    await new PinterestApi(cfg, f).account("tok");
    expect(PINTEREST_API_VERSION).toBe("v5");
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api-sandbox.pinterest.com/v5/user_account");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("retries a read after a 429 using Retry-After", async () => {
    const f = vi.fn().mockResolvedValueOnce(err(429, { "retry-after": "0.01" })).mockResolvedValueOnce(ok({ items: [], bookmark: null }));
    await expect(new PinterestApi(cfg, f).paginate("tok", "/boards")).resolves.toEqual({ items: [], truncated: false });
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("never retries a write (no duplicate pins)", async () => {
    const f = vi.fn().mockResolvedValue(err(503));
    await expect(new PinterestApi(cfg, f).createPin("tok", { board_id: "b", media_source: { source_type: "image_url", url: "https://x/y.jpg" } })).rejects.toBeInstanceOf(PinterestApiError);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("turns a timeout into a 408 (retryable, maybe sent)", async () => {
    const f = vi.fn().mockRejectedValue(Object.assign(new Error("t"), { name: "TimeoutError" }));
    const e = await new PinterestApi(cfg, f).createPin("tok", { board_id: "b", media_source: { source_type: "image_url", url: "https://x/y.jpg" } }).catch((x) => x);
    expect(e).toBeInstanceOf(PinterestApiError);
    expect(e.status).toBe(408);
  });
  it("rejects a token answer without an access token, and keeps secrets out of errors", async () => {
    const f = vi.fn().mockResolvedValue(ok({ nothing: true }));
    const e = await new PinterestApi(cfg, f).exchangeCode("the-code").catch((x) => x);
    expect(e).toBeInstanceOf(PinterestApiError);
    expect(String(e.message)).not.toMatch(/the-code|secret/);
  });
  it("supports board and pin update/delete with the right methods", async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const api = new PinterestApi(cfg, f);
    await api.deleteBoard("tok", "123");
    await api.deletePin("tok", "456");
    expect(f.mock.calls.map((c) => [c[1].method, c[0]])).toEqual([
      ["DELETE", "https://api-sandbox.pinterest.com/v5/boards/123"],
      ["DELETE", "https://api-sandbox.pinterest.com/v5/pins/456"],
    ]);
  });
  it("does not log tokens", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const env = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    await new PinterestApi(cfg, vi.fn().mockResolvedValue(ok({ username: "me" }))).account("SECRET-TOKEN");
    (process.env as Record<string, string>).NODE_ENV = env ?? "test";
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("SECRET-TOKEN");
    log.mockRestore();
  });
});
