import { GET as publishing } from "@/app/api/publishing/route";
import { withQuery } from "@/lib/server/forward";

/** GET /api/publishing-queue?workspace= — waiting and publishing jobs. */
export function GET(request: Request) {
  return publishing(withQuery(request, { view: "queue" }));
}
