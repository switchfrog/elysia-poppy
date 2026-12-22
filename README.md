# elysia-poppy

Serve [Poppy 1.0 discovery](https://personalagentprotocol.org/docs/1.0/spec#discovery) and optional OAuth protected resource metadata from Elysia on Bun.

```sh
bun add elysia-poppy
```

Use a current Elysia 1.x release (tested with 1.4.34). Mount `poppy()` on the root app serving your public domain, not inside an `/api` group. Elysia prefixes plugin routes too:

```ts
import { Elysia } from "elysia";
import { poppy } from "elysia-poppy";

new Elysia()
  .use(poppy({ organization: { name: "Example", domain: "example.com" } }))
  .listen(3000);
```

Use a dotted hostname or canonical IPv4 address, without `https://`, a path or `:443`. Other ports are fine.

Register `poppy()` once, before auth guards, cookie hooks and response transforms like gzip. Discovery shouldn't start a session just to tell you how to start a session. A second mount on the same app throws, so change the options in that one `.use()` call.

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

## OAuth metadata

Point `oauth.issuer` at your existing authorization server:

```ts
poppy({
  organization: { name: "Example", domain: "example.com" },
  oauth: {
    issuer: "https://auth.example.com",
    scopes_supported: ["orders:read"],
    scopes: { "orders:read": "See your orders to check delivery dates" },
    scope_hints: { "orders:read": { changes: "none", personal_data: true } },
  },
});
```

This adds `auth` (`issuer`, `scopes`, `scope_hints`) to `poppy.json` and serves `resource`, `authorization_servers` and `scopes_supported` at `/.well-known/oauth-protected-resource` as [RFC 9728 resource metadata](https://www.rfc-editor.org/rfc/rfc9728). Use `none`, `reversible` or `irreversible` for `changes`, based on the most consequential action that scope allows.

The link needs to work in both directions. Check your authorization server's metadata: `protected_resources` must include `https://example.com` with no trailing slash. The plugin doesn't issue or validate tokens.

To stop offering sign-in but keep the issuer listed, set `oauth.disabled: true` and omit `scopes_supported`.

## Route ownership and SPA fallbacks

An agent checks for an issuer even if your site doesn't offer sign-in. A 404 means there's no issuer. Your homepage with a 200 means the agent found metadata it couldn't read.

That's why, when you omit `oauth`, the plugin returns JSON 404 at `/.well-known/oauth-protected-resource` unless you've already registered GET, HEAD or ALL there. Two Elysia routing details can affect this:

- Bun can match a route like `/:org/:repo` before the fallback. Set `manageOAuthRoute: true` to reserve the exact path.
- With `aot: false`, the first matching handler wins. Register your own metadata route first or use `manageOAuthRoute: false`.

If your app already serves metadata, including via `.mount()` or a wildcard, pass `manageOAuthRoute: false` so the plugin stays off that path. You can still set `oauth.issuer` to pick one of several authorization servers, but put `scopes_supported` in your own metadata.

The plugin checks for conflicting GET, HEAD and ALL routes when it mounts. Don't register another handler on a path it owns afterwards. Elysia can replace a handler without warning.

## APIs, agents and extensions

List only endpoints you already serve. For example, to ask agents to use an API instead of browsing:

```ts
poppy({
  organization: { name: "Example", domain: "example.com" },
  web: { disabled: true },
  apis: [{ type: "mcp", url: "https://example.com/mcp", description: "Search the catalog" }],
});
```

`web.disabled` is a preference, not a firewall. If you set it, give agents somewhere else to go: an API (`mcp` or `openapi`) or a conversation endpoint.

To advertise a conversation endpoint and a custom extension:

```ts
import type { PoppyOptions } from "elysia-poppy";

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
```

`poppy(options)` validates the config and builds the documents once at startup. Invalid options throw a `TypeError`. Everything in the documents is public, so keep credentials out of the config.

For UCP Ask, use a single host, include `extensions: { ucp: [{ version: "1" }] }` and point the `ucp` protocol at `https://example.com/.well-known/ucp` on that host. See [`PoppyOptions`](src/options.ts) for the full list of fields.

### Browser join

If you let an agent connect its browser to an existing session, advertise your [browser join](https://personalagentprotocol.org/docs/1.0/spec#web-browsing) endpoint instead of disabling browsing:

```ts
poppy({
  organization: { name: "Example", domain: "example.com" },
  web: { browser_session_endpoint: "https://example.com/join" },
});
```

Leave off the trailing slash and query string. If you offer sign-in, your authorization server must support `poppy:browser-sign-in` and your join endpoint must check for it before accepting a token.

If browser sign-in grants full account access, set `web.unscoped: true`, say so in the scope description and get explicit consent during direct and device sign-in. The plugin publishes the declaration; your server enforces it.

## Hosts, proxies and caching

Serve both routes over HTTPS. If discovery works locally but returns 404 in production, check the `Host` header reaching Elysia. The plugin ignores `X-Forwarded-Host`, so your proxy needs to preserve the original host.

For multiple domains, pass `hosts: ["example.com", "shop.example.com"]`. This replaces the default, so include the original domain if you still want to serve it. Each visitor gets a document naming the host they requested. Links to other protocol versions (`supported_versions`) work only with a single host.

GET and HEAD responses vary by host and normally cache for five minutes. A cookie or a `private`, `no-cache` or `no-store` policy from an earlier hook switches caching to `no-store`. With `aot: false`, registering a `mapResponse` hook before the plugin also turns off caching: Elysia can stop at that hook and skip the final cookie check.

Unlisted hosts, queries and loose trailing-slash aliases get a non-cacheable JSON 404. Set `enabled: false` and purge cached copies to take discovery down.

The peer range starts at 1.4.16. On that patch, a malformed `Host` can reach your SPA instead of these routes, and the dynamic router skips `mapResponse` hooks. Upgrade Elysia rather than trying to fix either in a handler that never runs.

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
