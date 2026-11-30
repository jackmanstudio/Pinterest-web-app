import "server-only";
import { tidyDrafts } from "@/lib/drafts/tidyTitle";
import { polishSeo } from "@/lib/seo/polish";
import { fixDraftSpelling } from "@/lib/ai/text/glossary";
import { cleanDrafts } from "@/lib/ai/text/script";
import { BRAND_BASE_COLUMNS, BRAND_V8_KEYS, isMissingColumn } from "@/lib/supabase/compat";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getImageProvider } from "@/lib/ai/image";
import { IMAGE_BUCKET } from "@/lib/ai/image/types";
import { withRetry } from "@/lib/ai/retry";
import { getTextProvider } from "@/lib/ai/text";
import { PinterestApi } from "@/lib/pinterest/api";
import { checkPinterestConfig, getPinterestConfig } from "@/lib/pinterest/config";
import { ConnectionRepo } from "@/lib/pinterest/connections";
import { describePinterestError } from "@/lib/pinterest/sync";
import { EMPTY_BRAND, isWorkspaceNiche, type BrandSettings } from "@/lib/types";
import { brandArtFor, brandPinImage, imageQualityRecord, makeAiPinImage, recentImageLooks, saveImageQuality } from "@/lib/brand/server";
import { assertWithinBudget, BudgetExceededError } from "@/lib/usage/budget";
import type { UsageEntry, UsageLedger } from "@/lib/usage/ledger";
import { estimateTextCost, startOfMonthUtc } from "@/lib/usage/pricing";
import { publishBlockers, PUBLISH_SCOPES } from "@/lib/workflow/checks";
import { runPublishJob } from "@/lib/workflow/runner";
import { audit, supabaseRunnerDeps } from "@/lib/workflow/server";
import type { AutopilotDeps, AutopilotWorkspace, Idea } from "./engine";
import { bestPostingHours, type PinSample } from "./bestTime";
import { pickTrend, pickWinner, trendIdea, winnerIdea, type WinnerCandidate } from "./sources";
import { analyticsCalls, saveSnapshot } from "@/lib/analytics/server";
import { parseTopPins, parseTrends } from "@/lib/analytics/parse";
import type { PublishedPinStats, TopPin, TrendKeyword } from "@/lib/analytics/types";
import { createHash } from "node:crypto";
import { extractPage, pageContext } from "@/lib/tools/pageExtract";
import { listSource } from "@/lib/tools/sourceList";
import { safeFetch } from "@/lib/tools/safeFetch";
import { pagePhoto } from "@/lib/tools/pagePhoto";
import { isMissingTable } from "@/lib/supabase/compat";

const urlRef = (u: string) => createHash("md5").update(u).digest("hex");

/** Reads one page for facts and photos. Failures just mean "no extra facts". */
async function readPage(url: string) {
  try {
    const r = await safeFetch(url, { accept: "text/html", maxBytes: 4_000_000 });
    if (r.status >= 400 || !/html/.test(r.contentType)) return null;
    return extractPage(new TextDecoder().decode(r.bytes), r.url);
  } catch {
    return null;
  }
}

/**
 * Content auto-sync: the next new page from the account's feeds, sitemaps or
 * Shopify stores, queued as an idea with its link, facts and photos.
 */
async function nextFromSources(admin: SupabaseClient, ws: AutopilotWorkspace): Promise<Idea | null> {
  const src = await admin
    .from("content_sources")
    .select("id, url")
    .eq("workspace_id", ws.workspace_id)
    .eq("enabled", true)
    .order("last_checked_at", { ascending: true, nullsFirst: true })
    .limit(3);
  if (src.error) {
    if (isMissingTable(src.error)) return null;
    throw new Error(src.error.message);
  }
  if (!src.data?.length) return null;
  const used = await usedRefs(admin, ws.workspace_id, "feed", 3650);
  for (const s of src.data) {
    try {
      const list = await listSource(s.url);
      await admin.from("content_sources").update({ last_checked_at: new Date().toISOString(), last_error: list ? null : "Nothing to pin was found at this address.", kind: list?.source ?? null }).eq("id", s.id);
      if (!list) continue;
      const items = list.items.length ? list.items : list.urls.map((url) => ({ url, title: "", summary: "", image: null, published: null }));
      const item = items.find((i) => !used.refs.has(urlRef(i.url)));
      if (!item) continue;
      const page = await readPage(item.url);
      const title = (page?.title || item.title || item.url).slice(0, 480);
      const photos = Array.from(new Set([...(item.image ? [item.image] : []), ...(page?.images.map((i) => i.url) ?? [])])).slice(0, 5);
      const context = page ? pageContext(page) : `Source page: ${item.url}\nTitle: ${item.title}\nSummary: ${item.summary}`.slice(0, 2000);
      const { data, error } = await admin
        .from("autopilot_ideas")
        .insert({ workspace_id: ws.workspace_id, idea: title.length >= 3 ? title : `New post: ${item.url}`.slice(0, 480), source: "feed", ref: urlRef(item.url), status: "processing", link: page?.canonical ?? item.url, context, image_urls: photos })
        .select("id, idea, link, context, image_urls")
        .single();
      if (error) throw new Error(error.message);
      return data as Idea;
    } catch (err) {
      await admin.from("content_sources").update({ last_checked_at: new Date().toISOString(), last_error: (err as Error).message.slice(0, 500) }).eq("id", s.id);
    }
  }
  return null;
}

