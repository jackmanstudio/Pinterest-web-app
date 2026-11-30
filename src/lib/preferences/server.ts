import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingTable } from "@/lib/supabase/compat";
import { DEFAULT_PREFERENCES, type AccountPreferences } from "./index";

/** The account's saved defaults, or the built-in ones (also before migration 0018). Works with RLS or admin clients. */
export async function loadPreferences(db: SupabaseClient, workspaceId: string): Promise<AccountPreferences> {
  const { data, error } = await db.from("account_preferences").select("timezone, publish_times, spacing_minutes, title_style, description_style, image_ratio, muted_notifications").eq("workspace_id", workspaceId).maybeSingle();
  if (error && !isMissingTable(error)) throw new Error(error.message);
  return { ...DEFAULT_PREFERENCES, ...((data as Partial<AccountPreferences> | null) ?? {}) };
}
