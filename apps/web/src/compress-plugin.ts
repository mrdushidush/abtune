import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

/** Smaller files aren't worth a second copy. */
const MIN_BYTES = 1024;

/**
 * Packs the built scripts and styles once, at the highest setting: `<file>.br` and `<file>.gz` next
 * to each file in assets/, which the server sends as they are (app.ts, `precompressed`).
 */
export function abtuneCompress(): Plugin {
  let outDir = "";
  return {
    name: "abtune-compress",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const assets = path.join(outDir, "assets");
      const names = await readdir(assets).catch(() => []);
      await Promise.all(names.filter((n) => /\.(js|css|svg|json)$/.test(n)).map(pack));
      async function pack(name: string) {
        const file = path.join(assets, name);
        const data = await readFile(file);
        if (data.length < MIN_BYTES) return;
        const br = await promisify(brotliCompress)(data, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: 11,
            [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
          },
        });
        await writeFile(`${file}.br`, br);
        await writeFile(`${file}.gz`, await promisify(gzip)(data, { level: 9 }));
      }
    },
  };
}
