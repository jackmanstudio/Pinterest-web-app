import { describe, expect, it, vi } from "vitest";

// Signed-out visitor: every protected endpoint must refuse with 401, never data.
vi.mock("@/lib/server/context", () => {
  class HttpError extends Error {
    constructor(readonly status: number, message: string) {
      super(message);
    }
  }
  return {
    HttpError,
    getRequestContext: async () => {
      throw new HttpError(401, "Sign in required");
    },
    workspaceIdFor: async () => "x",
    workspaceFor: async () => ({ id: "x", niche: "macro" }),
  };
});
vi.mock("@/lib/supabase/admin", () => ({ hasAdminSupabase: () => true, getAdminSupabase: () => ({}), ADMIN_KEY_MISSING_MESSAGE: "no key" }));

const ID = "11111111-1111-4111-8111-111111111111";
const json = (body: unknown) => new Request("http://localhost/x", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, body: JSON.stringify(body) });
const get = (q: string) => new Request(`http://localhost/x?${q}`, { headers: { "x-forwarded-for": "10.2.2.2" } });
const rc = <T,>(p: T) => ({ params: Promise.resolve(p) }) as never;

describe("protected endpoints refuse signed-out requests", () => {
  it("batches", async () => {
    const list = await import("@/app/api/batches/route");
    expect((await list.GET(get("workspace=fashion"))).status).toBe(401);
    expect((await list.POST(json({ workspace: "fashion", keywords: ["chicken curry"], pinsPerKeyword: 3 }))).status).toBe(401);
    const one = await import("@/app/api/batches/[id]/route");
    expect((await one.GET(get("workspace=fashion"), rc({ id: ID }))).status).toBe(401);
    const act = await import("@/app/api/batches/[id]/action/route");
    expect((await act.POST(json({ workspace: "fashion", action: "start" }), rc({ id: ID }))).status).toBe(401);
  });
  it("pins", async () => {
    const pins = await import("@/app/api/pins/route");
    expect((await pins.GET(get("workspace=fashion"))).status).toBe(401);
    const one = await import("@/app/api/pins/[id]/route");
    expect((await one.GET(get("workspace=fashion"), rc({ id: ID }))).status).toBe(401);
    expect((await one.PATCH(json({ workspace: "fashion", title: "x" }), rc({ id: ID }))).status).toBe(401);
    const act = await import("@/app/api/pins/[id]/[action]/route");
    expect((await act.POST(json({ workspace: "fashion" }), rc({ id: ID, action: "approve" }))).status).toBe(401);
  });
  it("publishing queue, history and failures", async () => {
    for (const p of ["publishing-queue", "publishing-history", "publishing-failures"] as const) {
      const m = await import(`@/app/api/${p}/route`);
      expect((await m.GET(get("workspace=fashion"))).status).toBe(401);
    }
    const job = await import("@/app/api/publishing/jobs/[id]/route");
    expect((await job.POST(json({ workspace: "fashion", action: "retry", confirm: true }), rc({ id: ID }))).status).toBe(401);
  });
  it("notifications", async () => {
    const n = await import("@/app/api/notifications/route");
    expect((await n.GET(get(""))).status).toBe(401);
  });
});

describe("input validation", () => {
  it("rejects bad ids, unknown actions and bad quantities before touching data", async () => {
    const act = await import("@/app/api/pins/[id]/[action]/route");
    expect((await act.POST(json({ workspace: "fashion" }), rc({ id: "1 or 1=1", action: "approve" }))).status).toBe(404);
    expect((await act.POST(json({ workspace: "fashion" }), rc({ id: ID, action: "drop_table" }))).status).toBe(404);
    const list = await import("@/app/api/batches/route");
    expect((await list.POST(json({ workspace: "fashion", keywords: ["a b"], pinsPerKeyword: 9 }))).status).toBe(400);
    expect((await list.POST(json({ workspace: "../etc", keywords: ["a b"], pinsPerKeyword: 2 }))).status).toBe(400);
    const one = await import("@/app/api/pins/[id]/route");
    expect((await one.PATCH(json({ workspace: "fashion", link: "javascript:alert(1)" }), rc({ id: ID }))).status).toBe(400);
  });
});
