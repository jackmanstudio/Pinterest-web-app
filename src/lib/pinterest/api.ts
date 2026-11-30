import type { PinterestConfig } from "./config";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class PinterestApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | number | null = null,
    readonly retryAfterSec: number | null = null,
  ) {
    super(message);
    this.name = "PinterestApiError";
  }
  get isAuth() {
    return this.status === 401;
  }
  get isRateLimited() {
    return this.status === 429;
  }
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  refresh_token_expires_in?: number;
  refresh_token_expires_at?: number;
  scope?: string;
}

export interface CreatePinBody {
  board_id: string;
  title?: string;
  description?: string;
  link?: string;
  alt_text?: string;
  media_source: { source_type: "image_base64"; content_type: "image/png" | "image/jpeg"; data: string } | { source_type: "image_url"; url: string };
}

export interface PinterestAccount {
  id?: string;
  username: string;
  account_type?: string;
  profile_image?: string;
}

export interface PinterestBoard {
  id: string;
  name: string;
  description?: string | null;
  privacy?: string;
  pin_count?: number;
  media?: { image_cover_url?: string | null } | null;
}

export interface PinterestPin {
  id: string;
  board_id?: string;
  title?: string | null;
  description?: string | null;
  link?: string | null;
  alt_text?: string | null;
  created_at?: string;
  media?: { media_type?: string; images?: Record<string, { url?: string; width?: number; height?: number }> };
}

async function toError(res: Response, what: string): Promise<PinterestApiError> {
  let code: string | number | null = null;
  let message = `${what} failed (${res.status})`;
  try {
    const body = (await res.json()) as { code?: number | string; message?: string };
    code = body.code ?? null;
    if (body.message) message = `${what} failed (${res.status}): ${body.message}`;
  } catch {
    /* non-JSON error */
  }
  const ra = Number(res.headers.get("retry-after"));
  return new PinterestApiError(message, res.status, code, Number.isFinite(ra) && ra > 0 ? ra : null);
}

/** API version the client is written against; every path below is relative to /v5. */
export const PINTEREST_API_VERSION = "v5";
/** Per-request time limits. Creating a pin uploads the image inline, so it gets longer. */
export const TIMEOUT_MS = { default: 20_000, upload: 60_000 } as const;
/** Safe (read) requests are retried this many times on 429/5xx/network errors, honouring Retry-After up to 10 s. */
const READ_RETRIES = 2;
const MAX_INLINE_WAIT_SEC = 10;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Logs method, path (ids kept, query dropped), status and time. Never tokens, codes or bodies. */
function logCall(method: string, path: string, status: number | "error", ms: number) {
  if (process.env.NODE_ENV === "test") return;
  console.info(JSON.stringify({ event: "pinterest_api", method, path: path.split("?")[0], status, ms }));
}

/**
 * Typed Pinterest v5 client: the only place the app talks to Pinterest.
 * Adds auth headers, timeouts, retries for reads, rate-limit handling
 * (Retry-After) and error mapping. Tokens never leave the server.
 */
export class PinterestApi {
  constructor(
    private readonly cfg: PinterestConfig,
    private readonly fetchFn: FetchLike = fetch,
  ) {}

  private basic() {
    return "Basic " + Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64");
  }

