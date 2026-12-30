// titles.parquet: a copy of the columns a playlist shows, next to tracks.parquet, in small row
// groups. A playlist looks up ~25 of 2M rows by id; DuckDB opens only the groups an id can be in,
// so small ones make that lookup about 8 times cheaper than reading it from tracks.parquet.
import { existsSync } from "node:fs";
import { readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { lit, pathLit } from "./db.ts";
import type { CatalogManifest } from "./manifest.ts";

export const TITLES_FILE = "titles.parquet";

/** DuckDB's smallest row group. */
const GROUP_ROWS = 2048;

/** The columns of TrackMeta (reader.ts). */
const TITLE_COLUMNS = [
  "track_id",
  "title",
  "artist_credit",
  "release_title",
  "year",
  "isrcs",
  "language",
  "primary_cluster",
  "feature_source",
  "listeners",
  "popularity_pct",
  "length_ms",
];

/** Write titles.parquet for the catalog in `dir`. It names the catalog's digest: see titlesFor. */
export async function writeTitles(dir: string): Promise<{ tracks: number; bytes: number }> {
  const manifest = JSON.parse(
    await readFile(path.join(dir, "manifest.json"), "utf8"),
  ) as CatalogManifest;
  const file = path.join(dir, TITLES_FILE);
  // Written beside it and renamed, so a server starting meanwhile never sees half a file.
  const part = `${file}.part`;
  const instance = await DuckDBInstance.create(":memory:");
  const conn = await instance.connect();
  try {
    await conn.run(`
      COPY (SELECT ${TITLE_COLUMNS.join(", ")}
            FROM read_parquet(${pathLit(path.join(dir, "tracks.parquet"))}) ORDER BY track_id)
      TO ${pathLit(part)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE ${GROUP_ROWS},
                           KV_METADATA {digest: ${lit(manifest.digest)}})`);
    await rename(part, file);
    if (!(await titlesFor(conn, dir, manifest)))
      throw new Error(`${file} doesn't hold the ${manifest.tracks} tracks of its manifest`);
  } finally {
    conn.closeSync();
    instance.closeSync();
    await rm(part, { force: true });
  }
  return { tracks: manifest.tracks, bytes: (await stat(file)).size };
}

/** The path of the catalog's titles.parquet, or null: none there, or one of another catalog. */
export async function titlesFor(
  conn: DuckDBConnection,
  dir: string,
  manifest: CatalogManifest,
): Promise<string | null> {
  const file = path.join(dir, TITLES_FILE);
  if (!existsSync(file)) return null;
  try {
    const [row] = (
      await conn.runAndReadAll(`
        SELECT (SELECT decode(value) FROM parquet_kv_metadata(${pathLit(file)})
                WHERE decode(key) = 'digest') AS digest,
               (SELECT num_rows FROM parquet_file_metadata(${pathLit(file)})) AS tracks`)
    ).getRowObjectsJS() as { digest: string | null; tracks: bigint | number }[];
    return row?.digest === manifest.digest && Number(row.tracks) === manifest.tracks ? file : null;
  } catch {
    return null;
  }
}
