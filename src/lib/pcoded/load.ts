import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { DuckDBDataProtocol } from "@duckdb/duckdb-wasm";
import { unzip } from "fflate";
import { getSessionDir, streamToOpfs, type DownloadProgress } from "../hdx/download";
import type { CkanResource } from "../hdx/types";
import { detectTabularFormat, safeFilename, type TabularFormat } from "./formats";

export const PCODED_TABLE = "pcoded_data";

const TABULAR_EXTS = new Set([".csv", ".tsv", ".xlsx", ".xls", ".json"]);

function lowerExt(name: string): string {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i).toLowerCase();
}

function quoteSql(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}

interface PreparedTabular {
  /** OPFS-registered virtual filename. */
  name: string;
  /** Detected format. */
  format: TabularFormat;
  /** OPFS handle for cleanup. */
  handle: FileSystemFileHandle;
}

/**
 * Download a P-coded tabular resource into OPFS. For zipped resources, picks
 * the first contained CSV/TSV/XLSX/XLS/JSON file.
 */
export async function downloadTabular(
  resource: CkanResource,
  onProgress?: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<PreparedTabular> {
  const fmt = detectTabularFormat(resource);
  if (!fmt.loadable && !fmt.likelyZipped) {
    throw new Error(`Unsupported tabular format: "${resource.format}".`);
  }

  const baseName = safeFilename(resource.name, resource.id);
  const downloadName = `${baseName}${fmt.ext}`;
  const sourceUrl = resource.download_url ?? resource.url;
  const handle = await streamToOpfs(sourceUrl, downloadName, onProgress, signal);

  const isZip =
    fmt.likelyZipped ||
    downloadName.toLowerCase().endsWith(".zip") ||
    (resource.format ?? "").toLowerCase().includes("zip");

  if (!isZip) {
    return { name: downloadName, format: fmt.format, handle };
  }

  // Unzip and pick the first tabular entry.
  const file = await handle.getFile();
  const data = new Uint8Array(await file.arrayBuffer());
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(data, (err, result) => (err ? reject(err) : resolve(result)));
  });

  const sessionDir = await getSessionDir();

  let picked: { name: string; bytes: Uint8Array; format: TabularFormat } | null = null;
  for (const [path, bytes] of Object.entries(entries)) {
    if (path.startsWith("__MACOSX/") || bytes.length === 0) continue;
    const inner = path.split("/").pop()!;
    const ext = lowerExt(inner);
    if (!TABULAR_EXTS.has(ext)) continue;
    const format: TabularFormat =
      ext === ".csv" || ext === ".tsv"
        ? "csv"
        : ext === ".xlsx"
          ? "xlsx"
          : ext === ".xls"
            ? "xls"
            : "json";
    picked = { name: inner, bytes, format };
    break;
  }
  if (!picked) {
    throw new Error("Zip contained no supported tabular file (CSV/TSV/XLSX/XLS/JSON).");
  }

  const flatName = `${baseName}__inner${lowerExt(picked.name)}`;
  const innerHandle = await sessionDir.getFileHandle(flatName, { create: true });
  const w = await innerHandle.createWritable();
  const ab = new ArrayBuffer(picked.bytes.byteLength);
  new Uint8Array(ab).set(picked.bytes);
  await w.write(ab);
  await w.close();

  return { name: flatName, format: picked.format, handle: innerHandle };
}

export async function registerTabular(db: AsyncDuckDB, prepared: PreparedTabular): Promise<void> {
  await db.registerFileHandle(
    prepared.name,
    prepared.handle,
    DuckDBDataProtocol.BROWSER_FSACCESS,
    true,
  );
}

export async function disposeTabular(db: AsyncDuckDB, prepared: PreparedTabular): Promise<void> {
  try {
    await db.dropFile(prepared.name);
  } catch {
    // best-effort
  }
}

export interface IngestResult {
  rowCount: number;
  columns: Array<{ name: string; type: string }>;
  hxlTags: Record<string, string>;
}

