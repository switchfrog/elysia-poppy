import { expect, test } from "bun:test";
import { cors } from "@elysiajs/cors";
import { swagger } from "@elysiajs/swagger";
import { Elysia } from "elysia";
import { poppy } from "../src/index.js";

const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";
const organization = { name: "Example", domain: "example.test" };
const issuer = "https://auth.example.test/company";
const endpoint = "https://example.test/support";

function request(path: string, method = "GET", host = organization.domain) {
  return new Request(`https://example.test${path}`, {
    method,
    headers: { host, "x-forwarded-host": "example.test" },
  });
}

test("snapshots the public configuration, separating discovery and resource scopes", async () => {
  const scopes = { "orders:read": "See orders" };
  const scope_hints = { "orders:read": { changes: "none", personal_data: true } } as const;
  const agent = {
    protocols: [{ type: "poppy", endpoint, description: "Returns", access: "signed_in" }],
  } as const;
  const tasks = { endpoint: "https://example.test/tasks" };
  const extensions = {
    "example.test/delivery": [{ version: "2", endpoint, modes: ["pickup"] }],
    "mediated-sign-in": [
      {
        version: "1",
        fields: [{ name: "pin", label: "PIN", secret: true }],
        scopes: ["orders:read"],
      },
    ],
  };
  const web = { unscoped: true, browser_session_endpoint: "https://example.test/join" };
  const apis = [{ type: "mcp", url: endpoint, description: "Search" }] as const;
  const hosts = ["Shop.example.test:8443"];
  const plugin = poppy({
    organization,
    hosts,
    apis,
    web,
    agent,
    tasks,
    extensions,
    oauth: { issuer, scopes, scope_hints, scopes_supported: ["orders:read", "orders:read"] },
  });
  hosts.push("example.test");
  scopes["orders:read"] = "Changed";
  const app = new Elysia().use(plugin);
  expect((await app.handle(request(discovery))).status).toBe(404);
  const domain = "shop.example.test:8443";
  expect(await (await app.handle(request(discovery, "GET", domain))).json()).toEqual({
    protocol_version: "1.0",
    organization: { name: "Example", domain },
    apis,
    web,
    agent,
    tasks,
    extensions,
    auth: { issuer, scopes: { "orders:read": "See orders" }, scope_hints },
  });
  expect(await (await app.handle(request(metadata, "GET", domain))).json()).toEqual({
    resource: `https://${domain}`,
    authorization_servers: [issuer],
    scopes_supported: ["orders:read"],
  });
});

test("empty scopes are absent and disabled sign-in retains issuer discovery", async () => {
  const app = new Elysia().use(
    poppy({ organization, oauth: { issuer, disabled: true, scopes_supported: [] } }),
  );
  expect(await (await app.handle(request(metadata))).json()).toEqual({
    resource: "https://example.test",
    authorization_servers: [issuer],
  });
  expect(await (await app.handle(request(discovery))).json()).toMatchObject({
    auth: { disabled: true, issuer },
  });
});

