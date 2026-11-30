"use client";
import { useEffect, useRef } from "react";
import type { Store } from "@/lib/store";
import type { PinDraft } from "@/lib/types";
import { imageStuck } from "@/lib/drafts/imageState";

/**
 * Keeps a page's pin list current without a manual reload: it re-reads the pins when the
 * tab comes back into view (e.g. after making pins in the Studio), and every few seconds
 * while any pin's image is still being made, so finished images appear on their own.
 */
export function useFreshDrafts(store: Store | null | undefined, workspaceId: string | null | undefined, drafts: PinDraft[] | null, setDrafts: (d: PinDraft[]) => void, pollMs = 8000) {
  const set = useRef(setDrafts);
  useEffect(() => {
    set.current = setDrafts;
  });
  const waiting = Boolean(drafts?.some((d) => d.image_status === "pending" && !imageStuck(d)));

  useEffect(() => {
    if (!store || !workspaceId) return;
    let busy = false;
    const reload = () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      store
        .listDrafts(workspaceId)
        .then((d) => set.current(d))
        .catch(() => {})
        .finally(() => (busy = false));
    };
    const onVisible = () => document.visibilityState === "visible" && reload();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", reload);
    const timer = waiting ? window.setInterval(reload, pollMs) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", reload);
      if (timer) window.clearInterval(timer);
    };
  }, [store, workspaceId, waiting, pollMs]);
}
