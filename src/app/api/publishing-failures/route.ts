import { GET as publishing } from "@/app/api/publishing/route";
import { withQuery } from "@/lib/server/forward";

/** GET /api/publishing-failures?workspace= — pins whose publishing failed for good. */
export function GET(request: Request) {
  return publishing(withQuery(request, { view: "failures" }));
}
