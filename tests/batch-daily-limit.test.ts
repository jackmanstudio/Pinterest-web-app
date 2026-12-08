import { describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/ai/text/types";

vi.mock("@/lib/ai/text", () => ({
  getTextProvider: () => ({
    name: "Cloudflare test",
    source: "ai",
    generateDrafts: async () => {
      throw new ProviderError("Daily AI limit reached: today's free AI allowance is used up. It resets at midnight UTC.", 429, false);
    },
  }),
}));

/** A tiny stand-in for the Supabase admin client that records updates. */
function fakeAdmin() {
  const updates: { table: string; values: Record<string, unknown>; filters: [string, string, unknown][] }[] = [];
  const rows: Record<string, unknown> = {
    keyword_batches: { id: "b1", workspace_id: "w1", owner_id: "u1", name: "Test", status: "running", pins_per_keyword: 1, link: null },
    workspaces: { id: "w1", owner_id: "u1", kind: "fashion", slug: "style" },
  };
  const from = (table: string) => {
    const filters: [string, string, unknown][] = [];
    let values: Record<string, unknown> | null = null;
    const q: Record<string, unknown> = {};
    const chain = (op: string) => (col?: string, v?: unknown) => {
      if (col) filters.push([op, col, v]);
      return q;
    };
    for (const op of ["select", "eq", "in", "lt", "gte", "order", "limit", "neq"]) q[op] = chain(op);
    q.update = (v: Record<string, unknown>) => {
      values = v;
      updates.push({ table, values: v, filters });
      return q;
    };
    q.insert = () => q;
    const result = () => ({ data: values ? null : (rows[table] ?? null), error: null });
    q.single = async () => result();
    q.maybeSingle = async () => result();
    q.then = (res: (x: unknown) => unknown) => Promise.resolve({ data: values ? null : rows[table] ? [rows[table]] : [], error: null }).then(res);
    return q;
  };
  const admin = { from, rpc: async () => ({ data: "running", error: null }), storage: { from: () => ({}) } };
  return { admin, updates };
}

describe("bulk batch when the free daily AI allowance runs out", () => {
  it("waits for tomorrow instead of failing the keyword, without using up a try, and stops the worker", async () => {
    const { processBatchItem } = await import("@/lib/batches/server");
    const { admin, updates } = fakeAdmin();
    const item = { id: "i1", batch_id: "b1", workspace_id: "w1", position: 0, keyword: "wool coat outfits", status: "running", attempts: 1, max_attempts: 3, draft_ids: [], pins_made: 0 };
    const out = await processBatchItem(admin as never, item as never);
    expect(out.status).toBe("waiting");
    const mine = updates.find((u) => u.table === "keyword_batch_items" && u.filters.some(([, c, v]) => c === "id" && v === "i1"));
    expect(mine?.values.status).toBe("pending");
    expect(mine?.values.attempts).toBe(0);
    expect(String(mine?.values.next_attempt_at)).toMatch(/T00:05:00/);
    expect(String(mine?.values.last_error)).toMatch(/Waiting for tomorrow/);
    const rest = updates.find((u) => u.table === "keyword_batch_items" && u.filters.some(([, c]) => c === "batch_id"));
    expect(rest?.values.next_attempt_at).toBe(mine?.values.next_attempt_at);
  });
});
