import assert from "node:assert/strict";
import { Elysia } from "elysia";
import { poppy, type PoppyOptions } from "elysia-poppy";

const organization = { name: "Example", domain: "example.test" };
const options: PoppyOptions = { organization };
const app = new Elysia()
  .decorate("company", organization.name)
  .use(poppy(options))
  .get("/", ({ company }) => company.toUpperCase());

const root = "https://example.test";
assert.equal(await (await app.handle(new Request(root))).text(), "EXAMPLE");
const response = await app.handle(new Request(root + "/.well-known/poppy.json"));
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { protocol_version: "1.0", organization, web: {} });
assert.equal(
  (await app.handle(new Request(root + "/.well-known/oauth-protected-resource"))).status,
  404,
);
