import "server-only";

/** Calls another route handler of this app in-process with a new JSON body (same cookies, same IP headers). */
export function withJson(request: Request, body: unknown, method = "POST"): Request {
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(request.url, { method, headers, body: JSON.stringify(body) });
}

/** Same request, different query string (for GET aliases). */
export function withQuery(request: Request, params: Record<string, string>): Request {
  const u = new URL(request.url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return new Request(u, { method: "GET", headers: request.headers });
}