const DAY = 86_400_000;

async function latest<T>(db: SupabaseClient, workspaceId: string, kind: string): Promise<{ data: T; fetched_at: string } | null> {
  const { data } = await db
    .from("analytics_snapshots")
    .select("data, fetched_at")
    .eq("workspace_id", workspaceId)
    .eq("kind", kind)
    .order("fetched_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { data: T; fetched_at: string } | null) ?? null;
}

/** Your pins with their post time and stats, from the latest stored analytics. Works with RLS or admin clients. */
export async function loadPinSamples(db: SupabaseClient, workspaceId: string): Promise<{ samples: PinSample[]; winners: WinnerCandidate[] }> {
  const [top, published] = await Promise.all([
    latest<TopPin[]>(db, workspaceId, "top_pins"),
    latest<PublishedPinStats[]>(db, workspaceId, "published_pins"),
  ]);
  const byId = new Map<string, { created_at: string | null; title: string | null; m: Record<string, number> }>();
  const topIds = (top?.data ?? []).map((p) => p.pin_id);
  if (topIds.length) {
    const { data } = await db.from("pinterest_pins").select("pin_id, title, pin_created_at").eq("workspace_id", workspaceId).in("pin_id", topIds);
    const meta = new Map((data ?? []).map((r) => [r.pin_id as string, r]));
    for (const p of top!.data) byId.set(p.pin_id, { created_at: meta.get(p.pin_id)?.pin_created_at ?? null, title: meta.get(p.pin_id)?.title ?? null, m: p.metrics });
  }
  const pub = (published?.data ?? []).filter((p) => !p.error);
  if (pub.length) {
    const { data } = await db.from("pin_drafts").select("id, published_at").eq("workspace_id", workspaceId).in("id", pub.map((p) => p.draft_id));
    const when = new Map((data ?? []).map((r) => [r.id as string, r.published_at as string | null]));
    for (const p of pub) if (!byId.has(p.pin_id)) byId.set(p.pin_id, { created_at: when.get(p.draft_id) ?? null, title: p.title, m: p.summary });
  }
  const samples: PinSample[] = [];
  const winners: WinnerCandidate[] = [];
  for (const [pin_id, v] of byId) {
    const saves = v.m.SAVE ?? 0, clicks = v.m.PIN_CLICK ?? 0, outbound = v.m.OUTBOUND_CLICK ?? 0, impressions = v.m.IMPRESSION ?? 0;
    if (v.created_at) samples.push({ created_at: v.created_at, saves, clicks, outbound, impressions });
    winners.push({ pin_id, title: v.title, saves, clicks, outbound });
  }
  return { samples, winners };
}

async function usedRefs(admin: SupabaseClient, workspaceId: string, source: string, days: number): Promise<{ refs: Set<string>; lastAt: number | null }> {
  const { data } = await admin
    .from("autopilot_ideas")
    .select("ref, created_at")
    .eq("workspace_id", workspaceId)
    .eq("source", source)
    .gte("created_at", new Date(Date.now() - days * DAY).toISOString())
    .order("created_at", { ascending: false });
  return { refs: new Set((data ?? []).map((r) => String(r.ref ?? "").toLowerCase()).filter(Boolean)), lastAt: data?.[0] ? Date.parse(data[0].created_at) : null };
}

async function insertAutoIdea(admin: SupabaseClient, workspaceId: string, idea: string, source: "agent" | "trends", ref: string): Promise<Idea | null> {
  const { data, error } = await admin.from("autopilot_ideas").insert({ workspace_id: workspaceId, idea, source, ref, status: "processing" }).select("id, idea").single();
  if (error) throw new Error(error.message);
  return data as Idea;
}

/** Fresh-enough trends: the latest stored snapshot, or a new fetch from Pinterest if it's over 3 days old. */
async function trendsFor(admin: SupabaseClient, ws: AutopilotWorkspace): Promise<TrendKeyword[]> {
  const snap = await latest<TrendKeyword[]>(admin, ws.workspace_id, "trends");
  if (snap && Date.now() - Date.parse(snap.fetched_at) < 3 * DAY) return snap.data;
  try {
    const cfg = getPinterestConfig();
    const api = new PinterestApi(cfg);
    const repo = new ConnectionRepo(admin, cfg.encryptionKey);
    const conn = await repo.get(ws.workspace_id);
    if (!conn) return snap?.data ?? [];
    const token = await repo.accessToken(api, conn);
    const trends = parseTrends(await analyticsCalls(api).trends(token, "US", "growing", ws.trend_interest ?? undefined));
    await saveSnapshot(admin, {
      workspaceId: ws.workspace_id, kind: "trends", source: "Pinterest API v5 · GET /trends/keywords/{region}/top/{trend_type}", environment: cfg.env,
      end: new Date().toISOString().slice(0, 10), params: { region: "US", type: "growing", interest: ws.trend_interest, by: "autopilot" }, data: trends,
    });
    return trends;
  } catch {
    return snap?.data ?? [];
  }
}

/** Keeps top-pin stats fresh (weekly) so winners and best times keep learning. */
async function refreshTopPins(admin: SupabaseClient, ws: AutopilotWorkspace) {
  const snap = await latest<TopPin[]>(admin, ws.workspace_id, "top_pins");
  if (snap && Date.now() - Date.parse(snap.fetched_at) < 7 * DAY) return;
  try {
    const cfg = getPinterestConfig();
    const api = new PinterestApi(cfg);
    const repo = new ConnectionRepo(admin, cfg.encryptionKey);
    const conn = await repo.get(ws.workspace_id);
    if (!conn) return;
    const token = await repo.accessToken(api, conn);
    const end = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 89 * DAY).toISOString().slice(0, 10);
    const raw = await analyticsCalls(api).topPins(token, start, end);
    await saveSnapshot(admin, { workspaceId: ws.workspace_id, kind: "top_pins", source: "Pinterest API v5 · GET /user_account/analytics/top_pins (sorted by saves)", environment: cfg.env, start, end, data: parseTopPins(raw) });
  } catch {
    /* analytics are optional for Autopilot */
  }
}

