import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Elysia } from "elysia";
import { poppy } from "../src/index.js";

const suite = process.env.POPPY_CONFORMANCE ?? "../poppy-conformance";
const hosts = ["example.test", "www.example.test", "shop.example.test:8443"];
const organization = { name: "Example", domain: hosts[0] };
const issuer = "https://auth.example.test";
const dir = mkdtempSync(join(tmpdir(), "elysia-poppy-"));
const key = join(dir, "key.pem");
const cert = join(dir, "cert.pem");

try {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  for (const mode of ["none", "configured", "disabled"]) {
    const oauth = mode === "none" ? undefined : { issuer, disabled: mode === "disabled" };
    const app = new Elysia().use(poppy({ organization, hosts, oauth })).get("*", () => "spa");
    for (const tls of [undefined, { key: Bun.file(key), cert: Bun.file(cert) }]) {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: app.fetch,
        ...(tls && { tls }),
      });
      try {
        const child = Bun.spawn(
          [
            "node",
            join(suite, "dist/cli.js"),
            "--url",
            server.url.origin,
            "--host",
            hosts[0],
            "--allow-host",
            hosts[1],
            "--allow-host",
            hosts[2],
            "--oauth",
            mode,
            ...(oauth ? ["--issuer", issuer] : []),
            "--json",
          ],
          { env: { ...process.env, NODE_EXTRA_CA_CERTS: cert }, stderr: "inherit" },
        );
        const result = (await new Response(child.stdout).json()) as {
          ok: boolean;
          checks: { ok: boolean }[];
        };
        if ((await child.exited) || !result.ok) {
          throw new Error(JSON.stringify(result.checks?.filter((c) => !c.ok) ?? result));
        }
        console.log(`${server.url.protocol} ${mode}: ${result.checks.length} checks passed`);
      } finally {
        await server.stop(true);
      }
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
