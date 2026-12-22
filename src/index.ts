import type { Context, Elysia } from "elysia";
import type { PoppyOptions } from "./options.js";
import { discoveryPath, metadataPath, parseOptions } from "./options.ts";

export type { Api, Extension, OAuth, PoppyOptions, Protocol, ScopeHint } from "./options.js";

function statusFor({ method, headers }: Request, document: string | undefined) {
  if (!document) return 404;
  if (method !== "GET" && method !== "HEAD") return 405;
  // No ETag is published, so only the wildcard can match a current representation.
  if (headers.has("if-match") && headers.get("if-match") !== "*") return 412;
  return headers.get("if-none-match") === "*" ? 304 : 200;
}

function finalize({ response, set }: Pick<Context, "set"> & { response: unknown }) {
  if (!(response instanceof Response)) return;
  const { headers, status } = response;
  // Elysia merges set.headers after mapping, too late to combine Vary or limit shared caching.
  let cacheable =
    (status === 200 || status === 304) &&
    headers.has("cache-control") &&
    !headers.has("set-cookie") &&
    !Object.keys(set.cookie ?? {}).length;
  const restrictive = /\b(private|no-store|no-cache)\b/i;
  if (restrictive.test(headers.get("cache-control") ?? "")) cacheable = false;
  for (const key of Object.keys(set.headers)) {
    const name = key.toLowerCase();
    if (name === "set-cookie") cacheable = false;
    if (name === "vary") headers.append("Vary", String(set.headers[key]));
    else if (name.endsWith("cache-control") || name === "surrogate-control") {
      if (restrictive.test(String(set.headers[key]))) cacheable = false;
    } else if (name !== "content-type" && name !== "content-length") continue;
    delete set.headers[key];
  }
  for (const key of [...headers.keys()]) {
    if (!key.endsWith("-cache-control") && key !== "surrogate-control") continue;
    if (restrictive.test(headers.get(key)!)) cacheable = false;
    headers.delete(key);
  }
  if (!/(?:^|,)\s*host\s*(?:,|$)/i.test(headers.get("vary") ?? "")) headers.append("Vary", "Host");
  if (!cacheable) headers.set("cache-control", "no-store");
}

const route = {
  // "none" is treated as a named parser with onParse hooks and ignored in dynamic mode.
  parse: () => true,
  detail: { hide: true },
  // Older dynamic routers skip mapResponse; newer ones can add cookies in either phase.
  afterHandle: finalize,
  mapResponse: finalize,
};

/** Mount once at the public root, before auth, session and response-rewriting hooks. */
export function poppy(options: PoppyOptions): (app: Elysia) => Elysia {
  const { lookup, manageOAuthRoute } = parseOptions(options);

  return (app: Elysia) => {
    function owned(path: string) {
      const full = (app.config.prefix ?? "") + path;
      return app.routes.some(
        (r) =>
          (r.path === full || (!app.config.strictPath && r.path === full + "/")) &&
          (r.method === "GET" || r.method === "ALL" || r.method === "HEAD"),
      );
    }
    if (owned(discoveryPath))
      throw new TypeError(
        "[elysia-poppy] Discovery already registered; edit the existing route or poppy() call",
      );
    const metadataOwned = owned(metadataPath);
    if (manageOAuthRoute && metadataOwned)
      throw new TypeError(
        "[elysia-poppy] Remove the existing metadata route or set manageOAuthRoute: false to serve matching metadata yourself",
      );

    const dynamic = app.config.aot === false;
    // A dynamic mapper returning the response skips every later mapper, including ours.
    const canShare = !dynamic || !app.event.mapResponse?.length;
    function mount(path: string, kind: "discovery" | "metadata", reserve: boolean) {
      function serve({ request, path, set }: Context) {
        const { method, url } = request;
        // Synthetic requests can omit Host; URL.host would normalize malformed ports.
        const host = request.headers.get("host") ?? url.split("/", 3)[2];
        const document = url.includes("?") || path.endsWith("/") ? undefined : lookup(host)?.[kind];
        const status = statusFor(request, document);
        set.status = status;
        const headers = new Headers({
          "Content-Type": "application/json; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          Vary: "Host",
          "Cache-Control":
            canShare && (status === 200 || status === 304) ? "public, max-age=300" : "no-store",
        });
        if (status === 405) headers.set("Allow", "GET, HEAD");
        if (status === 304) return new Response(null, { status, headers });
        const body = status === 200 && document ? document : JSON.stringify({ statusCode: status });
        // AOT derives HEAD from GET. Dynamic routing needs a bodyless response and byte length.
        if (dynamic && method === "HEAD") {
          headers.set("Content-Length", String(Buffer.byteLength(body)));
          return new Response(null, { status, headers });
        }
        return new Response(body, { status, headers });
      }
      if (reserve || dynamic) app.get(path, serve, route);
      app.all(path, serve, route);
    }
    if (manageOAuthRoute !== false && !metadataOwned)
      mount(metadataPath, "metadata", !!manageOAuthRoute);
    mount(discoveryPath, "discovery", true);
    return app;
  };
}
