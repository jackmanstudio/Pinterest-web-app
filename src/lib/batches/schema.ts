import { z } from "zod";
import { WorkspaceSlug } from "@/lib/workspaces/schema";
import { BATCH_LIMITS } from "./keywords";

const Link = z
  .string()
  .trim()
  .max(2048)
  .refine((s) => s === "" || /^https?:\/\/[^\s]+\.[^\s]+/i.test(s), "Destination link must start with http:// or https://")
  .optional();

export const BatchBody = z.object({
  workspace: WorkspaceSlug,
  name: z.string().trim().max(120).optional(),
  /** Raw keywords as typed; the server classifies them again and refuses invalid ones with reasons. */
  keywords: z.array(z.string().max(500)).max(500),
  pinsPerKeyword: z.number().int().min(BATCH_LIMITS.minPins).max(BATCH_LIMITS.maxPins),
  link: Link,
  start: z.boolean().optional(),
});

export const BatchPatch = BatchBody.partial({ keywords: true, pinsPerKeyword: true }).omit({ start: true });

export const BatchAction = z.object({
  workspace: WorkspaceSlug,
  action: z.enum(["start", "cancel", "retry_failed", "resume", "run"]),
});
