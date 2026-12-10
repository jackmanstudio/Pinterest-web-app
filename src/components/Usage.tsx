"use client";
import { PageTitle } from "./PageTitle";
import { useEffect, useState } from "react";
import type { UsageEntry } from "@/lib/usage/ledger";
import { labelFromSlug, type WorkspaceKind } from "@/lib/types";
import { useWorkspace } from "./useWorkspace";

/** Free Supabase plan: 1 GB of file storage for the whole project. */
const FREE_STORAGE_BYTES = 1024 ** 3;
const mb = (b: number) => (b < 1024 ** 2 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 ** 2).toFixed(1)} MB`);

type Row = UsageEntry & { group: number };

/**
 * Images for the pins of one set are made in parallel, so several rows can land in the same
 * second. They are different pins, not duplicates: shown as one row "N images · N pins made together".
 */
export function groupUsageRows(rows: UsageEntry[]): Row[] {
  const out: Row[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    const close = last && r.created_at && last.created_at && Math.abs(Date.parse(r.created_at) - Date.parse(last.created_at)) <= 2000;
    if (last && close && r.kind === "image" && last.kind === "image" && r.status === "ok" && last.status === "ok" && r.provider === last.provider) {
      out[out.length - 1] = { ...last, images: last.images + r.images, est_cost_usd: last.est_cost_usd + r.est_cost_usd, group: last.group + 1 };
    } else out.push({ ...r, group: 1 });
  }
  return out;
}

interface UsageData {
  ledger: "supabase" | "memory" | "browser";
  budget_usd: number;
  spent_usd: number;
  recent: UsageEntry[];
  free_today?: {
    used: number; total?: number; limit: number; pinsLeft: number; perPin: number; limitHit: boolean; resetsAt: string; active: boolean;
    paid?: boolean; extraUsd?: number; pinsToday?: number; usdPerPin?: number;
  };
}

export function Usage({ kind }: { kind: WorkspaceKind }) {
  const [data, setData] = useState<UsageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { store, workspace } = useWorkspace(kind);
  const [storage, setStorage] = useState<{ files: number; bytes: number } | null | "error">(null);

  useEffect(() => {
    if (!store || !workspace) return;
    if (!store.storageUsage) return;
    store.storageUsage(workspace.id).then(setStorage).catch(() => setStorage("error"));
  }, [store, workspace]);

  useEffect(() => {
    fetch("/api/usage")
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? "Could not load usage");
        setData(body);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <p className="text-red-700">{error}</p>;
  if (!data) return <p className="text-zinc-500">Loading usage…</p>;

  const pct = data.budget_usd > 0 ? Math.min(100, (data.spent_usd / data.budget_usd) * 100) : 100;
  const rows = groupUsageRows(data.recent.filter((r) => r.workspace_kind === kind));
  const usd = (n: number) => `$${n.toFixed(n > 0 && n < 1 ? 4 : 2)}`;

  return (
    <div className="flex flex-col gap-6">
      <PageTitle title="Usage &" accent="cost" sub="AI spend this month across all workspaces, against your monthly budget, and the storage your pin images use." />
      <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
        <h2 className="text-[15px] font-semibold">AI spend this month</h2>
        <p className="mt-2 text-4xl font-bold tabular-nums">
          {usd(data.spent_usd)} <span className="text-base font-normal text-zinc-500">of {usd(data.budget_usd)} budget</span>
        </p>
        <div className="mt-3 h-2 w-full rounded-full bg-zinc-100" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
          <div className={`h-2 rounded-full ${pct >= 100 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-emerald-600"}`} style={{ width: `${pct}%` }} />
        </div>
        <p className="mt-2 text-sm text-zinc-600">
          Paid AI calls are blocked once the budget is reached. Set it with <code>AI_MONTHLY_BUDGET_USD</code> (default $10). Costs are estimates from list prices;
          check your provider dashboard for billing.
        </p>
        {data.ledger !== "supabase" && (
          <p className="mt-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
            Demo mode: AI calls (text, images, board picks, brand analysis) are counted for this browser only, the last 15 are listed, and the budget applies
            per browser. A real monthly cap across all visitors needs Supabase.
          </p>
        )}
      </section>

      {data.free_today?.active && data.free_today.paid && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm" aria-label="Cloudflare AI today">
          <h2 className="text-[15px] font-semibold">Cloudflare AI today · paid plan</h2>
          <p className="mt-2 text-2xl font-bold tabular-nums">
            About ${(data.free_today.extraUsd ?? 0).toFixed(2)} extra today{" "}
            <span className="text-base font-normal text-zinc-500">
              · {data.free_today.pinsToday ?? 0} images · ~{(data.free_today.total ?? data.free_today.used).toLocaleString()} neurons (10,000 free)
            </span>
          </p>
          <p className="mt-2 text-sm text-zinc-600">
            The free 10,000 neurons are used up and pins keep coming on Workers Paid, at about ${(data.free_today.usdPerPin ?? 0).toFixed(4)} a pin
            ($0.011 per 1,000 neurons). Cloudflare has no spending cap, so the monthly AI budget above stops new pins at its limit. An estimate;
            Cloudflare&apos;s dashboard has the exact bill.
          </p>
        </section>
      )}

      {data.free_today?.active && !data.free_today.paid && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm" aria-label="Free Cloudflare AI today">
          <h2 className="text-[15px] font-semibold">Free Cloudflare AI today</h2>
          <p className="mt-2 text-2xl font-bold tabular-nums">
            {data.free_today.limitHit ? "Used up" : `About ${data.free_today.pinsLeft} more pins`}{" "}
            <span className="text-base font-normal text-zinc-500">
              · ~{data.free_today.used.toLocaleString()} of {data.free_today.limit.toLocaleString()} neurons used
            </span>
          </p>
          <div className="mt-3 h-2 w-full rounded-full bg-zinc-100" role="progressbar" aria-valuenow={Math.round((data.free_today.used / data.free_today.limit) * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-2 rounded-full ${data.free_today.limitHit ? "bg-red-600" : "bg-emerald-600"}`} style={{ width: `${Math.min(100, (data.free_today.used / data.free_today.limit) * 100)}%` }} />
          </div>
          <p className="mt-2 text-sm text-zinc-600">
            Each pin uses about {data.free_today.perPin} of the 10,000 free daily neurons (text, image and its quality check). It resets at{" "}
            {new Date(data.free_today.resetsAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} your time (midnight UTC). On Cloudflare&apos;s
            Workers Paid plan ($5 a month) pins keep coming after that, at about ${(data.free_today.usdPerPin ?? 0).toFixed(4)} each. An estimate; Cloudflare&apos;s
            dashboard has the exact count.
          </p>
        </section>
      )}

      <section id="storage" className="scroll-mt-20 rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
        <h2 className="text-[15px] font-semibold">Storage · {labelFromSlug(kind)}</h2>
        {data.ledger !== "supabase" || (store && !store.storageUsage) ? (
          <p className="mt-2 text-sm text-zinc-600">Demo mode: pins and images are saved in this browser only.</p>
        ) : storage === "error" ? (
          <p className="mt-2 text-sm text-red-700">Couldn&apos;t read the storage size. Reload the page to try again.</p>
        ) : !storage ? (
          <p className="mt-2 text-sm text-zinc-500">Counting pin images…</p>
        ) : (
          <>
            <p className="mt-2 text-4xl font-bold tabular-nums">
              {mb(storage.bytes)} <span className="text-base font-normal text-zinc-500">in {storage.files} image{storage.files === 1 ? "" : "s"}</span>
            </p>
            <div className="mt-3 h-2 w-full rounded-full bg-zinc-100" role="progressbar" aria-label="Share of the free 1 GB" aria-valuenow={Math.round((storage.bytes / FREE_STORAGE_BYTES) * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-2 rounded-full bg-emerald-600" style={{ width: `${Math.max(1, Math.min(100, (storage.bytes / FREE_STORAGE_BYTES) * 100))}%` }} />
            </div>
            <p className="mt-2 text-sm text-zinc-600">Pin images of this account, out of the 1 GB the free cloud plan gives all accounts together. Pin text takes almost no space.</p>
          </>
        )}
      </section>

      <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold">{labelFromSlug(kind)} · recent AI calls</h2>
        {rows.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">No AI calls in this workspace yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-zinc-500">
                <tr>
                  <th className="py-2 pr-3">When</th>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3">Tokens / images</th>
                  <th className="py-2 pr-3">Est. cost</th>
                  <th className="py-2">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-3 whitespace-nowrap">{r.created_at ? new Date(r.created_at).toLocaleString() : ""}</td>
                    <td className="py-2 pr-3">{r.kind}</td>
                    <td className="py-2 pr-3">
                      {r.provider}
                      {r.model ? ` (${r.model})` : ""}
                      {r.source === "demo" && <span className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-900">DEMO</span>}
                    </td>
                    <td className="py-2 pr-3">
                      {r.kind === "text" ? `${r.input_tokens} / ${r.output_tokens}` : `${r.images} image${r.images === 1 ? "" : "s"}`}
                      {r.group > 1 && <span className="block text-xs text-zinc-500">{r.group} pins made together (not duplicates)</span>}
                    </td>
                    <td className="py-2 pr-3">{r.est_cost_usd === 0 && r.source === "ai" && r.status === "ok" ? "$0 (free allowance)" : usd(r.est_cost_usd)}</td>
                    <td className={`py-2 ${r.status === "ok" ? "text-emerald-700" : "text-red-700"}`}>{r.status === "ok" ? "OK" : r.error ?? "Error"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
