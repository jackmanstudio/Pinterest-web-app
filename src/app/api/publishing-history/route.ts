import { GET as publishing } from "@/app/api/publishing/route";
import { withQuery } from "@/lib/server/forward";

/** GET /api/publishing-history?workspace=[&from&to&board&q&format=csv] — published pins. */
export function GET(request: Request) {
  return publishing(withQuery(request, { view: "history" }));
}
