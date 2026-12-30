import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { loadBankFromDisk } from "@abtune/bank/node";
import { afterAll, describe, expect, it } from "vitest";
import { abtuneCompress } from "../src/compress-plugin.ts";
import { createApp } from "../src/server/app.ts";

const repo = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));

describe("packed assets", async () => {
  const { bank } = await loadBankFromDisk(["*.yaml"], { cwd: repo("data/questions") });
  if (!bank) throw new Error("seed bank failed to load");
  const dir = await mkdtemp(path.join(tmpdir(), "abtune-packed-"));
  afterAll(() => rm(dir, { recursive: true, force: true }));
  const script = `console.log(${JSON.stringify("tune ".repeat(2000))});`;
  await mkdir(path.join(dir, "assets"));
  await writeFile(path.join(dir, "assets/index-abc.js"), script);
  await writeFile(path.join(dir, "assets/tiny-abc.js"), "1;");
  const plugin = abtuneCompress() as unknown as {
    configResolved(c: { root: string; build: { outDir: string } }): void;
    closeBundle(): Promise<void>;
  };
  plugin.configResolved({ root: dir, build: { outDir: "." } });
  await plugin.closeBundle();
  const app = createApp({ bank, version: "9.9.9", staticRoot: dir });
  const get = (file: string, accept?: string) =>
    app.request(`/assets/${file}`, accept ? { headers: { "accept-encoding": accept } } : {});

  it("sends the packed copy a browser takes, cached for good", async () => {
    for (const [accept, encoding, unpack] of [
      ["gzip, deflate, br, zstd", "br", brotliDecompressSync],
      ["gzip", "gzip", gunzipSync],
    ] as const) {
      const res = await get("index-abc.js", accept);
      expect(res.headers.get("content-encoding")).toBe(encoding);
      expect(res.headers.get("vary")?.toLowerCase()).toContain("accept-encoding");
      expect(res.headers.get("content-type")).toMatch(/javascript/);
      expect(res.headers.get("cache-control")).toContain("immutable");
      const body = Buffer.from(await res.arrayBuffer());
      expect(body.length).toBeLessThan(script.length / 10);
      expect(unpack(body).toString()).toBe(script);
    }
  });

  it("sends the plain file otherwise", async () => {
    for (const res of [await get("index-abc.js"), await get("tiny-abc.js", "br")]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-encoding")).toBeNull();
    }
    expect(await (await get("index-abc.js")).text()).toBe(
      await readFile(path.join(dir, "assets/index-abc.js"), "utf8"),
    );
  });
});
