export const NOTIFICATION_KINDS = [
  "pin_published",
  "pin_failed",
  "pinterest_disconnected",
  "token_expired",
  "reauth_required",
  "batch_completed",
  "batch_failed",
  "queue_paused",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface AppNotification {
  id: string;
  workspace_id: string | null;
  kind: NotificationKind;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

/** Problems are shown in red, good news in green, the rest neutral. */
export function notificationTone(kind: NotificationKind): "good" | "bad" | "info" {
  if (kind === "pin_published" || kind === "batch_completed") return "good";
  if (kind === "queue_paused") return "info";
  return "bad";
}
