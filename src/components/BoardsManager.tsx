"use client";
import { useState } from "react";
import type { WorkspaceKind } from "@/lib/types";

interface Board { board_id: string; name: string; description?: string | null; privacy: string | null; pin_count: number | null; image_cover_url?: string | null }
const btn = "rounded-md px-2.5 py-1 text-xs font-medium disabled:opacity-50";

/**
 * The connected account's boards: search, filter by privacy, set the default
 * board, edit and delete (with the board's name typed to confirm). Every
 * change goes through the server, which checks the board is this account's.
 */
export function BoardsManager({ kind, boards, defaultBoardId, canWrite, onChanged }: { kind: WorkspaceKind; boards: Board[]; defaultBoardId: string | null; canWrite: boolean; onChanged: () => Promise<void> | void }) {
  const [q, setQ] = useState("");
  const [privacy, setPrivacy] = useState<"all" | "PUBLIC" | "SECRET">("all");
  const [edit, setEdit] = useState<{ id: string; name: string; description: string; privacy: "PUBLIC" | "SECRET" } | null>(null);
  const [del, setDel] = useState<{ id: string; name: string; typed: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function call(method: string, id: string, body: Record<string, unknown>, ok: string) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`/api/pinterest/boards/${id}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspace: kind, ...body }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error ?? `Failed (${r.status})`);
      setMsg({ ok: true, text: ok });
      await onChanged();
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const n = q.trim().toLowerCase();
  const shown = boards.filter((b) => (privacy === "all" || (b.privacy ?? "PUBLIC") === privacy) && (!n || `${b.name} ${b.description ?? ""} ${b.board_id}`.toLowerCase().includes(n)));

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">Boards ({boards.length})</h2>
        <input aria-label="Search boards" placeholder="Search boards…" value={q} onChange={(e) => setQ(e.target.value)} className="ml-auto min-w-0 flex-1 rounded-md border border-zinc-300 px-2 py-1 text-sm sm:max-w-xs" />
        <select aria-label="Filter by privacy" value={privacy} onChange={(e) => setPrivacy(e.target.value as typeof privacy)} className="rounded-md border border-zinc-300 px-2 py-1 text-sm">
          <option value="all">All</option>
          <option value="PUBLIC">Public</option>
          <option value="SECRET">Secret</option>
        </select>
      </div>
      {!canWrite && boards.length > 0 && <p className="mt-1 text-xs text-zinc-500">Editing and deleting boards needs the boards:write permission. Reconnect Pinterest with publishing turned on to allow it.</p>}
      {msg && <p className={`mt-2 text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      {boards.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-600">No boards synced yet. Press “Sync boards & pins”, or create a board in Boards.</p>
      ) : shown.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-600">No board matches.</p>
      ) : (
        <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((b) => (
            <li key={b.board_id} className={`flex flex-col gap-1 rounded-md border p-3 text-sm ${defaultBoardId === b.board_id ? "border-emerald-400" : "border-zinc-200"}`}>
              {edit?.id === b.board_id ? (
                <form className="flex flex-col gap-1.5" onSubmit={(e) => { e.preventDefault(); void call("PATCH", b.board_id, { name: edit.name, description: edit.description, privacy: edit.privacy, confirm: true }, "Board updated on Pinterest.").then((ok) => ok && setEdit(null)); }}>
                  <input aria-label="Board name" required maxLength={50} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} className="rounded border border-zinc-300 px-2 py-1" />
                  <textarea aria-label="Board description" maxLength={500} rows={2} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} className="rounded border border-zinc-300 px-2 py-1 text-xs" />
                  <select aria-label="Privacy" value={edit.privacy} onChange={(e) => setEdit({ ...edit, privacy: e.target.value as "PUBLIC" | "SECRET" })} className="rounded border border-zinc-300 px-2 py-1 text-xs">
                    <option value="PUBLIC">Public</option>
                    <option value="SECRET">Secret</option>
                  </select>
                  <span className="flex gap-1.5"><button disabled={busy} className={`${btn} bg-zinc-900 text-white`}>Save</button><button type="button" onClick={() => setEdit(null)} className={`${btn} border border-zinc-300`}>Cancel</button></span>
                </form>
              ) : (
                <>
                  {b.image_cover_url && (
                    // eslint-disable-next-line @next/next/no-img-element -- Pinterest CDN cover
                    <img src={b.image_cover_url} alt="" className="h-24 w-full rounded bg-zinc-100 object-cover" loading="lazy" referrerPolicy="no-referrer" />
                  )}
                  <p className="font-medium">{b.name}{defaultBoardId === b.board_id && <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">DEFAULT</span>}</p>
                  {b.description && <p className="line-clamp-2 text-xs text-zinc-600">{b.description}</p>}
                  <p className="text-xs text-zinc-500">{b.privacy === "SECRET" ? "Secret" : "Public"}{b.pin_count != null ? ` · ${b.pin_count} pins` : ""} · ID {b.board_id}</p>
                  {del?.id === b.board_id ? (
                    <form className="mt-1 flex flex-col gap-1.5 rounded bg-red-50 p-2" onSubmit={(e) => { e.preventDefault(); void call("DELETE", b.board_id, { confirmName: del.typed }, "Board deleted on Pinterest.").then((ok) => ok && setDel(null)); }}>
                      <p className="text-xs text-red-800">This deletes the board and all its pins on Pinterest. It can&apos;t be undone. Type <strong>{b.name}</strong> to confirm.</p>
                      <input aria-label="Type the board name" value={del.typed} onChange={(e) => setDel({ ...del, typed: e.target.value })} className="rounded border border-red-300 px-2 py-1" />
                      <span className="flex gap-1.5"><button disabled={busy || del.typed.trim().toLowerCase() !== b.name.trim().toLowerCase()} className={`${btn} bg-red-700 text-white`}>Delete board</button><button type="button" onClick={() => setDel(null)} className={`${btn} border border-zinc-300`}>Cancel</button></span>
                    </form>
                  ) : (
                    <span className="mt-1 flex flex-wrap gap-1.5">
                      {defaultBoardId !== b.board_id && <button disabled={busy} onClick={() => call("POST", b.board_id, { action: "set_default" }, `New pins now go to “${b.name}”.`)} className={`${btn} border border-zinc-300`}>Set as default</button>}
                      {canWrite && <button disabled={busy} onClick={() => setEdit({ id: b.board_id, name: b.name, description: b.description ?? "", privacy: b.privacy === "SECRET" ? "SECRET" : "PUBLIC" })} className={`${btn} border border-zinc-300`}>Edit</button>}
                      {canWrite && <button disabled={busy} onClick={() => setDel({ id: b.board_id, name: b.name, typed: "" })} className={`${btn} text-red-700`}>Delete…</button>}
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
