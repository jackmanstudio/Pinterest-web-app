import { NextResponse } from "next/server";
import { z } from "zod";
import { getTextProvider } from "@/lib/ai/text";
import { withRetry } from "@/lib/ai/retry";
import { ProviderError } from "@/lib/ai/text/types";
import { loadBrand } from "@/lib/batches/server";
import { LIMITS } from "@/lib/drafts/validation";
import { errorResponse } from "@/lib/server/errors";
import { rateLimited } from "@/lib/server/rateLimit";
import { getRequestContext, HttpError, workspaceFor } from "@/lib/server/context";
import { EMPTY_BRAND } from "@/lib/types";
import { assertWithinBudget, BudgetExceededError } from "@/lib/usage/budget";
import { estimateTextCost } from "@/lib/usage/pricing";
import { WorkspaceSlug } from "@/lib/workspaces/schema";

export const maxDuration = 60;

const Body = z.object({
  workspace: WorkspaceSlug,
  draftId: z.string().min(1).max(64),
  idea: z.string().max(LIMITS.idea).optional(),
  content: z.object({
    title: z.string().max(LIMITS.title * 2),
    description: z.string().max(LIMITS.description * 2),
    tags: z.array(z.string().max(100)).max(30),
    alt_text: z.string().max(LIMITS.alt_text * 2),
    image_prompt: z.string().max(2000).optional(),
  }),
  /** The Pin score notes still open after the rule-based fixes. */
  issues: z.array(z.string().min(1).max(400)).min(1).max(20),
  trendKeywords: z.array(z.string().max(80)).max(20).optional(),
});

/**
 * POST /api/pins/fix-copy: the AI step of "Fix all issues". Rewrites one pin's title,
 * description, tags and alt text to fix the listed Pin score notes. Nothing is saved
 * here: the browser re-scores the result and keeps it only if the score goes up.
 */
export async function POST(request: Request) {
  const limited = rateLimited(request, "fixCopy");
  if (limited) return limited;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const b = parsed.data;
  const text = getTextProvider();
  try {
    const ctx = await getRequestContext();
    if (!text.fixCopy || text.source === "demo") throw new HttpError(501, "AI fixes need a real text AI on the server; only the automatic rule fixes were applied.");
    const { id: workspaceId } = await workspaceFor(ctx, b.workspace);
    let brand = EMPTY_BRAND;
    let idea = b.idea ?? "";
    let imageSays = b.content.image_prompt ?? "";
    if (ctx.mode === "supabase") {
      // Read through RLS: proves the pin is this user's; the idea and image notes come from the database.
      const { data: d, error } = await ctx.db.from("pin_drafts").select("*").eq("workspace_id", workspaceId).eq("id", b.draftId).single();
      if (error || !d) throw new HttpError(404, "Pin not found in this account");
      idea = (d.idea as string) || idea;
      const seen = (d.image_quality as { vision?: { seen?: string } } | null)?.vision?.seen;
      imageSays = seen || (d.image_prompt as string) || imageSays;
      brand = await loadBrand(ctx.db, workspaceId);
    }
    await assertWithinBudget(ctx.ledger, true);
    const current = { title: b.content.title, description: b.content.description, tags: b.content.tags.slice(0, LIMITS.tags), alt_text: b.content.alt_text };
    const out = await withRetry(() => text.fixCopy!({ idea: idea || current.title, language: brand.language, brand, current, imageSays, issues: b.issues, trendKeywords: b.trendKeywords }), 2, 400);
    await ctx.ledger.record({
      workspace_id: workspaceId, workspace_kind: b.workspace, kind: "text", provider: text.name, model: out.model, source: "ai",
      input_tokens: out.usage.input_tokens, output_tokens: out.usage.output_tokens, images: 0, est_cost_usd: estimateTextCost(out.model, out.usage.input_tokens, out.usage.output_tokens), status: "ok", error: null,
    });
    return NextResponse.json({ pin: out.pin, provider: text.name });
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BudgetExceededError) return NextResponse.json({ error: err.message }, { status: 402 });
    if (err instanceof ProviderError) return NextResponse.json({ error: err.message, retryable: err.retryable }, { status: err.status });
    return errorResponse(err, request, "Could not fix the pin text. Please retry.", { workspace: b.workspace });
  }
}
