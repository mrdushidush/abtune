import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBankFromDisk } from "@abtune/bank/node";
import { afterAll, describe, expect, it } from "vitest";
import { Db } from "../src/db.ts";
import { loadCatalog } from "../src/reader.ts";
import { TITLES_FILE, writeTitles } from "../src/titles.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

describe("titles.parquet", async () => {
  const { bank } = await loadBankFromDisk(["*.yaml"], { cwd: path.join(REPO, "data/questions") });
  if (!bank) throw new Error("bank failed to load");
  // The committed fixture as a parquet catalog.
  const dir = await mkdtemp(path.join(tmpdir(), "abtune-titles-"));
  const fixture = path.join(REPO, "data/catalog-fixture");
  await copyFile(path.join(fixture, "tracks.jsonl.gz"), path.join(dir, "tracks.jsonl.gz"));
  await copyFile(path.join(fixture, "manifest.json"), path.join(dir, "manifest.json"));
  const plain = await loadCatalog(dir, bank.dimensions, { threads: 2 });
  const db = await Db.open(":memory:", { threads: 2 });
  await db.run(`COPY (SELECT * REPLACE (clusters::MAP(VARCHAR, FLOAT) AS clusters)
      FROM read_json('${path.join(dir, "tracks.jsonl.gz").replaceAll("\\", "/")}', format = 'newline_delimited',
        columns = {track_id: 'VARCHAR', title: 'VARCHAR', artist_credit: 'VARCHAR', release_title: 'VARCHAR',
          year: 'INTEGER', isrcs: 'VARCHAR[]', language: 'VARCHAR', primary_cluster: 'VARCHAR',
          feature_source: 'VARCHAR', listeners: 'BIGINT', popularity_pct: 'DOUBLE', length_ms: 'INTEGER',
          clusters: 'MAP(VARCHAR, FLOAT)'}))
    TO '${path.join(dir, "tracks.parquet").replaceAll("\\", "/")}' (FORMAT parquet)`);
  db.close();
  await writeTitles(dir);
  // Read the columns from the JSON lines again, and the titles from titles.parquet.
  await rm(path.join(dir, "tracks.parquet"));
  const quick = await loadCatalog(dir, bank.dimensions, { threads: 2, lookupThreads: 1 });
  afterAll(async () => {
    plain.close();
    quick.close();
    await rm(dir, { recursive: true, force: true });
  });
  const some = [4999, 0, 17, 2048, 2047, 3000, 17];

  it("gives the same rows as the catalog itself, in the order asked", async () => {
    expect([plain.titles, quick.titles]).toEqual([false, true]);
    const rows = await quick.meta(some);
    expect(rows).toEqual(await plain.meta(some));
    expect(rows.map((r) => r.track_id)).toEqual(some.map((i) => quick.trackId(i)));
  });

  it("is ignored when it belongs to another catalog, or is broken", async () => {
    const manifest = path.join(dir, "manifest.json");
    const text = await readFile(manifest, "utf8");
    const m = JSON.parse(text) as { digest: string };
    await writeFile(manifest, JSON.stringify({ ...m, digest: "0".repeat(64) }));
    const other = await loadCatalog(dir, bank.dimensions, { threads: 2 });
    expect(other.titles).toBe(false);
    other.close();
    await writeFile(manifest, text);
    await writeFile(path.join(dir, TITLES_FILE), "not a parquet file");
    const broken = await loadCatalog(dir, bank.dimensions, { threads: 2 });
    expect(broken.titles).toBe(false);
    expect(await broken.meta(some)).toEqual(await plain.meta(some));
    broken.close();
  });
});