/** Usage ledger for one owner, written with the service role (no user session in cron). */
export class OwnerLedger implements UsageLedger {
  readonly mode = "supabase" as const;
  constructor(private readonly admin: SupabaseClient, private readonly ownerId: string) {}
  async monthSpendUsd() {
    const { data, error } = await this.admin.from("ai_usage").select("est_cost_usd").eq("owner_id", this.ownerId).gte("created_at", startOfMonthUtc().toISOString());
    if (error) throw new Error(error.message);
    return (data ?? []).reduce((s, r) => s + Number(r.est_cost_usd), 0);
  }
  async record(e: UsageEntry) {
    const { error } = await this.admin.from("ai_usage").insert({
      owner_id: this.ownerId, workspace_id: e.workspace_id, kind: e.kind, provider: e.provider, model: e.model, source: e.source,
      input_tokens: e.input_tokens, output_tokens: e.output_tokens, images: e.images, est_cost_usd: e.est_cost_usd, status: e.status, error: e.error?.slice(0, 500) ?? null,
    });
    if (error) throw new Error(error.message);
  }
  async recent() {
    return [];
  }
}

/** Static readiness checks that don't need a database (shown in the UI too). */
export function serverReadiness(env: Record<string, string | undefined> = process.env): string[] {
  const out: string[] = [];
  if (getTextProvider(env).source !== "ai") out.push("Add text AI: free CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN, or a Claude key in TEXT_AI_API_KEY.");
  if (getImageProvider(env).source !== "ai") out.push("Add image AI: free CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN, or a paid FAL_KEY (recommended) or OpenAI key.");
  const pc = checkPinterestConfig(env);
  if (!pc.ready) out.push(`Pinterest isn't configured on the server (missing ${pc.missing.join(", ")}).`);
  if (env.PINTEREST_ENABLE_PUBLISHING !== "true") out.push("Set PINTEREST_ENABLE_PUBLISHING=true.");
  return out;
}

