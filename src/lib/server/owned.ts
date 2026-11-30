import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { getRequestContext, HttpError, workspaceIdFor } from "@/lib/server/context";
import { ADMIN_KEY_MISSING_MESSAGE, getAdminSupabase, hasAdminSupabase } from "@/lib/supabase/admin";
import type { WorkspaceKind } from "@/lib/types";

export interface OwnedContext {
  db: SupabaseClient;
  admin: SupabaseClient;
  user: User;
  workspaceId: string;
}

/**
 * Signed-in user + one of their accounts (ownership proven through RLS) +
 * the service-role client for server-only writes. Throws HttpError.
 */
export async function ownedWorkspace(kind: WorkspaceKind, what = "This feature"): Promise<OwnedContext> {
  const ctx = await getRequestContext();
  if (ctx.mode !== "supabase") throw new HttpError(503, `${what} needs Supabase.`);
  if (!hasAdminSupabase()) throw new HttpError(503, ADMIN_KEY_MISSING_MESSAGE);
  const workspaceId = (await workspaceIdFor(ctx, kind))!;
  return { db: ctx.db, admin: getAdminSupabase(), user: ctx.user, workspaceId };
}

export const NEEDS_0018 = "Run database update 0018_bulk_batches_notifications.sql in the Supabase SQL editor first.";
