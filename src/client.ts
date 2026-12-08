import type { Config } from "./config.ts";

export type Query = Record<string, string | number | boolean | undefined | null | (string | number)[]>;

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: Query;
  body?: unknown;
};

/** Error returned by the CDEK API (non-2xx status), with the parsed body when it is JSON. */
export class CdekApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, path: string) {
    super(`CDEK API ${status} on ${path}: ${describeErrors(body)}`);
    this.name = "CdekApiError";
    this.status = status;
    this.body = body;
  }
}

function describeErrors(body: unknown): string {
  if (body && typeof body === "object") {
    const errors = collectErrors(body);
    if (errors.length > 0) return errors.join("; ");
  }
  return typeof body === "string" && body ? body.slice(0, 500) : JSON.stringify(body);
}

/** Pulls `{code, message}` pairs out of the shapes CDEK uses: `errors[]` and `requests[].errors[]`. */
export function collectErrors(body: unknown): string[] {
  const out: string[] = [];
  const visit = (errs: unknown) => {
    if (!Array.isArray(errs)) return;
    for (const e of errs) {
      if (e && typeof e === "object") {
        const { code, message } = e as { code?: string; message?: string };
        out.push([code, message].filter(Boolean).join(": "));
      }
    }
  };
  if (body && typeof body === "object") {
    const b = body as { errors?: unknown; requests?: unknown };
    visit(b.errors);
    if (Array.isArray(b.requests)) {
      for (const r of b.requests) visit((r as { errors?: unknown })?.errors);
    }
  }
  return out;
}

type Token = { value: string; expiresAt: number };

/** Minimal CDEK API v2 client: OAuth client-credentials with a cached token, JSON in and out. */
export class CdekClient {
  private token?: Token;
  private tokenRequest?: Promise<Token>;

  private readonly config: Pick<Config, "clientId" | "clientSecret" | "baseUrl">;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  constructor(
    config: Pick<Config, "clientId" | "clientSecret" | "baseUrl">,
    fetchFn: typeof fetch = fetch,
    now: () => number = Date.now,
  ) {
    this.config = config;
    this.fetchFn = fetchFn;
    this.now = now;
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  async request<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.send(path, opts);
    const body = await readBody(res);
    if (!res.ok) throw new CdekApiError(res.status, body, path);
    return body as T;
  }

  /** Downloads a binary resource (e.g. a print form PDF) with the bearer token. Accepts an absolute URL or an API path. */
  async download(urlOrPath: string): Promise<{ data: Buffer; contentType: string | null }> {
    const res = await this.send(urlOrPath, { method: "GET" }, "*/*");
    if (!res.ok) throw new CdekApiError(res.status, await readBody(res), urlOrPath);
    return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") };
  }

  private async send(pathOrUrl: string, opts: RequestOptions, accept = "application/json"): Promise<Response> {
    const url = this.buildUrl(pathOrUrl, opts.query);
    const doFetch = async (token: string) =>
      this.fetchFn(url, {
        method: opts.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: accept,
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });

    let res = await doFetch(await this.getToken());
    if (res.status === 401) {
      // Token revoked or expired early: refresh once and retry.
      this.token = undefined;
      res = await doFetch(await this.getToken());
    }
    return res;
  }

  private buildUrl(pathOrUrl: string, query?: Query): string {
    const url = /^https?:\/\//.test(pathOrUrl)
      ? new URL(pathOrUrl)
      : new URL(this.config.baseUrl + (pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`));
    if (url.origin !== new URL(this.config.baseUrl).origin) {
      // Never send the bearer token to a host other than the configured API.
      throw new Error(`Refusing to send credentials to ${url.origin}`);
    }
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null) continue;
      url.searchParams.set(k, Array.isArray(v) ? v.join(",") : String(v));
    }
    return url.toString();
  }

  private async getToken(): Promise<string> {
    if (this.token && this.now() < this.token.expiresAt) return this.token.value;
    // Deduplicate concurrent refreshes.
    this.tokenRequest ??= this.fetchToken().finally(() => {
      this.tokenRequest = undefined;
    });
    this.token = await this.tokenRequest;
    return this.token.value;
  }

  private async fetchToken(): Promise<Token> {
    const res = await this.fetchFn(`${this.config.baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }),
    });
    const body = await readBody(res);
    if (!res.ok) throw new CdekApiError(res.status, body, "/oauth/token");
    const { access_token, expires_in } = body as { access_token?: string; expires_in?: number };
    if (!access_token) throw new Error("CDEK OAuth response has no access_token");
    // Refresh a minute early to avoid using a token that expires mid-request.
    const ttl = Math.max((expires_in ?? 3600) - 60, 30);
    return { value: access_token, expiresAt: this.now() + ttl * 1000 };
  }
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