export function supabaseAutopilotDeps(admin: SupabaseClient): AutopilotDeps {
  return {
    now: () => new Date(),

    async postingHours(ws) {
      await refreshTopPins(admin, ws);
      const { samples } = await loadPinSamples(admin, ws.workspace_id);
      return bestPostingHours(samples, ws.timezone).hours;
    },

    async readinessProblems(ws) {
      const out = serverReadiness();
      if (out.length) return out;
      const repo = new ConnectionRepo(admin, getPinterestConfig().encryptionKey);
      const info = await repo.info(ws.workspace_id);
      if (!info) return ["Connect Pinterest to this workspace."];
      if (info.status !== "active") return ["Reconnect Pinterest (the saved login stopped working)."];
      const missing = PUBLISH_SCOPES.filter((s) => !info.scopes.includes(s));
      if (missing.length) return [`Reconnect Pinterest to grant publishing permission (${missing.join(", ")}).`];
      return [];
    },

    async recentPublishes(ws, since) {
      // Jobs with no human creator are Autopilot's. Failed attempts count too, so failures can't cause a burst.
      const { data, error } = await admin
        .from("publish_jobs")
        .select("created_at")
        .eq("workspace_id", ws.workspace_id)
        .is("created_by", null)
        .gte("created_at", since.toISOString())
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return { count: data?.length ?? 0, lastAt: data?.[0] ? new Date(data[0].created_at) : null };
    },

    async nextReadyDraft(ws) {
      const { data, error } = await admin
        .from("pin_drafts")
        .select("id")
        .eq("workspace_id", ws.workspace_id)
        .eq("autopilot", true)
        .eq("status", "approved")
        .eq("image_status", "ready")
        .in("image_source", ["ai", "manual"])
        .is("external_pin_id", null)
        .order("created_at")
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    },

    ideas: {
      // Your queue first; then (if switched on) a new version of a winning pin at most weekly; then a fresh trend.
      async next(ws) {
        const { data, error } = await admin.rpc("claim_autopilot_idea", { p_workspace: ws.workspace_id });
        if (error) throw new Error(error.message);
        const row = (data as Idea[] | null)?.[0];
        if (row) return { id: row.id, idea: row.idea, link: row.link ?? null, context: row.context ?? null, image_urls: row.image_urls ?? [] };

        // New pages from your blog feed, sitemap or Shopify store.
        const fromSources = await nextFromSources(admin, ws);
        if (fromSources) return fromSources;

        if (ws.remix_winners) {
          const used = await usedRefs(admin, ws.workspace_id, "agent", 60);
          if (!used.lastAt || Date.now() - used.lastAt > 7 * DAY) {
            await refreshTopPins(admin, ws);
            const { winners } = await loadPinSamples(admin, ws.workspace_id);
            const w = pickWinner(winners, used.refs);
            if (w?.title) return insertAutoIdea(admin, ws.workspace_id, winnerIdea(w.title), "agent", w.pin_id);
          }
        }
        if (ws.auto_trends) {
          const used = await usedRefs(admin, ws.workspace_id, "trends", 30);
          const brand = await admin.from("brand_settings").select("focus_keywords").eq("workspace_id", ws.workspace_id).maybeSingle();
          const t = pickTrend(await trendsFor(admin, ws), used.refs, (brand.data?.focus_keywords as string[] | undefined) ?? [], !ws.trend_interest);
          if (t) return insertAutoIdea(admin, ws.workspace_id, trendIdea(t.keyword), "trends", t.keyword.toLowerCase());
        }
        return null;
      },
      async finish(idea, r) {
        await admin
          .from("autopilot_ideas")
          .update({ status: r.status, error: r.error?.slice(0, 500) ?? null, processed_at: r.status === "queued" ? null : new Date().toISOString() })
          .eq("id", idea.id);
      },
    },

    async createPins(ws, idea) {
      const ledger = new OwnerLedger(admin, ws.owner_id);
      const text = getTextProvider();
      const images = getImageProvider();
      const brandSel = (cols: string) => admin.from("brand_settings").select(cols).eq("workspace_id", ws.workspace_id).maybeSingle();
      let brandRes = await brandSel(`${BRAND_BASE_COLUMNS}, ${BRAND_V8_KEYS.join(", ")}`);
      if (isMissingColumn(brandRes.error)) brandRes = await brandSel(BRAND_BASE_COLUMNS);
      const brand: BrandSettings = { ...EMPTY_BRAND, ...((brandRes.data as Partial<BrandSettings> | null) ?? {}) };

      await assertWithinBudget(ledger, true);
      const result = await withRetry(() => text.generateDrafts({ workspace: ws.kind, idea: idea.idea, brand, context: idea.context ?? undefined }));
      result.drafts = polishSeo(cleanDrafts(fixDraftSpelling(tidyDrafts(result.drafts, idea.idea, brand.language), brand.language), brand.language), {
        idea: idea.idea,
        focusKeywords: brand.focus_keywords,
        language: brand.language,
      });
      const cost = estimateTextCost(result.model, result.usage?.input_tokens ?? 0, result.usage?.output_tokens ?? 0);
      await ledger.record({ workspace_id: ws.workspace_id, kind: "text", provider: result.provider, model: result.model, source: result.source, input_tokens: result.usage?.input_tokens ?? 0, output_tokens: result.usage?.output_tokens ?? 0, images: 0, est_cost_usd: cost, status: "ok", error: null });

      const now = new Date().toISOString();
      const batchId = crypto.randomUUID();
      const ins = await admin
        .from("pin_drafts")
        .insert(
          result.drafts.map((d) => ({
            workspace_id: ws.workspace_id, batch_id: batchId, idea: idea.idea, angle: d.angle, concept: d.concept, title: d.title, description: d.description,
            tags: d.tags, alt_text: d.alt_text, image_prompt: d.image_prompt, source: result.source, link: idea.link ?? ws.link ?? (brand.website_url || null),
            autopilot: true, status: "approved", approved_at: now, approved_by: ws.owner_id, review_note: "Auto-approved by Autopilot",
          })),
        )
        .select("id, title, angle, image_prompt, description");
      if (ins.error) throw new Error(ins.error.message);
      const art = await brandArtFor(admin, ws.workspace_id);
      const looks = await recentImageLooks(admin, ws.workspace_id);

      let made = 0;
      const photos = idea.image_urls ?? [];
      for (const [i, d] of (ins.data ?? []).entries()) {
        try {
          // Photos from the source page first (free, and they show the real product); AI otherwise.
          const fromPage = photos.length ? await pagePhoto(photos[i % photos.length]).catch(() => null) : null;
          if (!fromPage) await assertWithinBudget(ledger, true);
          const best = fromPage
            ? null
            : await makeAiPinImage({
                provider: images, title: d.title, scene: d.image_prompt, kind: ws.niche, angle: d.angle, art, imageStyle: brand.image_style,
                keyword: idea.idea, description: d.description, looks, deadline: Date.now() + 45_000, beforeRetry: () => assertWithinBudget(ledger, true),
              });
          const img = best ? best.image : await brandPinImage(fromPage!, d.title, art, { angle: d.angle, others: looks.hashes });
          const path = `${ws.workspace_id}/${d.id}-${Date.now()}.${img.extension}`;
          const up = await admin.storage.from(IMAGE_BUCKET).upload(path, img.bytes, { contentType: img.contentType, upsert: false });
          if (up.error) throw new Error(`Storage upload failed: ${up.error.message}`);
          await admin.from("pin_drafts").update({ image_status: "ready", image_path: path, image_source: img.source }).eq("id", d.id);
          const record = imageQualityRecord(img, best?.brief ?? null);
          await saveImageQuality(admin, d.id, record, {}).catch(() => null);
          if (record.hash) looks.hashes.push(record.hash);
          if (record.signature) looks.signatures.push(record.signature);
          await ledger.record({ workspace_id: ws.workspace_id, kind: "image", provider: img.provider, model: img.model, source: img.source, input_tokens: 0, output_tokens: 0, images: best?.attempts ?? 0, est_cost_usd: img.est_cost_usd * (best?.attempts ?? 0), status: "ok", error: null });
          made++;
        } catch (err) {
          await admin.from("pin_drafts").update({ image_status: "failed" }).eq("id", d.id);
          if (err instanceof BudgetExceededError) {
            if (made === 0) throw err;
            break;
          }
          await ledger.record({ workspace_id: ws.workspace_id, kind: "image", provider: images.name, model: null, source: images.source, input_tokens: 0, output_tokens: 0, images: 0, est_cost_usd: 0, status: "error", error: (err as Error).message }).catch(() => {});
        }
      }
      return made;
    },

    async publish(ws, draftId) {
      const cfg = getPinterestConfig();
      const repo = new ConnectionRepo(admin, cfg.encryptionKey);
      const { data: d, error } = await admin.from("pin_drafts").select("*").eq("id", draftId).eq("workspace_id", ws.workspace_id).single();
      if (error || !d) return { ok: false, error: "Pin not found" };
      const info = await repo.info(ws.workspace_id);
      const blockers = publishBlockers(d, { connected: Boolean(info), connectionActive: info?.status === "active", grantedScopes: info?.scopes ?? [], boardId: ws.board_id });
      if (blockers.length) {
        // Park the pin so it isn't retried forever.
        await admin.from("pin_drafts").update({ status: "draft", approved_at: null, approved_by: null, review_note: `Autopilot skipped: ${blockers.join(" ")}` }).eq("id", draftId);
        return { ok: false, error: blockers.join(" ") };
      }
      const now = new Date().toISOString();
      const job = await admin
        .from("publish_jobs")
        .insert({ workspace_id: ws.workspace_id, draft_id: draftId, board_id: ws.board_id, board_name: ws.board_name, run_at: now, created_by: null })
        .select("id")
        .single();
      if (job.error) return { ok: false, error: job.error.code === "23505" ? "This pin already has a publish job." : job.error.message };
      await admin.from("pin_drafts").update({ status: "scheduled", scheduled_for: now, board_id: ws.board_id, board_name: ws.board_name }).eq("id", draftId).eq("status", "approved");
      await audit(admin, { workspaceId: ws.workspace_id, actorId: null, action: "autopilot_publish", draftId, details: { job_id: job.data.id, board_id: ws.board_id, environment: cfg.env } });
      try {
        const out = await runPublishJob(job.data.id, supabaseRunnerDeps(admin, new PinterestApi(cfg), repo));
        if (out.status === "succeeded") return { ok: true, pinId: out.pinId };
        if (out.status === "retrying") return { ok: true };
        return { ok: false, error: out.status === "failed" ? out.error : "Already in progress" };
      } catch (err) {
        return { ok: false, error: describePinterestError(err) };
      }
    },

    async setState(ws, state) {
      await admin.from("autopilot_settings").update({ paused_reason: state.paused_reason, last_run_at: new Date().toISOString() }).eq("workspace_id", ws.workspace_id);
    },

    isBudgetError: (err) => err instanceof BudgetExceededError,
  };
}

