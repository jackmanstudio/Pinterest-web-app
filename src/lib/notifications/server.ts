import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { log } from "@/lib/server/log";
import { isMissingTable } from "@/lib/supabase/compat";
import type { NotificationKind } from "./types";

export interface NewNotification {
  ownerId: string;
  workspaceId?: string | null;
  kind: NotificationKind;
  title: string;
  body?: string;
  link?: string | null;
  /** While a notification with this key is unread, a new one is not added. */
  dedupeKey?: string | null;
}

/** Adds an in-app notification. Never throws: a missed notification must not fail a publish. */
export async function notify(admin: SupabaseClient, n: NewNotification): Promise<void> {
  try {
    // Kinds the account muted in Settings are not added.
    if (n.workspaceId) {
      const pref = await admin.from("account_preferences").select("muted_notifications").eq("workspace_id", n.workspaceId).maybeSingle();
      const muted = (pref.data?.muted_notifications as string[] | undefined) ?? [];
      if (muted.includes(n.kind)) return;
    }
    const { error } = await admin.from("notifications").insert({
      owner_id: n.ownerId,
      workspace_id: n.workspaceId ?? null,
      kind: n.kind,
      title: n.title.slice(0, 200),
      body: (n.body ?? "").slice(0, 1000),
      link: n.link?.slice(0, 500) ?? null,
      dedupe_key: n.dedupeKey?.slice(0, 200) ?? null,
    });
    // 23505: the same unread notification already exists.
    if (error && error.code !== "23505" && !isMissingTable(error)) log("warn", "notify_failed", { kind: n.kind, message: error.message });
  } catch (err) {
    log("warn", "notify_failed", { kind: n.kind, error: err });
  }
}

/** Owner and slug of an account, for notification links. */
export async function workspaceOwner(admin: SupabaseClient, workspaceId: string): Promise<{ ownerId: string; slug: string } | null> {
  const { data } = await admin.from("workspaces").select("owner_id, slug, kind").eq("id", workspaceId).maybeSingle();
  if (!data) return null;
  return { ownerId: data.owner_id as string, slug: ((data.slug as string | undefined) ?? (data.kind as string)) || "" };
}
