import type { AiFixer } from "@/lib/drafts/fixAll";
import type { WorkspaceKind } from "@/lib/types";

/** The AI step of "Fix all issues" for one pin (server rewrites only; nothing is saved there). */
export function aiFixerFor(kind: WorkspaceKind, draftId: string, idea: string, trendKeywords?: string[]): AiFixer {
  return async ({ content, issues }) => {
    const res = await fetch("/api/pins/fix-copy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspace: kind,
        draftId,
        idea,
        content: { title: content.title, description: content.description, tags: content.tags, alt_text: content.alt_text, image_prompt: content.image_prompt },
        issues: issues.slice(0, 20),
        trendKeywords: trendKeywords?.slice(0, 20),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `AI fix failed (${res.status})`);
    return body.pin;
  };
}