test("GET and HEAD share headers, other methods do not parse request bodies", async () => {
  const app = new Elysia().use(poppy({ organization, oauth: { issuer } })).all("*", () => "spa");
  for (const path of [discovery, metadata]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await app.handle(request(path, method, "EXAMPLE.TEST:443"));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.headers.get("cache-control")).toBe("public, max-age=300");
      expect(response.headers.get("vary")).toBe("Host");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      if (method === "HEAD") expect(await response.text()).toBe("");
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const response = await app.handle(
        new Request(`https://example.test${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: "{",
        }),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  }
});

test("disabled, unlisted and ambiguous requests cannot inherit edge caching", async () => {
  const app = new Elysia()
    .headers({ "CDN-Cache-Control": "public", "Cache-Control": "public" })
    .use(poppy({ organization }))
    .get("*", () => "spa");
  const disabled = new Elysia().use(poppy({ organization, enabled: false, oauth: { issuer } }));
  for (const response of [
    await app.handle(request(metadata)),
    await app.handle(request(discovery, "GET", "example.test:8443:443")),
    await app.handle(request(discovery, "GET", "other.test")),
    await app.handle(request(discovery + "/")),
    await app.handle(request(discovery + "?q=test")),
    await disabled.handle(request(discovery)),
    await disabled.handle(request(metadata)),
  ]) {
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.has("cdn-cache-control")).toBe(false);
    expect(await response.json()).toEqual({ statusCode: 404 });
  }
});

for (const method of ["get", "all"] as const) {
  for (const first of [true, false]) {
    test(`preserves app.${method} metadata ${first ? "before" : "after"} the plugin`, async () => {
      const app = new Elysia();
      if (first) app.route(method.toUpperCase(), metadata, () => "app");
      app.use(poppy({ organization }));
      if (!first) app.route(method.toUpperCase(), metadata, () => "app");
      expect(await (await app.handle(request(metadata))).text()).toBe("app");
    });
  }
}

test("scopes follow group prefixes, without intercepting siblings or unmanaged metadata", async () => {
  const app = new Elysia()
    .group("/group", (group) =>
      group.use(poppy({ organization, oauth: { issuer }, manageOAuthRoute: false })),
    )
    .get("*", () => "spa");
  expect((await app.handle(request("/group" + discovery))).headers.get("vary")).toBe("Host");
  for (const path of [discovery, metadata, "/group" + metadata, "/.well-known/other"]) {
    expect(await (await app.handle(request(path))).text()).toBe("spa");
  }
});

for (const aot of [true, false]) {
  test(`explicit method routes coexist with wildcards (aot: ${aot})`, async () => {
    const app = new Elysia({ aot })
      .post(metadata, () => "owner")
      .use(poppy({ organization: { ...organization, name: "Café" } }))
      .get("*", () => "spa");
    expect(await (await app.handle(request(metadata, "POST"))).text()).toBe("owner");
    for (const path of [discovery, metadata]) {
      const get = await app.handle(request(path));
      expect(get.status).toBe(path === metadata ? 404 : 200);
      const head = await app.handle(request(path, "HEAD"));
      expect(head.status).toBe(get.status);
      expect(await head.text()).toBe("");
      expect(head.headers.get("content-length")).toBe(String((await get.bytes()).length));
    }
  });
}

test("refuses conflicting managed metadata and accepts explicit delegation", () => {
  const app = new Elysia().get(metadata, () => "app");
  expect(() => app.use(poppy({ organization, oauth: { issuer } }))).toThrow("manageOAuthRoute");
  app.use(poppy({ organization, oauth: { issuer }, manageOAuthRoute: false }));
});

test("a mapper mutating the Response directly cannot make cookies publicly cacheable", async () => {
  const app = new Elysia()
    .mapResponse(({ response }) => {
      if (response instanceof Response) {
        response.headers.set("set-cookie", "id=direct");
        response.headers.set("surrogate-control", "max-age=900");
        response.headers.set("Vary", "Origin");
      }
    })
    .use(poppy({ organization }));
  const result = await app.handle(request(discovery));
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(result.headers.has("surrogate-control")).toBe(false);
  expect(result.headers.get("set-cookie")).toContain("id=direct");
  expect(result.headers.get("vary")).toContain("Origin");
  expect(result.headers.get("vary")).toContain("Host");
});

test("an existing private cache policy cannot be made public by discovery", async () => {
  const app = new Elysia()
    .headers({ "Cache-Control": "private, max-age=15" })
    .use(poppy({ organization }));
  const result = await app.handle(request(discovery));
  expect(result.headers.get("cache-control")).toBe("no-store");
});

test("a cookie set by the host makes discovery uncacheable", async () => {
  const app = new Elysia()
    .onBeforeHandle(({ cookie }) => {
      cookie.sid.value = "visitor";
    })
    .use(poppy({ organization }));
  const response = await app.handle(request(discovery));
  expect(response.headers.get("set-cookie")).toContain("sid=visitor");
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("explicit metadata reservation outranks a native two-segment route", async () => {
  const app = new Elysia()
    .get("/:org/:repo", () => "spa")
    .use(poppy({ organization, manageOAuthRoute: true }))
    .listen({ hostname: "127.0.0.1", port: 0 });
  try {
    const get = (path: string) =>
      fetch(new URL(path, app.server!.url), { headers: { host: organization.domain } });
    expect(await (await get(discovery)).json()).toEqual({
      protocol_version: "1.0",
      organization,
      web: {},
    });
    expect((await get(metadata)).status).toBe(404);
    expect(await (await get("/example/repo")).text()).toBe("spa");
  } finally {
    await app.stop(true);
  }
});

test("Bun listener keeps CORS, Swagger and wildcard routing intact", async () => {
  const origin = "https://client.test";
  const app = new Elysia()
    .use(cors({ origin: [origin] }))
    .use(swagger({ excludeStaticFile: false }))
    .get("/visible.json", () => "ok")
    .get("/health", () => "ok")
    .get("*", () => "spa")
    .use(poppy({ organization }))
    .listen({ hostname: "127.0.0.1", port: 0 });
  try {
    const get = (path: string) =>
      fetch(new URL(path, app.server!.url), { headers: { host: organization.domain, origin } });
    const response = await get(discovery);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("vary")).toContain("Origin");
    expect(response.headers.get("vary")).toContain("Host");
    expect(await response.json()).toEqual({ protocol_version: "1.0", organization, web: {} });
    expect((await get(metadata)).status).toBe(404);
    expect(await (await get("/else")).text()).toBe("spa");
    const spec = (await (await get("/swagger/json")).json()) as { paths: Record<string, unknown> };
    expect(spec.paths).toHaveProperty("/health");
    expect(Object.keys(spec.paths)).toContain("/visible.json");
    expect(Object.keys(spec.paths)).not.toContain(discovery);
    expect(Object.keys(spec.paths)).not.toContain(metadata);
  } finally {
    await app.stop(true);
  }
});

for (const aot of [true, false]) {
  test(`a mapper returning the response cannot cache a session cookie (aot: ${aot})`, async () => {
    let mapped = false;
    const app = new Elysia({ aot })
      .mapResponse(({ response, set }) => {
        if (!(response instanceof Response)) return;
        mapped = true;
        set.headers["Set-Cookie"] = "sid=visitor";
        return response;
      })
      .use(poppy({ organization, oauth: { issuer } }));
    for (const path of [discovery, metadata]) {
      for (const method of ["GET", "HEAD"]) {
        mapped = false;
        const response = await app.handle(request(path, method));
        expect(response.status).toBe(200);
        if (mapped) expect(response.headers.get("set-cookie")).toContain("sid=visitor");
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
    }
  });

  test(`host parsers cannot turn a discovery miss or malformed POST into a parse error (aot: ${aot})`, async () => {
    const app = new Elysia({ aot }).onParse(() => undefined).use(poppy({ organization }));
    for (const method of ["GET", "HEAD"]) {
      expect((await app.handle(request(metadata, method))).status).toBe(404);
    }
    const post = await app.handle(
      new Request(`https://example.test${discovery}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
    expect(post.headers.get("cache-control")).toBe("no-store");
  });

  test(`late hooks cannot enable caching or lose Vary tokens (aot: ${aot})`, async () => {
    const app = new Elysia({ aot })
      .onAfterHandle(({ set, cookie, request }) => {
        if (request.headers.has("jar")) cookie.sid.set({ value: "jar", httpOnly: true });
        if (request.headers.has("raw")) set.headers["Set-Cookie"] = "id=raw";
        if (request.headers.has("private")) set.headers["cache-control"] = "private, no-store";
        set.headers["Surrogate-Control"] = "max-age=600";
        set.headers["Cloudflare-CDN-Cache-Control"] = "public";
        set.headers.vary = "Origin";
      })
      .mapResponse(({ set }) => {
        set.headers["Netlify-CDN-Cache-Control"] = "max-age=600";
        set.headers["CDN-Cache-Control"] = "public";
      })
      .use(poppy({ organization, oauth: { issuer } }));
    for (const path of [discovery, metadata]) {
      for (const method of ["GET", "HEAD"]) {
        for (const key of ["jar", "raw", "private", "denied"]) {
          const req = request(path, method, key === "denied" ? "other.test" : organization.domain);
          req.headers.set(key, "1");
          const response = await app.handle(req);
          expect(response.status).toBe(key === "denied" ? 404 : 200);
          if (key === "raw" || key === "jar")
            expect(response.headers.get("set-cookie")).toContain(key);
          expect(response.headers.get("cache-control")).toBe("no-store");
          expect(response.headers.get("vary")).toContain("Origin");
          expect(response.headers.get("vary")).toContain("Host");
          for (const name of [
            "surrogate-control",
            "cdn-cache-control",
            "netlify-cdn-cache-control",
            "cloudflare-cdn-cache-control",
          ])
            expect(response.headers.has(name)).toBe(false);
        }
      }
    }
  });

  test(`conditional requests honor method and host before preconditions (aot: ${aot})`, async () => {
    const app = new Elysia({ aot }).use(poppy({ organization, oauth: { issuer } }));
    for (const path of [discovery, metadata]) {
      for (const method of ["GET", "HEAD"]) {
        const req = request(path, method);
        req.headers.set("if-match", "*");
        req.headers.set("if-none-match", '"other"');
        expect((await app.handle(req)).status).toBe(200);
        req.headers.set("if-none-match", "*");
        const fresh = await app.handle(req);
        expect(fresh.status).toBe(304);
        expect(await fresh.text()).toBe("");
        expect(fresh.headers.get("vary")).toContain("Host");
        expect(fresh.headers.get("cache-control")).toBe("public, max-age=300");
        req.headers.set("if-match", '"missing"');
        const failed = await app.handle(req);
        expect(failed.status).toBe(412);
        expect(failed.headers.get("cache-control")).toBe("no-store");
        if (method === "HEAD") expect(await failed.text()).toBe("");
        else expect(await failed.json()).toEqual({ statusCode: 412 });
      }
      for (const [req, status] of [
        [request(path, "GET", "other.test"), 404],
        [request(path, "POST"), 405],
      ] as const) {
        req.headers.set("if-match", '"missing"');
        expect((await app.handle(req)).status).toBe(status);
      }
    }
  });
}

test("a second registration cannot split issuer discovery across routes", () => {
  for (const first of [poppy({ organization }), poppy({ organization, oauth: { issuer } })]) {
    const app = new Elysia().use(first);
    expect(() => app.use(poppy({ organization, enabled: false }))).toThrow("existing");
    expect(() => app.use(poppy({ organization, oauth: { issuer } }))).toThrow("existing");
  }
});

test("route ownership includes HEAD and loose aliases at the current prefix", async () => {
  for (const path of [discovery, metadata]) {
    for (const method of ["GET", "ALL", "HEAD"]) {
      const app = new Elysia({ prefix: "/api" }).route(method, path + "/", () => "owner");
      expect(() => app.use(poppy({ organization, oauth: { issuer } }))).toThrow(TypeError);
      expect(
        await (await app.handle(request("/api" + path, method === "HEAD" ? "HEAD" : "GET"))).text(),
      ).toBe("owner");
    }
  }
  const strict = new Elysia({ strictPath: true })
    .get(metadata + "/", () => "owner")
    .use(poppy({ organization, oauth: { issuer } }));
  expect(await (await strict.handle(request(metadata + "/"))).text()).toBe("owner");
  expect(await (await strict.handle(request(metadata))).json()).toHaveProperty("resource");
});

test("an app GET added after managed metadata also owns the automatic HEAD", async () => {
  const app = new Elysia()
    .use(poppy({ organization, oauth: { issuer } }))
    .get(metadata, () => new Response("app", { headers: { "X-Owner": "app" } }));
  for (const method of ["GET", "HEAD"]) {
    const response = await app.handle(request(metadata, method));
    expect(response.headers.get("x-owner")).toBe("app");
    expect(response.headers.has("cache-control")).toBe(false);
  }
});

test("HEAD measures encoded bytes and late hooks see the actual status", async () => {
  const statuses: unknown[] = [];
  const app = new Elysia()
    .onAfterHandle(({ set }) => {
      statuses.push(set.status);
    })
    .use(poppy({ organization: { ...organization, name: "Café" } }));
  const get = await app.handle(request(discovery));
  const head = await app.handle(request(discovery, "HEAD"));
  expect(head.headers.get("content-length")).toBe(String((await get.bytes()).length));
  await app.handle(request(metadata));
  await app.handle(request(discovery, "POST"));
  expect(statuses).toEqual([200, 200, 404, 405]);
});
