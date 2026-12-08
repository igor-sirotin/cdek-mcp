/** A tiny in-process fake of the CDEK API, enough to exercise the client and tools. */
export type Call = { method: string; url: URL; body: unknown; auth: string | null };
type Handler = (call: Call) => { status?: number; json?: unknown; bytes?: Uint8Array<ArrayBuffer>; contentType?: string } | undefined;

export const BASE = "https://api.edu.cdek.ru/v2";

export function fakeCdek(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  let tokenCount = 0;
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    if (body instanceof URLSearchParams) body = Object.fromEntries(body);
    const call: Call = { method, url, body, auth: headers.get("authorization") };
    calls.push(call);

    const path = url.pathname.replace(/^\/v2/, "");
    if (path === "/oauth/token") {
      tokenCount++;
      return Response.json({ access_token: `tok${tokenCount}`, token_type: "bearer", expires_in: 3600 });
    }
    const handler = routes[`${method} ${path}`] ?? routes[`${method} *`];
    const out = handler?.(call);
    if (!out) return Response.json({ errors: [{ code: "not_found", message: `${method} ${path}` }] }, { status: 404 });
    if (out.bytes) {
      return new Response(out.bytes, { status: out.status ?? 200, headers: { "content-type": out.contentType ?? "application/pdf" } });
    }
    return Response.json(out.json ?? null, { status: out.status ?? 200 });
  };
  return { fetchFn, calls, tokens: () => tokenCount };
}