/** Ingest the prepared file into the `pcoded_data` table (in attached `hdx` schema). */
export async function ingestTabular(
  conn: AsyncDuckDBConnection,
  prepared: PreparedTabular,
): Promise<IngestResult> {
  await conn.query(`DROP TABLE IF EXISTS ${PCODED_TABLE}`);

  let hxlTags: Record<string, string> = {};
  if (prepared.format === "csv") {
    hxlTags = await ingestCsv(conn, prepared.name, prepared.handle);
  } else if (prepared.format === "xlsx" || prepared.format === "xls") {
    await ingestExcel(conn, prepared.name);
  } else if (prepared.format === "json") {
    await ingestJson(conn, prepared.name);
  } else {
    throw new Error(`Unsupported format for ingest: ${prepared.format}`);
  }

  const desc = await conn.query(`DESCRIBE ${PCODED_TABLE}`);
  const columns = (desc.toArray() as Array<{ column_name: string; column_type: string }>).map(
    (r) => ({ name: r.column_name, type: r.column_type }),
  );

  const countRows = await conn.query(`SELECT COUNT(*)::BIGINT AS n FROM ${PCODED_TABLE}`);
  const n = countRows.toArray()[0] as { n: bigint };
  const rowCount = Number(n.n);

  return { rowCount, columns, hxlTags };
}

async function ingestCsv(
  conn: AsyncDuckDBConnection,
  file: string,
  handle: FileSystemFileHandle,
): Promise<Record<string, string>> {
  const path = quoteSql(file);
  // Read HXL tags from the raw file before letting DuckDB auto-detect (which
  // sometimes silently treats the HXL row as part of header detection).
  const hxlTags = await readHxlFromFile(handle);

  await conn.query(`
    CREATE OR REPLACE TABLE ${PCODED_TABLE} AS
    SELECT * FROM read_csv_auto(${path}, header=true, sample_size=-1)
  `);

  // If DuckDB happened to keep the HXL row as a data row, drop it.
  if (Object.keys(hxlTags).length > 0) {
    const desc = await conn.query(`DESCRIBE ${PCODED_TABLE}`);
    const cols = (desc.toArray() as Array<{ column_name: string }>).map((r) => r.column_name);
    if (cols.length > 0) {
      const firstCol = '"' + cols[0].replace(/"/g, '""') + '"';
      try {
        await conn.query(`DELETE FROM ${PCODED_TABLE} WHERE CAST(${firstCol} AS VARCHAR) LIKE '#%'`);
      } catch {
        // ignore if cast fails (typed column)
      }
    }
  }
  return hxlTags;
}

/**
 * Read up to the first ~64KB of the CSV file directly from OPFS, parse the
 * first two lines, and return a column → HXL-tag map when the second line is
 * a HXL hashtag row (every non-empty cell starts with '#').
 */
async function readHxlFromFile(
  handle: FileSystemFileHandle,
): Promise<Record<string, string>> {
  try {
    const f = await handle.getFile();
    const slice = await f.slice(0, 64 * 1024).text();
    const lines = slice.split(/\r?\n/, 3);
    if (lines.length < 2) return {};
    const header = parseCsvLine(lines[0]);
    const tagsLine = parseCsvLine(lines[1]);
    const nonEmpty = tagsLine.filter((v) => v.trim() !== "");
    if (nonEmpty.length === 0) return {};
    if (!nonEmpty.every((v) => v.trim().startsWith("#"))) return {};
    const out: Record<string, string> = {};
    for (let i = 0; i < header.length && i < tagsLine.length; i++) {
      const tag = tagsLine[i].trim();
      if (tag.startsWith("#")) out[header[i]] = tag;
    }
    return out;
  } catch {
    return {};
  }
}

/** Minimal CSV line parser handling quoted fields with `""` escapes. */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        cur += c;
      }
    } else {
      if (c === '"') inQ = true;
      else if (c === ",") {
        out.push(cur);
        cur = "";
      } else {
        cur += c;
      }
    }
  }
  out.push(cur);
  return out;
}