/** Loads every workspace with Autopilot switched on. */
export async function enabledWorkspaces(admin: SupabaseClient, workspaceId?: string): Promise<AutopilotWorkspace[]> {
  type Row = Omit<AutopilotWorkspace, "owner_id" | "kind" | "niche"> & { workspaces: WsJoin | WsJoin[] };
  type WsJoin = { owner_id: string; kind: string; slug?: string };
  const run = (ws: string) => {
    let q = admin
      .from("autopilot_settings")
      .select("workspace_id, board_id, board_name, pins_per_day, link, timezone, best_time, remix_winners, auto_trends, trend_interest, " + `workspaces!inner(${ws})`)
      .eq("enabled", true);
    if (workspaceId) q = q.eq("workspace_id", workspaceId);
    return q.returns<Row[]>();
  };
  let res = await run("owner_id, kind, slug");
  // Database without migration 0013: no slugs yet, the niche is the slug.
  if (isMissingColumn(res.error)) res = await run("owner_id, kind");
  const { data, error } = res;
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => {
    const w = Array.isArray(r.workspaces) ? r.workspaces[0] : r.workspaces;
    return {
      workspace_id: r.workspace_id, owner_id: w.owner_id, kind: w.slug ?? w.kind, niche: isWorkspaceNiche(w.kind) ? w.kind : "macro",
      board_id: r.board_id!, board_name: r.board_name, pins_per_day: r.pins_per_day, link: r.link,
      timezone: r.timezone, best_time: r.best_time, remix_winners: r.remix_winners, auto_trends: r.auto_trends, trend_interest: r.trend_interest,
    };
  });
}
