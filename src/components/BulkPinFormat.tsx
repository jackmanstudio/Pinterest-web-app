"use client";
import { useEffect, useState } from "react";
import type { BrandSettings, WorkspaceKind } from "@/lib/types";
import { PIN_SIZE_KEYS, PIN_SIZES, pinSize, readTemplate, sizeProblem, type PinSizeKey, type PinTemplate, type TextMode } from "@/lib/brand/template";
import { useWorkspace } from "./useWorkspace";

/**
 * With text / Without text and the pin size for bulk batches. Saved on the account's
 * Pin design (the same setting Studio uses), because bulk images are made in the
 * background from that design.
 */
export function BulkPinFormat({ kind }: { kind: WorkspaceKind }) {
  const { store, workspace } = useWorkspace(kind);
  const [brand, setBrand] = useState<BrandSettings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [w, setW] = useState("");
  const [h, setH] = useState("");

  useEffect(() => {
    if (!store || !workspace) return;
    let cancelled = false;
    store.getBrand(workspace.id).then((b) => !cancelled && setBrand(b)).catch((e: Error) => !cancelled && setErr(e.message));
    return () => {
      cancelled = true;
    };
  }, [store, workspace]);

  const t = readTemplate(brand?.pin_template);
  async function save(patch: Partial<PinTemplate>) {
    if (!store || !workspace || !brand) return;
    const next = { ...brand, pin_template: { ...readTemplate(brand.pin_template), ...patch } };
    setBrand(next);
    setErr(null);
    try {
      await store.saveBrand(workspace.id, next);
    } catch (e) {
      setBrand(brand);
      setErr((e as Error).message);
    }
  }
  const customBad = t.size === "custom" && (w || h) ? sizeProblem(Number(w || t.width), Number(h || t.height)) : null;
  function saveCustom() {
    const width = Number(w || t.width);
    const height = Number(h || t.height);
    if (!sizeProblem(width, height)) save({ size: "custom", width, height });
  }
  const size = pinSize(t);
  const seg = (active: boolean) => `rounded-md border px-3 py-2 text-sm font-medium ${active ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300"}`;

  return (
    <div className="mt-3 flex flex-col gap-3" aria-busy={!brand}>
      <div>
        <p className="text-sm font-medium">Text on the pin</p>
        <div className="mt-1 flex flex-wrap gap-2" role="radiogroup" aria-label="Text on the pin (bulk)">
          {(["text", "no_text"] as TextMode[]).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={t.text_mode === m} disabled={!brand} onClick={() => save({ text_mode: m })} className={seg(t.text_mode === m)}>
              {m === "text" ? "With text" : "Without text"}
            </button>
          ))}
        </div>
        <p className="mt-1 text-xs text-zinc-500">{t.text_mode === "no_text" ? "Clean full-frame photos, no headline on the image." : "The headline is written on each image."}</p>
      </div>
      <div>
        <label htmlFor="bulk-pin-size" className="text-sm font-medium">Pin size</label>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <select
            id="bulk-pin-size"
            value={t.size}
            disabled={!brand}
            onChange={(e) => {
              const k = e.target.value as PinSizeKey;
              if (k === "custom") {
                setW(String(t.width));
                setH(String(t.height));
              }
              save({ size: k });
            }}
            className="rounded-md border border-zinc-300 px-2 py-2 text-sm"
          >
            {PIN_SIZE_KEYS.map((k) => (
              <option key={k} value={k}>
                {PIN_SIZES[k].label}{k === "custom" ? "" : ` (${PIN_SIZES[k].width}×${PIN_SIZES[k].height})`}{k === "2:3" ? " · default" : ""}
              </option>
            ))}
          </select>
          {t.size === "custom" && (
            <span className="flex items-center gap-1.5 text-sm">
              <input type="number" aria-label="Bulk custom width in pixels" min={600} max={2000} step={10} className="w-24 rounded-md border border-zinc-300 px-2 py-2" value={w || t.width} onChange={(e) => setW(e.target.value)} onBlur={saveCustom} />
              ×
              <input type="number" aria-label="Bulk custom height in pixels" min={600} max={3000} step={10} className="w-24 rounded-md border border-zinc-300 px-2 py-2" value={h || t.height} onChange={(e) => setH(e.target.value)} onBlur={saveCustom} />
              px
            </span>
          )}
        </div>
        <p className={`mt-1 text-xs ${customBad ? "text-red-700" : "text-zinc-500"}`} role={customBad ? "alert" : undefined}>
          {customBad ?? `Images will be ${size.width} × ${size.height} px. Saved for this account, same as in Studio.`}
        </p>
      </div>
      {err && <p className="text-xs text-red-700" role="alert">{err}</p>}
    </div>
  );
}
