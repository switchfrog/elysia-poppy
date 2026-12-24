import type { Context, Elysia } from "elysia";
import {
  createResponder,
  discoveryPath,
  metadataPath,
  parseOptions,
  PoppyConfigError,
  type OAuth as CoreOAuth,
  type PoppyOptions as Options,
} from "poppy-core";

export type { Api, Extension, Protocol, ScopeHint } from "poppy-core";
export type OAuth = Omit<CoreOAuth, "resourcePaths">;
export interface PoppyOptions extends Omit<Options, "supabaseUrl" | "auth" | "oauth"> {
  oauth?: OAuth | undefined;
}

// Plugin options must be plain data. Reading a getter during registration can execute user code.
function checkData(value: unknown, path: string, parents = new Set<object>()) {
  if (!value || typeof value !== "object") return;
  if (parents.has(value)) throw new TypeError(`${path}: circular reference`);
  parents.add(value);
  for (const [key, field] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (key === "length" && Array.isArray(value)) continue;
    if (!field.enumerable || !("value" in field))
      throw new TypeError(`${path}: expected plain enumerable data`);
    checkData(field.value, `${path}.${key}`, parents);
  }
  parents.delete(value);
}

function compile(options: PoppyOptions) {
  try {
    checkData(options, "");
    const { manageOAuthRoute = true } = options;
    // Guest sites reserve a root 404, not OAuth metadata for each advertised MCP URL.
    const config = parseOptions({
      ...options,
      manageOAuthRoute: !options.oauth && manageOAuthRoute === true ? false : manageOAuthRoute,
    });
    for (const [version, link] of Object.entries(config.document.supported_versions ?? {})) {
      // Elysia's loose routing also matches the trailing-slash alias of each document.
      if ([discoveryPath + "/", metadataPath + "/"].includes(new URL(link).pathname))
        throw new TypeError(`supported_versions.${version}: choose a separate document`);
    }
    return createResponder({ ...config, manageOAuthRoute });
  } catch (cause) {
    if (!(cause instanceof TypeError)) throw cause;
    const message =
      cause instanceof PoppyConfigError
        ? `${fieldPath(cause.field, options)}${cause.message.slice(cause.field.length)}`
        : cause.message.replace(/^\./, "");
    throw new TypeError(`[elysia-poppy] ${message}`, { cause });
  }
}

// Preserve the plugin's dotted field paths and first-error order for configuration diagnostics.
function fieldPath(field: string, options: PoppyOptions) {
  if (field.startsWith("hosts[")) return "hosts";
  if (field === "oauth" && options.oauth?.scopes_supported?.length) return "oauth.scopes_supported";
  const mediated = /^extensions\.mediated-sign-in\[(\d+)\]\.scopes$/.exec(field);
  if (mediated) {
    if (!options.oauth || options.oauth.disabled) return "extensions.mediated-sign-in";
    if (!options.extensions?.["mediated-sign-in"]?.[Number(mediated[1])]?.fields)
      return `extensions.mediated-sign-in.${mediated[1]}.fields`;
  }
  return field.replace(/\[(\d+)\]/g, ".$1");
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
  const core = compile(options);
  const manageOAuthRoute =
    options.manageOAuthRoute ?? (core.config.document.auth ? true : undefined);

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
    function mount(routePath: string, reserve: boolean) {
      function serve({ request, path, set }: Context) {
        const { method, url } = request;
        // Synthetic requests can omit Host; URL.host would normalize malformed ports.
        const host = request.headers.get("host") ?? url.split("/", 3)[2];
        const {
          status,
          body: document,
          headers,
        } = core.respond({
          path: routePath,
          // Both Elysia routers need the GET representation to compute HEAD length.
          method: method === "HEAD" ? "GET" : method,
          host: url.includes("?") || path.endsWith("/") ? undefined : host,
          ifMatch: request.headers.get("if-match"),
          ifNoneMatch: request.headers.get("if-none-match"),
        })!;
        set.status = status;
        if (canShare && (status === 200 || status === 304))
          headers["Cache-Control"] = "public, max-age=300";
        if (status === 304) return new Response(null, { status, headers });
        const body = status === 200 && document ? document : JSON.stringify({ statusCode: status });
        // AOT derives HEAD from GET. Dynamic routing needs a bodyless response and byte length.
        if (dynamic && method === "HEAD") {
          headers["Content-Length"] = String(Buffer.byteLength(body));
          return new Response(null, { status, headers });
        }
        return new Response(body, { status, headers });
      }
      if (reserve || dynamic) app.get(routePath, serve, route);
      app.all(routePath, serve, route);
    }
    if (manageOAuthRoute !== false && !metadataOwned) mount(metadataPath, !!manageOAuthRoute);
    mount(discoveryPath, true);
    return app;
  };
}
