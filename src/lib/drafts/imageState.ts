import type { ImageStatus } from "@/lib/types";

/**
 * How long an image may stay "pending" before it is treated as stuck. The image
 * route always answers well before this (it has its own deadline), so a pin still
 * pending after it means the request was cut off (closed tab, server timeout) and
 * nothing is working on it any more.
 */
export const IMAGE_STUCK_MS = 5 * 60_000;

/** The server's own time budget for one image request (it must answer before maxDuration). */
export const IMAGE_REQUEST_BUDGET_MS = 230_000;

export function imageStuck(d: { image_status: ImageStatus; updated_at?: string | null }, now = Date.now()): boolean {
  if (d.image_status !== "pending") return false;
  const t = d.updated_at ? Date.parse(d.updated_at) : NaN;
  return Number.isFinite(t) && now - t > IMAGE_STUCK_MS;
}

/** The status to show: a stuck "pending" image is shown as failed, so it gets a Retry button. */
export function shownImageStatus(d: { image_status: ImageStatus; updated_at?: string | null }, now = Date.now()): ImageStatus {
  return imageStuck(d, now) ? "failed" : d.image_status;
}

/** Rejects with `onTimeout()` when `p` hasn't settled by `deadline` (epoch ms). */
export function beforeDeadline<T>(p: Promise<T>, deadline: number, onTimeout: () => Error): Promise<T> {
  const ms = Math.max(0, deadline - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
