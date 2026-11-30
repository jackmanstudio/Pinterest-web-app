import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cancelJob, deleteFailedPin, historyCsvRows, HISTORY_CSV_HEADER, pinUrl, rescheduleJob, retryJob } from "@/lib/workflow/queue";
import { toCsv } from "@/lib/tools/csv";

type Op = { table: string; op: string; filters: [string, string, unknown][]; payload?: unknown };
type Handler = (o: Op) => { data?: unknown; error?: { message: string; code?: string } | null };

/** Minimal chainable stand-in for the Supabase client: every finished query goes to `handler`. */
function fakeDb(handler: Handler) {
  const log: Op[] = [];
  const from = (table: string) => {
    const o: Op = { table, op: "select", filters: [] };
    const b: Record<string, unknown> = {};
    const chain = (name: string) => (...args: unknown[]) => {
      if (["update", "insert", "delete"].includes(name)) { o.op = name; o.payload = args[0]; }
      if (["eq", "neq", "in", "is", "gte", "lte"].includes(name)) o.filters.push([name, args[0] as string, args[1]]);
      return b;
    };
    for (const m of ["select", "eq", "neq", "in", "is", "gte", "lte", "order", "limit", "update", "insert", "delete", "maybeSingle", "single"]) b[m] = chain(m);
    b.then = (res: (v: unknown) => void) => { log.push(o); const r = handler(o); res({ data: r.data ?? null, error: r.error ?? null }); };
    return b;
  };
  return { db: { from } as unknown as SupabaseClient, log };
}
const f = (o: Op, k: string) => o.filters.find((x) => x[1] === k)?.[2];
const ctx = { workspaceId: "ws1", actorId: "u1" };
const conn = { connected: true, active: true, scopes: ["boards:read", "boards:write", "pins:read", "pins:write"] };
const draft = { id: "d1", status: "approved", title: "T", description: "D", alt_text: "A", image_status: "ready", image_path: "ws1/d1.jpg", image_source: "ai", link: null, external_pin_id: null };

describe("publishing queue actions", () => {
  it("retry makes a new job for an approved pin on the account's own board", async () => {
    const { db, log } = fakeDb((o) => {
      if (o.table === "publish_jobs" && o.op === "select") return { data: { id: "j1", workspace_id: "ws1", draft_id: "d1", board_id: "b1", status: "failed" } };
      if (o.table === "pin_drafts" && o.op === "select") return { data: draft };
      if (o.table === "pinterest_boards") return { data: { board_id: "b1", name: "Recipes" } };
      if (o.table === "publish_jobs" && o.op === "insert") return { data: { id: "j2" } };
      if (o.table === "pin_drafts" && o.op === "update") return { data: [{ id: "d1" }] };
      return {};
    });
    const out = await retryJob(db, { ...ctx, connection: conn }, "j1");
    expect(out.jobId).toBe("j2");
    const ins = log.find((o) => o.table === "publish_jobs" && o.op === "insert")!;
    expect(ins.payload).toMatchObject({ workspace_id: "ws1", draft_id: "d1", board_id: "b1", board_name: "Recipes" });
  });
  it("retry refuses another account's job", async () => {
    const { db } = fakeDb(() => ({ data: null }));
    await expect(retryJob(db, { ...ctx, connection: conn }, "jX")).rejects.toThrow(/not found/);
  });
  it("retry refuses a board that isn't on the connected account", async () => {
    const { db } = fakeDb((o) => {
      if (o.table === "publish_jobs") return { data: { id: "j1", workspace_id: "ws1", draft_id: "d1", board_id: "b9", status: "failed" } };
      if (o.table === "pin_drafts") return { data: draft };
      return { data: null };
    });
    await expect(retryJob(db, { ...ctx, connection: conn }, "j1")).rejects.toThrow(/board/);
  });
  it("retry refuses an already published pin and a lost connection", async () => {
    const mk = (d: object) => fakeDb((o) => (o.table === "publish_jobs" ? { data: { id: "j1", workspace_id: "ws1", draft_id: "d1", board_id: "b1", status: "failed" } } : o.table === "pin_drafts" ? { data: { ...draft, ...d } } : { data: null })).db;
    await expect(retryJob(mk({ external_pin_id: "123" }), { ...ctx, connection: conn }, "j1")).rejects.toThrow(/already published/);
    await expect(retryJob(mk({}), { ...ctx, connection: { ...conn, active: false } }, "j1")).rejects.toThrow();
  });
  it("only waiting jobs can be rescheduled, and not into the past", async () => {
    const { db } = fakeDb((o) => (o.op === "select" ? { data: { id: "j1", workspace_id: "ws1", draft_id: "d1", board_id: "b1", status: "running" } } : {}));
    await expect(rescheduleJob(db, ctx, "j1", new Date(Date.now() + 3600_000).toISOString())).rejects.toThrow(/waiting/);
    const q = fakeDb((o) => (o.op === "select" ? { data: { id: "j1", workspace_id: "ws1", draft_id: "d1", board_id: "b1", status: "queued" } } : { data: [{ id: "j1" }] }));
    await expect(rescheduleJob(q.db, ctx, "j1", new Date(Date.now() - 60_000).toISOString())).rejects.toThrow();
    await expect(rescheduleJob(q.db, ctx, "j1", new Date(Date.now() + 3600_000).toISOString())).resolves.toBeTruthy();
  });
  it("cancel only touches a queued job (a publishing one is left alone)", async () => {
    const { db, log } = fakeDb((o) => (o.op === "select" ? { data: { id: "j1", workspace_id: "ws1", draft_id: "d1", board_id: "b1", status: "running" } } : { data: [] }));
    await expect(cancelJob(db, ctx, "j1")).rejects.toThrow(/being published/);
    const upd = log.find((o) => o.table === "publish_jobs" && o.op === "update")!;
    expect(f(upd, "status")).toBe("queued");
  });
  it("delete never removes a published pin", async () => {
    const { db } = fakeDb((o) => (o.table === "publish_jobs" && o.filters.some((x) => x[1] === "id") ? { data: { id: "j1", workspace_id: "ws1", draft_id: "d1", board_id: "b1", status: "failed" } } : o.table === "publish_jobs" ? { data: [{ id: "j3" }] } : { data: [] }));
    await expect(deleteFailedPin(db, ctx, "j1")).rejects.toThrow(/retried or published/);
  });
});

describe("published history export", () => {
  it("builds a pin URL only from numeric ids", () => {
    expect(pinUrl("123456")).toBe("https://www.pinterest.com/pin/123456/");
    expect(pinUrl("javascript:x")).toBeNull();
  });
  it("exports one row per pin and neutralises spreadsheet formulas", () => {
    const rows = historyCsvRows([{ finished_at: "2026-11-30T10:00:00Z", external_pin_id: "99", board_name: "Recipes", draft: { title: "=HYPERLINK(1)", idea: "curry", tags: ["a", "b"] } }]);
    const csv = toCsv(HISTORY_CSV_HEADER, rows);
    expect(csv).toContain("https://www.pinterest.com/pin/99/");
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(rows[0]).toHaveLength(HISTORY_CSV_HEADER.length);
  });
});