async function ingestExcel(conn: AsyncDuckDBConnection, file: string): Promise<void> {
  const path = quoteSql(file);
  try {
    try {
      await conn.query("LOAD excel;");
    } catch {
      await conn.query("INSTALL excel; LOAD excel;");
    }
    await conn.query(`
      CREATE OR REPLACE TABLE ${PCODED_TABLE} AS
      SELECT * FROM read_xlsx(${path}, header=true)
    `);
    return;
  } catch (e) {
    console.warn("DuckDB excel extension failed, falling back to SheetJS:", e);
  }

  // SheetJS fallback. Lazy-import to avoid pulling it for non-XLSX paths.
  const XLSX = await import("xlsx");
  const sessionDir = await getSessionDir();
  const fileHandle = await sessionDir.getFileHandle(file);
  const f = await fileHandle.getFile();
  const buf = await f.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const firstSheetName = wb.SheetNames[0];
  const sheet = wb.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });

  // Write rows as newline-delimited JSON for DuckDB's read_json_auto.
  const njsonName = `${file}.ndjson`;
  const njsonHandle = await sessionDir.getFileHandle(njsonName, { create: true });
  const w = await njsonHandle.createWritable();
  const enc = new TextEncoder();
  for (const r of rows) {
    await w.write(enc.encode(JSON.stringify(r) + "\n"));
  }
  await w.close();

  // Register and ingest the temporary NDJSON.
  // The conn doesn't expose registerFileHandle, so we use the same path
  // pattern: caller must have registered via db. Re-register from here using
  // the connection's underlying db is not accessible — instead, drop into a
  // pre-registered path by reusing the OPFS path. DuckDB-WASM allows passing
  // an opfs:// URL or a registered virtual name. We register via the duckdbState.
  const { duckdbState } = await import("../db/duckdb.svelte");
  const db = duckdbState.db;
  if (!db) throw new Error("DuckDB not initialized for SheetJS fallback.");
  await db.registerFileHandle(njsonName, njsonHandle, DuckDBDataProtocol.BROWSER_FSACCESS, true);

  await conn.query(`
    CREATE OR REPLACE TABLE ${PCODED_TABLE} AS
    SELECT * FROM read_json_auto(${quoteSql(njsonName)}, format='newline_delimited')
  `);

  // Keep the NDJSON file registered for the session; cleanup happens with the
  // session OPFS dir on beforeunload.
}

async function ingestJson(conn: AsyncDuckDBConnection, file: string): Promise<void> {
  const path = quoteSql(file);
  try {
    await conn.query(`
      CREATE OR REPLACE TABLE ${PCODED_TABLE} AS
      SELECT * FROM read_json_auto(${path})
    `);
  } catch (e) {
    throw new Error(`Failed to parse JSON: ${e instanceof Error ? e.message : String(e)}`);
  }

  // Detect CKAN-style envelope: a single row with a `records` LIST<STRUCT>.
  const desc = await conn.query(`DESCRIBE ${PCODED_TABLE}`);
  const schema = desc.toArray() as Array<{ column_name: string; column_type: string }>;
  const countRows = await conn.query(`SELECT COUNT(*)::BIGINT AS n FROM ${PCODED_TABLE}`);
  const n = Number((countRows.toArray()[0] as { n: bigint }).n);

  if (n === 1) {
    const listish = schema.find(
      (s) =>
        /^(records|result|data|rows)$/i.test(s.column_name) &&
        /^STRUCT|^MAP|\[\]$|LIST/i.test(s.column_type),
    );
    if (listish) {
      await conn.query(`DROP TABLE ${PCODED_TABLE}`);
      await conn.query(`
        CREATE OR REPLACE TABLE ${PCODED_TABLE} AS
        SELECT u.* FROM (
          SELECT UNNEST(${JSON.stringify(listish.column_name)}) AS u
          FROM read_json_auto(${path})
        ) t
      `);
    }
  }
}