  /** One HTTP call with a timeout; reads are retried on temporary errors. */
  private async call(method: string, path: string, init: { token?: string; body?: unknown; form?: Record<string, string>; timeoutMs?: number; what: string }): Promise<Response> {
    const isToken = path === "__token__";
    const url = isToken ? this.cfg.tokenUrl : this.cfg.apiBase + path;
    const headers: Record<string, string> = { Accept: "application/json" };
    if (isToken) headers.Authorization = this.basic();
    else if (init.token) headers.Authorization = `Bearer ${init.token}`;
    let body: string | undefined;
    if (init.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(init.form).toString();
    } else if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.body);
    }
    const retries = method === "GET" ? READ_RETRIES : 0;
    for (let attempt = 0; ; attempt++) {
      const t0 = Date.now();
      let res: Response;
      try {
        res = await this.fetchFn(url, { method, headers, body, signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS.default) });
      } catch (err) {
        logCall(method, isToken ? "/oauth/token" : path, "error", Date.now() - t0);
        if (attempt < retries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        throw new PinterestApiError(`${init.what} failed: ${timedOut ? "Pinterest did not answer in time" : "network error"}`, 408);
      }
      logCall(method, isToken ? "/oauth/token" : path, res.status, Date.now() - t0);
      if (res.ok) return res;
      const err = await toError(res, init.what);
      const temporary = err.status === 429 || err.status >= 500;
      if (temporary && attempt < retries && (err.retryAfterSec ?? 1) <= MAX_INLINE_WAIT_SEC) {
        await sleep((err.retryAfterSec ?? 2 ** attempt) * 1000);
        continue;
      }
      throw err;
    }
  }

  private async json<T>(res: Response, what: string): Promise<T> {
    if (res.status === 204) return undefined as T;
    try {
      return (await res.json()) as T;
    } catch {
      throw new PinterestApiError(`${what}: Pinterest sent an unreadable answer`, 502);
    }
  }

  private async token(form: Record<string, string>): Promise<TokenResponse> {
    const res = await this.call("POST", "__token__", { form, what: "Pinterest token request" });
    const t = await this.json<TokenResponse>(res, "Pinterest token request");
    if (!t?.access_token || typeof t.expires_in !== "number") throw new PinterestApiError("Pinterest token request returned no access token", 502);
    return t;
  }

  exchangeCode(code: string) {
    return this.token({ grant_type: "authorization_code", code, redirect_uri: this.cfg.redirectUri });
  }

  refresh(refreshToken: string) {
    return this.token({ grant_type: "refresh_token", refresh_token: refreshToken });
  }

  async get<T>(accessToken: string, path: string, params: Record<string, string | number> = {}): Promise<T> {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    const res = await this.call("GET", qs ? `${path}?${qs}` : path, { token: accessToken, what: `GET ${path}` });
    return this.json<T>(res, `GET ${path}`);
  }

  private async send<T>(method: "POST" | "PATCH" | "DELETE", accessToken: string, path: string, body: unknown, what: string, timeoutMs?: number): Promise<T> {
    const res = await this.call(method, path, { token: accessToken, body, what, timeoutMs });
    return this.json<T>(res, what);
  }

  /** POST /v5/pins: creates a LIVE pin. Only called by the publish runner after approval. */
  async createPin(accessToken: string, body: CreatePinBody): Promise<PinterestPin> {
    const pin = await this.send<PinterestPin>("POST", accessToken, "/pins", body, "Create pin", TIMEOUT_MS.upload);
    if (!pin?.id) throw new PinterestApiError("Create pin: Pinterest returned no pin id", 502);
    return pin;
  }

  getPin(accessToken: string, pinId: string) {
    return this.get<PinterestPin>(accessToken, `/pins/${encodeURIComponent(pinId)}`);
  }

  /** PATCH /v5/pins/{id}: title, description, link, alt text or board of a live pin. */
  updatePin(accessToken: string, pinId: string, body: { title?: string; description?: string; link?: string; alt_text?: string; board_id?: string }) {
    return this.send<PinterestPin>("PATCH", accessToken, `/pins/${encodeURIComponent(pinId)}`, body, "Update pin");
  }

  /** DELETE /v5/pins/{id}: removes a live pin. Only after the user confirmed. */
  async deletePin(accessToken: string, pinId: string): Promise<void> {
    await this.send<void>("DELETE", accessToken, `/pins/${encodeURIComponent(pinId)}`, undefined, "Delete pin");
  }

  /** POST /v5/boards: creates a board. Only called after the user approved it (spec 11). */
  createBoard(accessToken: string, body: { name: string; description?: string; privacy?: "PUBLIC" | "SECRET" }): Promise<PinterestBoard> {
    return this.send<PinterestBoard>("POST", accessToken, "/boards", body, "Create board");
  }

  getBoard(accessToken: string, boardId: string) {
    return this.get<PinterestBoard>(accessToken, `/boards/${encodeURIComponent(boardId)}`);
  }

  /** PATCH /v5/boards/{id}: rename, describe or change privacy. */
  updateBoard(accessToken: string, boardId: string, body: { name?: string; description?: string; privacy?: "PUBLIC" | "SECRET" }) {
    return this.send<PinterestBoard>("PATCH", accessToken, `/boards/${encodeURIComponent(boardId)}`, body, "Update board");
  }

  /** DELETE /v5/boards/{id}: deletes the board AND its pins on Pinterest. Only after typed confirmation. */
  async deleteBoard(accessToken: string, boardId: string): Promise<void> {
    await this.send<void>("DELETE", accessToken, `/boards/${encodeURIComponent(boardId)}`, undefined, "Delete board");
  }

  account(accessToken: string) {
    return this.get<PinterestAccount>(accessToken, "/user_account");
  }

  /** Follows `bookmark` pagination up to maxPages (page_size max is 250). */
  async paginate<T>(accessToken: string, path: string, maxPages = 20, pageSize = 100): Promise<{ items: T[]; truncated: boolean }> {
    const items: T[] = [];
    let bookmark: string | null | undefined;
    for (let page = 0; page < maxPages; page++) {
      const params: Record<string, string | number> = { page_size: pageSize };
      if (bookmark) params.bookmark = bookmark;
      const res = await this.get<{ items: T[]; bookmark?: string | null }>(accessToken, path, params);
      if (!Array.isArray(res?.items)) throw new PinterestApiError(`GET ${path}: unexpected answer from Pinterest`, 502);
      items.push(...res.items);
      bookmark = res.bookmark;
      if (!bookmark) return { items, truncated: false };
    }
    return { items, truncated: true };
  }
}

/** Picks the largest available image URL from a pin's media. */
export function pinImageUrl(pin: PinterestPin): string | null {
  const images = pin.media?.images;
  if (!images) return null;
  let best: { url?: string; width?: number } | null = null;
  for (const img of Object.values(images)) if (img?.url && (!best || (img.width ?? 0) > (best.width ?? 0))) best = img;
  return best?.url ?? null;
}
