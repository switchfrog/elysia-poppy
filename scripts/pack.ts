import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const archive = resolve(
  execFileSync("npm", ["pack", "--ignore-scripts", "--silent"], { encoding: "utf8" }).trim(),
);
const cwd = mkdtempSync(join(tmpdir(), "elysia-poppy-consumer-"));
const core = process.argv[2];
try {
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { cwd, stdio: "inherit" });
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
  copyFileSync("consumer/smoke.ts", join(cwd, "smoke.ts"));
  run(
    "npm",
    "install",
    "--ignore-scripts",
    "--no-save",
    "elysia@1.4.34",
    "@types/bun@1.5.0",
    archive,
    ...(core ? [resolve(core)] : []),
  );
  run(
    process.execPath,
    createRequire(import.meta.url).resolve("typescript/bin/tsc"),
    "--strict",
    "--noEmit",
    "--skipLibCheck",
    "--module",
    "NodeNext",
    "smoke.ts",
  );
  run("bun", "smoke.ts");
  run("node", "smoke.ts");
  run(
    "node",
    "-e",
    "require('elysia-poppy').poppy({organization:{name:'Example',domain:'example.test'}})",
  );
  run(
    "npm",
    "install",
    "--ignore-scripts",
    "--no-save",
    "publint@0.3.25",
    "@arethetypeswrong/cli@0.18.6",
  );
  run("node_modules/.bin/publint", "--strict", archive);
  run("node_modules/.bin/attw", archive);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
