import { POST as queue } from "@/app/api/pinterest/queue/route";
import { withJson } from "@/lib/server/forward";

/** POST /api/publishing-queue/pause {workspace} — pauses this account's publishing queue. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspace?: unknown };
  return queue(withJson(request, { workspace: body?.workspace, paused: true }));
}
