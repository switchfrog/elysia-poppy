import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
function compile(...args: string[]) {
  execFileSync(process.execPath, [tsc, "-p", "build.tsconfig.json", ...args], {
    stdio: "inherit",
  });
}

rmSync("dist", { recursive: true, force: true });
compile();
compile("--module", "commonjs", "--moduleResolution", "node", "--outDir", "dist/cjs");
writeFileSync("dist/cjs/package.json", '{"type":"commonjs"}\n');
