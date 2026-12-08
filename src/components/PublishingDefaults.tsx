"use client";
import { useEffect, useState } from "react";
import { DEFAULT_PREFERENCES, DESCRIPTION_STYLES, IMAGE_RATIOS, TITLE_STYLES, type AccountPreferences } from "@/lib/preferences";
import { NOTIFICATION_KINDS, type NotificationKind } from "@/lib/notifications/types";

const NOTIFICATION_LABEL: Record<NotificationKind, string> = {
  pin_published: "A pin was published",
  pin_failed: "A pin failed to publish",
  pinterest_disconnected: "The account was disconnected",
  token_expired: "The connection expired",
  reauth_required: "Reconnect is needed",
  batch_completed: "A bulk batch is ready",
  batch_failed: "A bulk batch failed",
  queue_paused: "The queue was paused",
};

function timeZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
}

/** Settings card: default time zone, posting times, spacing, writing styles, image size and in-app notification mutes. */
export function PublishingDefaults({ kind }: { kind: string }) {
  const [prefs, setPrefs] = useState<AccountPreferences | null>(null);
  const [times, setTimes] = useState("");
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [zones] = useState(timeZones);
  const [browserZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  useEffect(() => {
    let live = true;
    fetch(`/api/preferences?workspace=${encodeURIComponent(kind)}`)
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? "Could not load publishing defaults.");
        return j.preferences as AccountPreferences;
      })
      .then((p) => {
        if (!live) return;
        setPrefs(p);
        setTimes(p.publish_times.join(", "));
      })
      .catch((e: Error) => {
        if (!live) return;
        setPrefs(DEFAULT_PREFERENCES);
        setTimes(DEFAULT_PREFERENCES.publish_times.join(", "));
        setMsg({ text: e.message, ok: false });
      });
    return () => {
      live = false;
    };
  }, [kind]);

  if (!prefs) return <section className="rounded-xl border border-zinc-200 bg-white p-5 text-sm text-zinc-500 md:col-span-2">Loading publishing defaults…</section>;

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      const publish_times = times.split(/[,\s]+/).map((t) => t.trim()).filter(Boolean).map((t) => (/^\d:\d\d$/.test(t) ? `0${t}` : t));
      const bad = publish_times.find((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t));
      if (bad) throw new Error(`"${bad}" is not a time. Use 24-hour HH:MM, for example 09:00, 18:30.`);
      const body = { ...prefs!, publish_times, workspace: kind };
      const res = await fetch("/api/preferences", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? "Could not save.");
      setPrefs({ ...prefs!, publish_times: [...new Set(publish_times)].sort() });
      setMsg({ text: "Publishing defaults saved.", ok: true });
    } catch (e) {
      setMsg({ text: (e as Error).message, ok: false });
    } finally {
      setSaving(false);
    }
  }

  const input = "w-full rounded-md border border-zinc-300 px-3 py-2 text-sm";
  const label = "flex flex-col gap-1 text-sm font-medium text-zinc-700";
  const muted = new Set(prefs.muted_notifications);

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-zinc-200 bg-white p-5 md:col-span-2" aria-labelledby="pub-defaults">
      <div>
        <h2 id="pub-defaults" className="font-semibold text-zinc-900">Publishing &amp; writing defaults</h2>
        <p className="text-sm text-zinc-500">Used when you schedule many pins at once and when the AI writes titles and descriptions for this account.</p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className={label}>
          Default time zone
          <select className={input} value={prefs.timezone ?? ""} onChange={(e) => setPrefs({ ...prefs, timezone: e.target.value || null })}>
            <option value="">This device ({browserZone})</option>
            {zones.map((z) => (
              <option key={z} value={z}>{z}</option>
            ))}
          </select>
        </label>
        <label className={label}>
          Posting times (24-hour, comma separated)
          <input className={input} value={times} placeholder="09:00, 13:00, 19:00" onChange={(e) => setTimes(e.target.value)} />
        </label>
        <label className={label}>
          Gap between scheduled pins (minutes)
          <input type="number" min={5} max={10080} className={input} value={prefs.spacing_minutes} onChange={(e) => setPrefs({ ...prefs, spacing_minutes: Math.max(5, Math.min(10080, Number(e.target.value) || 5)) })} />
        </label>
        <label className={label}>
          Image size
          <select className={input} value={prefs.image_ratio} disabled>
            {Object.entries(IMAGE_RATIOS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <span className="text-xs font-normal text-zinc-500">Pins are 2:3 (1000 × 1500) unless you pick another size in Brand & categories → Pin design.</span>
        </label>
        <label className={label}>
          Default title style
          <select className={input} value={prefs.title_style} onChange={(e) => setPrefs({ ...prefs, title_style: e.target.value as AccountPreferences["title_style"] })}>
            {Object.entries(TITLE_STYLES).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </select>
        </label>
        <label className={label}>
          Default description style
          <select className={input} value={prefs.description_style} onChange={(e) => setPrefs({ ...prefs, description_style: e.target.value as AccountPreferences["description_style"] })}>
            {Object.entries(DESCRIPTION_STYLES).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-zinc-700">In-app notifications</legend>
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          {NOTIFICATION_KINDS.map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm text-zinc-700">
              <input
                type="checkbox"
                checked={!muted.has(k)}
                onChange={(e) => setPrefs({ ...prefs, muted_notifications: e.target.checked ? prefs.muted_notifications.filter((m) => m !== k) : [...prefs.muted_notifications, k] })}
              />
              {NOTIFICATION_LABEL[k]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={saving} className="rounded-md bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50">
          {saving ? "Saving…" : "Save defaults"}
        </button>
        {msg && <p role="status" className={`text-sm ${msg.ok ? "text-green-700" : "text-red-700"}`}>{msg.text}</p>}
      </div>
    </section>
  );
}
