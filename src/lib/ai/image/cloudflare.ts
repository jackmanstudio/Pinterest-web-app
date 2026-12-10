import { ProviderError } from "@/lib/ai/text/types";
import { NEURONS_PER_IMAGE_TILE, USD_PER_NEURON, VISION_NEURONS } from "@/lib/usage/neurons";
import { nativeSize, type GeneratedImage, type ImageProvider } from "./types";

/** Cloudflare's free daily allowance is spent (not any other "limit", e.g. a token limit). */
const DAILY_LIMIT = /neuron|quota|allocation|daily (?:free )?limit|limit (?:of|for) (?:the )?day/i;

/**
 * 2:3 portrait at native HD: 1024×1536 is generated directly (no upscaling) and only
 * scaled down to Pinterest's 1000×1500. Both sides are multiples of 16 and inside the
 * model's 256–1920 range. Costs a little more of the free daily allowance than 896×1344.
 */
export const CLOUDFLARE_PIN_SIZE = { width: 1024, height: 1536 } as const;

/** Workers AI bills FLUX.2 klein per started 512×512 output tile (26 neurons each, of 10,000 free a day). */
export const cloudflareTiles = (s: { width: number; height: number }) => Math.ceil(s.width / 512) * Math.ceil(s.height / 512);

/**
 * The size to generate a pin at on Cloudflare: the pin's shape in as few billed tiles as possible,
 * but never smaller than the final pin on either side (no upscaling, so no quality loss), else
 * native HD as before. A 4:5 pin (1000×1250) is made at 1024×1280 (6 tiles) instead of 1120×1408
 * (9 tiles), a square at 1024×1024 (4 instead of 9). Shapes that can't save without upscaling
 * (16:9, 9:16) keep their full size.
 */
/**
 * Workers Paid list price of one image at this size plus its vision quality check, so the app's
 * monthly budget (AI_MONTHLY_BUDGET_USD) also caps Cloudflare spend. Counts the free part too, so it errs high.
 */
export const cloudflareImageCostUsd = (s: { width: number; height: number }) => (cloudflareTiles(s) * NEURONS_PER_IMAGE_TILE + VISION_NEURONS) * USD_PER_NEURON;

export function cloudflareSize(pin: { width: number; height: number }, max = 1920): { width: number; height: number } {
  const native = nativeSize(pin, max);
  const ratio = pin.height / pin.width;
  // Each side at least the pin's own size (or native, where the model's max side caps it).
  const minW = Math.min(pin.width, native.width);
  const minH = Math.min(pin.height, native.height);
  let best = native;
  for (let tw = 1; tw <= 4; tw++)
    for (let th = 1; th <= 4; th++) {
      const boxW = Math.min(tw * 512, max);
      const boxH = Math.min(th * 512, max);
      const w = Math.floor(Math.min(boxW, boxH / ratio) / 16) * 16;
      const h = Math.floor((w * ratio) / 16) * 16;
      if (w < 256 || h < 256 || w < minW || h < minH) continue;
      const c = { width: w, height: h };
      const better = cloudflareTiles(c) < cloudflareTiles(best) || (cloudflareTiles(c) === cloudflareTiles(best) && w * h > best.width * best.height);
      if (better) best = c;
    }
  return best;
}

interface Options {
  accountId: string;
  apiToken: string;
  model?: string;
  costPerImage?: number;
  fetchImpl?: typeof fetch;
}

function sniff(bytes: Uint8Array): { contentType: string; extension: string } {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return { contentType: "image/png", extension: "png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { contentType: "image/jpeg", extension: "jpg" };
  throw new ProviderError("Image provider returned an unsupported image format", 502, true);
}

/**
 * Cloudflare Workers AI adapter, default model FLUX.2 [klein] 4B (commercial use
 * allowed; Workers AI's free daily allocation covers roughly 40–50 native-HD pin images, an estimate).
 * REST: POST /accounts/{id}/ai/run/{model} with multipart form fields.
 */
export class CloudflareImageProvider implements ImageProvider {
  readonly source = "ai" as const;
  readonly name: string;
  private readonly model: string;
  private readonly cost: number | undefined;

  constructor(private readonly opts: Options) {
    this.model = opts.model || "@cf/black-forest-labs/flux-2-klein-4b";
    this.cost = opts.costPerImage;
    this.name = `Cloudflare ${this.model.replace(/^@cf\/[^/]+\//, "")}`;
  }

  async generate(prompt: string, size?: { width: number; height: number }): Promise<GeneratedImage> {
    const f = this.opts.fetchImpl ?? fetch;
    const form = new FormData();
    // The pin's own shape at native HD (1024×1536 for the default 2:3 pin).
    const native = size ? cloudflareSize(size) : CLOUDFLARE_PIN_SIZE;
    form.set("prompt", prompt);
    form.set("width", String(native.width));
    form.set("height", String(native.height));
    let res: Response;
    try {
      res = await f(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(this.opts.accountId)}/ai/run/${this.model}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.opts.apiToken}` },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new ProviderError(`Image provider unreachable: ${(e as Error).message}`, 502, true);
    }
    const body = (await res.json().catch(() => null)) as { success?: boolean; result?: { image?: string }; errors?: { message?: string; code?: number }[] } | null;
    if (!res.ok || body?.success === false) {
      const msg = body?.errors?.map((e) => e.message).filter(Boolean).join("; ") || `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) throw new ProviderError(`Cloudflare rejected the credentials. Check CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (needs Workers AI permission). ${msg}`, 502, false);
      if (res.status === 429 || DAILY_LIMIT.test(msg)) throw new ProviderError(`Daily AI limit reached: today's free image allowance is used up. It resets at midnight UTC. The pin text is saved; press Retry image tomorrow or after upgrading the plan. (Cloudflare: ${msg.slice(0, 160)})`, 429, false);
      const retryable = res.status >= 500;
      throw new ProviderError(`Image generation failed: ${msg}`, retryable ? 503 : 502, retryable);
    }
    const b64 = body?.result?.image;
    if (!b64) throw new ProviderError("Image provider returned no image", 502, true);
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    return { bytes, ...sniff(bytes), source: "ai", provider: this.name, model: this.model, est_cost_usd: this.cost ?? cloudflareImageCostUsd(native) };
  }
}
