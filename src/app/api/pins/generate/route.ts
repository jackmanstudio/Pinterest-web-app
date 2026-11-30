import { POST as createBatch } from "@/app/api/batches/route";
import { withJson } from "@/lib/server/forward";

export const maxDuration = 60;

/**
 * POST /api/pins/generate {workspace, keywords[], pinsPerKeyword (1-5), link?, name?}
 * Queues background generation (a bulk batch). Returns 201 with the batch id at
 * once; follow progress at GET /api/batches/:id. Pins arrive as drafts.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  return createBatch(withJson(request, body && typeof body === "object" ? { ...body, start: true } : body));
}
