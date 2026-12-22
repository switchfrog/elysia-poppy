import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { poppy, type PoppyOptions } from "../src/index.ts";

const suite = process.env.POPPY_CONFORMANCE ?? "../poppy-conformance";
const { vectors }: { vectors: { id: string; config: PoppyOptions; valid: boolean }[] } = JSON.parse(
  readFileSync(join(suite, "vectors/config-vectors.json"), "utf8"),
);

test("loads all 50 shared vectors", () => {
  assert.equal(new Set(vectors.map(({ id }) => id)).size, 50);
});

for (const { id, config, valid } of vectors) {
  test(id, () => {
    if (valid) poppy(config);
    else assert.throws(() => poppy(config), TypeError);
  });
}
