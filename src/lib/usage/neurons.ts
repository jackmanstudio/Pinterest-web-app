import type { UsageEntry } from "./ledger";

/**
 * Cloudflare Workers AI's free plan: 10,000 "neurons" a day, reset at 00:00 UTC.
 * Rates from developers.cloudflare.com/workers-ai/platform/pricing (Dec 2026), neurons per 1M tokens.
 * Estimates only: Cloudflare's dashboard has the exact count.
 */
export const FREE_NEURONS_PER_DAY = 10_000;
/** Workers Paid: each neuron beyond the free 10,000 a day costs $0.011 per 1,000 (no daily cap). */
export const USD_PER_NEURON = 0.011 / 1_000;
/** FLUX.2 klein 4B: neurons per billed 512×512 output tile. */
export const NEURONS_PER_IMAGE_TILE = 26.05;
const TEXT_NEURONS: Record<string, { input: number; output: number }> = {
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": { input: 26_668, output: 204_805 },
  "@cf/meta/llama-4-scout-17b-16e-instruct": { input: 24_545, output: 77_273 },
  "@cf/meta/llama-3.1-8b-instruct-fp8-fast": { input: 4_119, output: 34_868 },
};
/** One FLUX.2 klein image at up to 6 billed 512×512 tiles (26.05 each). */
export const IMAGE_NEURONS = 157;
/** The vision quality check on each image (Llama 4 Scout, ~1,600 tokens in, ~250 out). */
export const VISION_NEURONS = 60;
/** A typical pin: its text (~1,570 tokens in, ~220 out on Llama 3.3 70B), one image and its check. */
export const PIN_NEURONS = 90 + IMAGE_NEURONS + VISION_NEURONS;

export const isCloudflare = (e: Pick<UsageEntry, "provider" | "model">) => /cloudflare|^@cf\//i.test(`${e.provider} ${e.model ?? ""}`);

export function entryNeurons(e: UsageEntry): number {
  if (!isCloudflare(e)) return 0;
  // Image rows carry their real size-based cost (tiles + quality check) since Dec 2026; older rows don't.
  if (e.kind === "image") return Number(e.est_cost_usd) > 0 ? Number(e.est_cost_usd) / USD_PER_NEURON : e.images * (IMAGE_NEURONS + VISION_NEURONS);
  const rate = TEXT_NEURONS[e.model ?? ""] ?? TEXT_NEURONS["@cf/meta/llama-3.3-70b-instruct-fp8-fast"];
  return (e.input_tokens * rate.input + e.output_tokens * rate.output) / 1_000_000;
}

/**
 * Today's (UTC) estimated Cloudflare use and about how many more free pins fit. Once more than the
 * free 10,000 neurons were used without a "daily limit" error, the account is on Workers Paid:
 * `paid` is set and `extraUsd` estimates today's bill beyond the free part.
 */
export function freeAllowanceToday(entries: UsageEntry[], now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const today = entries.filter((e) => (e.created_at ?? "").slice(0, 10) === day && isCloudflare(e));
  const limitHit = today.some((e) => e.status === "error" && /daily ai limit/i.test(e.error ?? ""));
  const total = Math.round(today.reduce((s, e) => s + entryNeurons(e), 0));
  const paid = !limitHit && total > FREE_NEURONS_PER_DAY;
  const used = limitHit ? FREE_NEURONS_PER_DAY : Math.min(FREE_NEURONS_PER_DAY, total);
  const extraUsd = paid ? (total - FREE_NEURONS_PER_DAY) * USD_PER_NEURON : 0;
  const pinsToday = today.filter((e) => e.kind === "image" && e.status === "ok").reduce((s, e) => s + Math.max(1, e.images), 0);
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
  return {
    used, total, limit: FREE_NEURONS_PER_DAY, pinsLeft: Math.max(0, Math.floor((FREE_NEURONS_PER_DAY - used) / PIN_NEURONS)), perPin: PIN_NEURONS,
    limitHit, paid, extraUsd, pinsToday, usdPerPin: PIN_NEURONS * USD_PER_NEURON, resetsAt, active: today.length > 0,
  };
}
