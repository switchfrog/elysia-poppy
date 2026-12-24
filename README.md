# elysia-poppy

Serve [Poppy 1.0 discovery](https://personalagentprotocol.org/docs/1.0/spec#discovery) and optional [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth protected resource metadata from Elysia, built on `poppy-core`.

```sh
bun add elysia-poppy
```

Requires a current Elysia 1.x release (tested with 1.4.34) on Bun or Node.js 22+. Mount `poppy()` on the root app serving your public domain, not inside an `/api` group. Elysia prefixes plugin routes too:

```ts
import { Elysia } from "elysia";
import { poppy } from "elysia-poppy";

new Elysia()
  .use(poppy({ organization: { name: "Example", domain: "example.com" } }))
  .listen(3000);
```

Use a dotted hostname or canonical IPv4 address, without `https://`, a path or `:443`. Other ports are fine.

Register `poppy()` once, ahead of auth guards, session or cookie hooks, and compression transforms so public discovery responses aren't blocked or tagged with `Set-Cookie`. Mounting it a second time on the same app throws, so keep all settings in that single `.use()` call.

To try this locally, send the configured `Host` header. Without it, `127.0.0.1` won't match `example.com` and you'll get a 404.

```sh
curl -i -H 'Host: example.com' http://127.0.0.1:3000/.well-known/poppy.json
```

```json
{
  "protocol_version": "1.0",
  "organization": { "name": "Example", "domain": "example.com" },
  "web": {}
}
```

`web: {}` tells personal agents they can browse as signed-out visitors. For a public site without sign-in or APIs, you're done.

To run the full discovery, host-isolation and `HEAD` checks against your running server, use [`poppy-conformance`](https://github.com/switchfrog/poppy-conformance):

```sh
npx poppy-conformance --url http://127.0.0.1:3000 --host example.com
```

## OAuth metadata

Point `oauth.issuer` at your existing authorization server:

```ts
import { Elysia } from "elysia";
import { poppy } from "elysia-poppy";

new Elysia()
  .use(
    poppy({
      organization: { name: "Example", domain: "example.com" },
      oauth: {
        issuer: "https://auth.example.com",
        scopes_supported: ["orders:read"],
        scopes: { "orders:read": "See your orders to check delivery dates" },
        scope_hints: { "orders:read": { changes: "none", personal_data: true } },
      },
    }),
  )
  .listen(3000);
```

This adds `auth` (`issuer`, `scopes`, `scope_hints`) to `poppy.json` and serves `resource`, `authorization_servers` and `scopes_supported` at `/.well-known/oauth-protected-resource` as [RFC 9728 resource metadata](https://www.rfc-editor.org/rfc/rfc9728). Use `none`, `reversible` or `irreversible` for `changes`, based on the most consequential action that scope allows.

The link needs to work in both directions. Check your authorization server's metadata: `protected_resources` must include `https://example.com` with no trailing slash. The plugin doesn't issue or validate tokens.

To stop offering sign-in while keeping the issuer listed, set `oauth.disabled: true` and omit `scopes_supported`, `scopes` and `scope_hints`.

## Route ownership and SPA fallbacks

Agents probe `/.well-known/oauth-protected-resource` even when your site doesn't offer sign-in: a JSON `404` tells them no OAuth server is configured, whereas an SPA catch-all returning `200 text/html` looks like broken metadata. When `oauth` is omitted, `elysia-poppy` registers a JSON `404` on that path unless your app already defines a `GET`, `HEAD`, or `ALL` handler there. Two Elysia routing details can affect this:

- Bun can match a route like `/:org/:repo` before the fallback. Set `manageOAuthRoute: true` to reserve the exact path.
- With `aot: false`, the first matching handler wins. Register your own metadata route first or use `manageOAuthRoute: false`.

If your app already serves metadata, including via `.mount()` or a wildcard, pass `manageOAuthRoute: false` so the plugin stays off that path. You can still set `oauth.issuer` to pick one of several authorization servers, but put `scopes_supported` in your own metadata.

The plugin checks for conflicting GET, HEAD and ALL routes when it mounts. Don't register another handler on a path it owns afterwards. Elysia can replace a handler without warning.

## APIs, agents and extensions

List only endpoints you already serve. For example, to ask agents to use an API instead of browsing:

```ts
import { Elysia } from "elysia";
import { poppy } from "elysia-poppy";

new Elysia()
  .use(
    poppy({
      organization: { name: "Example", domain: "example.com" },
      web: { disabled: true },
      apis: [{ type: "mcp", url: "https://example.com/mcp", description: "Search the catalog" }],
    }),
  )
  .listen(3000);
```

`web.disabled: true` asks agents not to browse HTML pages (your routes still need their own access controls), and requires at least one `apis` or `agent.protocols` entry with no `browser_session_endpoint`.

To advertise a conversation endpoint and a custom extension:

```ts
import { Elysia } from "elysia";
import { poppy, type PoppyOptions } from "elysia-poppy";

export const options = {
  organization: { name: "Example", domain: "example.com" },
  agent: {
    protocols: [
      { type: "poppy", endpoint: "https://example.com/help", description: "Returns and exchanges" },
    ],
  },
  extensions: {
    "example.com/gift-wrap": [{ version: "1", endpoint: "https://example.com/gift-wrap" }],
  },
} satisfies PoppyOptions;

new Elysia().use(poppy(options)).listen(3000);
```

`poppy(options)` validates the config and builds the documents once at startup. Invalid options throw a `TypeError`. Everything in the documents is public, so keep credentials out of the config.

If your site implements Poppy's Universal Commerce Protocol (UCP Ask), add a `{ type: "ucp", endpoint: "https://example.com/.well-known/ucp", description: "..." }` entry under `agent.protocols` alongside `extensions: { ucp: [{ version: "1" }] }`. UCP requires a single configured host matching that `/.well-known/ucp` profile URL.

### Browser join

If you let an agent connect its browser to an existing session, advertise your [browser join](https://personalagentprotocol.org/docs/1.0/spec#web-browsing) endpoint instead of disabling browsing:

```ts
import { Elysia } from "elysia";
import { poppy } from "elysia-poppy";

new Elysia()
  .use(
    poppy({
      organization: { name: "Example", domain: "example.com" },
      web: { browser_session_endpoint: "https://example.com/join" },
    }),
  )
  .listen(3000);
```

Leave off the trailing slash and query string. If you offer sign-in, your authorization server must support `poppy:browser-sign-in` and your join endpoint must check for it before accepting a token.

If browser sign-in grants full account access rather than scoped permissions, set `web.unscoped: true`, note that in the `poppy:browser-sign-in` scope description, and require explicit user consent during direct and device sign-in.

## Options

```ts
export interface PoppyOptions {
  organization: {
    name: string;
    domain: string;      // dotted hostname or IPv4 without scheme or :443, e.g. "example.com" or "shop.example.com:8443"
    logo_uri?: string;   // https:// URL
  };
  hosts?: readonly string[];      // replaces [organization.domain]; include organization.domain to serve both
  enabled?: boolean;              // default: true; false returns an uncached JSON 404 on managed paths
  manageOAuthRoute?: boolean;     // default: true with oauth, or fallback 404 unless the app already owns the path
  web?: {
    disabled?: boolean;                // API/agent-only; requires apis or agent and no browser_session_endpoint
    unscoped?: boolean;                // browser sign-in grants full account access
    browser_session_endpoint?: string; // https:// base URL without trailing slash, query, or fragment
  };
  apis?: readonly {
    type: "openapi" | "mcp";
    url: string;         // https:// URL
    description: string;
  }[];
  oauth?: {
    issuer: string;      // https:// issuer URL without query or fragment
    disabled?: boolean;  // keeps issuer published while adding auth.disabled: true (omit scope fields)
    scopes_supported?: readonly string[]; // emitted in /.well-known/oauth-protected-resource
    scopes?: Record<string, string>;      // emitted under auth.scopes in /.well-known/poppy.json
    scope_hints?: Record<string, {        // emitted under auth.scope_hints in /.well-known/poppy.json
      changes: "none" | "reversible" | "irreversible";
      personal_data: boolean;
    }>;
  };
  agent?: {
    protocols: readonly {
      type: string;
      endpoint: string;  // https:// URL (no trailing slash or query for "poppy"; https://<host>/.well-known/ucp for "ucp")
      description: string;
      access?: "session" | "signed_in"; // valid only when type is "poppy"
    }[];
  };
  tasks?: { endpoint: string }; // https:// URL
  extensions?: Record<string, readonly ({
    version: string;     // major version such as "1"
    endpoint?: string;   // https:// URL
  } & Record<string, Json>)[]>;
  // Maps other major.minor versions to distinct https:// URLs on a single configured host.
  supported_versions?: Record<string, string>;
  protocol_version?: "1.0";
}

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };
```

## Hosts, proxies and caching

Serve both routes over HTTPS. If discovery works locally but returns 404 in production, check the `Host` header reaching Elysia. The plugin ignores `X-Forwarded-Host`, so your proxy needs to preserve the original host.

For multiple domains, pass `hosts: ["example.com", "shop.example.com"]`. This replaces the default, so include the original domain if you still want to serve it. Each visitor gets a document naming the host they requested. Links to other protocol versions (`supported_versions`) work only with a single host.

GET and HEAD responses vary by host and normally cache for five minutes. A cookie or a `private`, `no-cache` or `no-store` policy from an earlier hook switches caching to `no-store`. With `aot: false`, registering a `mapResponse` hook before the plugin also turns off caching: Elysia can stop at that hook and skip the final cookie check.

Unlisted hosts, queries and loose trailing-slash aliases get a non-cacheable JSON 404. Set `enabled: false` and purge cached copies to take discovery down.

Use a current Elysia release in production: on 1.4.16, a malformed `Host` header can fall through to an SPA route and dynamic (`aot: false`) routing skips `mapResponse` hooks.

The default `@elysiajs/cors` policy sets `Vary: *`, which prevents cache reuse. Configure specific origins if you need caching. The plugin hides its routes from `@elysiajs/swagger` and `@elysiajs/openapi`.

## Development

Use Bun 1.5, Node 24 and OpenSSL. Clone [poppy-conformance](https://github.com/switchfrog/poppy-conformance) alongside this repository or set `POPPY_CONFORMANCE` to its directory.

```sh
(cd "${POPPY_CONFORMANCE:-../poppy-conformance}" && npm install --ignore-scripts && npm run build)
npm ci --ignore-scripts
npm run typecheck
npm test
npm run test:node
npm run conformance
npm run build && node scripts/pack.ts
```

[MIT](LICENSE)
