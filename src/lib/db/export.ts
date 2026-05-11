import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { DuckDBDataProtocol } from "@duckdb/duckdb-wasm";
import { zip as fflateZip } from "fflate";
import { duckdbState } from "./duckdb.svelte";

export type ExportKind = "geojson_cached" | "gdal" | "parquet";

export interface ExportFormat {
  id: string;
  label: string;
  ext: string;
  mime: string;
  kind: ExportKind;
  driver?: string;
  rank: number;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
}

interface DriverMeta {
  label: string;
  ext: string;
  mime: string;
  rank: number;
  layerOptions?: string[];
}

const KNOWN_DRIVERS: Record<string, DriverMeta> = {
  GPKG: {
    label: "GeoPackage (.gpkg)",
    ext: ".gpkg",
    mime: "application/geopackage+sqlite3",
    rank: 20,
  },
  "ESRI Shapefile": {
    label: "Shapefile (.shp.zip)",
    ext: ".shp.zip",
    mime: "application/zip",
    rank: 30,
    layerOptions: ["ENCODING=UTF-8"],
  },
  FlatGeobuf: {
    label: "FlatGeobuf (.fgb)",
    ext: ".fgb",
    mime: "application/vnd.flatgeobuf",
    rank: 40,
  },
  LIBKML: {
    label: "KML (.kml)",
    ext: ".kml",
    mime: "application/vnd.google-earth.kml+xml",
    rank: 50,
  },
  KML: {
    label: "KML (.kml)",
    ext: ".kml",
    mime: "application/vnd.google-earth.kml+xml",
    rank: 50,
  },
  GML: {
    label: "GML (.gml)",
    ext: ".gml",
    mime: "application/gml+xml",
    rank: 60,
  },
};

// Single source: the layer loaded from HDX. Loader produces layer_01 (geom)
// and layer_attr (attributes), mirroring edge-matcher.
const LAYER_TABLE = "layer_01";

export const gdalGeoJSONFormat: ExportFormat = {
  id: "gdal:GeoJSON",
  label: "GeoJSON (.geojson)",
  ext: ".geojson",
  mime: "application/geo+json",
  kind: "gdal",
  driver: "GeoJSON",
  rank: 5,
};

let cachedFormats: Promise<ExportFormat[]> | null = null;

export function resetFormatsCache(): void {
  cachedFormats = null;
}

export async function listFormats(): Promise<ExportFormat[]> {
  if (!cachedFormats) cachedFormats = discoverFormats();
  return cachedFormats;
}

async function discoverFormats(): Promise<ExportFormat[]> {
  const conn = duckdbState.conn;
  if (!conn) throw new Error("DuckDB is not ready yet.");

  const formats: ExportFormat[] = [];
  const seenLabels = new Set<string>();
  const pushUnique = (f: ExportFormat) => {
    if (seenLabels.has(f.label)) return;
    seenLabels.add(f.label);
    formats.push(f);
  };

  const drivers = await conn.query("SELECT short_name FROM ST_Drivers() WHERE can_create");
  const available = new Set(
    (drivers.toArray() as Array<{ short_name: string }>).map((r) => r.short_name),
  );

  for (const [shortName, meta] of Object.entries(KNOWN_DRIVERS)) {
    if (!available.has(shortName)) continue;
    pushUnique({
      id: `gdal:${shortName}`,
      label: meta.label,
      ext: meta.ext,
      mime: meta.mime,
      kind: "gdal",
      driver: shortName,
      rank: meta.rank,
    });
  }

  pushUnique({
    id: "parquet",
    label: "GeoParquet (.parquet)",
    ext: ".parquet",
    mime: "application/vnd.apache.parquet",
    kind: "parquet",
    rank: 10,
  });

  formats.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.label.localeCompare(b.label);
  });
  return formats;
}

export async function runExport(
  format: ExportFormat,
  filenameStem: string,
  cachedGeoJSON?: string,
): Promise<ExportResult> {
  const filename = `${filenameStem}${format.ext}`;

  switch (format.kind) {
    case "geojson_cached": {
      if (!cachedGeoJSON) throw new Error("No cached GeoJSON to download.");
      return {
        blob: new Blob([cachedGeoJSON], { type: format.mime }),
        filename,
      };
    }
    case "gdal":
      return exportGdal(format, filenameStem);
    case "parquet":
      return exportParquet(format, filenameStem);
  }
}

function requireDb(): { db: AsyncDuckDB; conn: AsyncDuckDBConnection } {
  const db = duckdbState.db;
  const conn = duckdbState.conn;
  if (!db || !conn) throw new Error("DuckDB is not ready yet.");
  return { db, conn };
}

function exportId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function vfsName(ext: string): string {
  return `__hdx_export_${exportId()}${ext}`;
}

async function readOpfsFileBytes(handle: FileSystemFileHandle): Promise<Uint8Array> {
  const file = await handle.getFile();
  return new Uint8Array(await file.arrayBuffer());
}

async function removeOpfsEntries(name: string): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for (const sfx of ["", "-journal", "-wal", "-shm"]) {
    try {
      await root.removeEntry(name + sfx);
    } catch {
      // not present — fine
    }
  }
}

function quotePath(p: string): string {
  return "'" + p.replace(/'/g, "''") + "'";
}

async function dropFileSafe(db: AsyncDuckDB, name: string): Promise<void> {
  try {
    await db.dropFile(name);
  } catch {
    // best-effort
  }
}

function toBlob(bytes: Uint8Array, type: string): Blob {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return new Blob([ab], { type });
}

async function buildJoinSelect(
  conn: AsyncDuckDBConnection,
  table: string,
  geomExpr: string,
): Promise<string> {
  const attrDesc = await conn.query("DESCRIBE layer_attr");
  const attrSchema = attrDesc.toArray() as Array<{
    column_name: string;
    column_type: string;
  }>;
  const isIncompatible = (t: string) =>
    t === "BLOB" ||
    t === "HUGEINT" ||
    t === "UHUGEINT" ||
    t.startsWith("STRUCT") ||
    t.startsWith("MAP") ||
    t.includes("[]");
  const attrExprs = attrSchema
    .filter((r) => r.column_name !== "fid")
    .map((r) => {
      const col = JSON.stringify(r.column_name);
      return isIncompatible(r.column_type) ? `CAST(b.${col} AS VARCHAR) AS ${col}` : `b.${col}`;
    });
  const cols = attrExprs.length > 0 ? ", " + attrExprs.join(", ") : "";
  return `SELECT ${geomExpr}${cols} FROM ${table} AS a LEFT JOIN layer_attr AS b ON a.fid = b.fid WHERE a.geom IS NOT NULL`;
}

async function exportGdal(format: ExportFormat, stem: string): Promise<ExportResult> {
  const { db, conn } = requireDb();
  const meta = format.driver ? KNOWN_DRIVERS[format.driver] : undefined;
  const select = await buildJoinSelect(conn, LAYER_TABLE, "ST_Multi(a.geom) AS geom");

  const layerOptionsClause =
    meta?.layerOptions && meta.layerOptions.length > 0
      ? `, LAYER_CREATION_OPTIONS (${meta.layerOptions.map(quotePath).join(", ")})`
      : "";

  const layerName = stem;
  const layerNameClause = `, LAYER_NAME ${quotePath(layerName)}`;
  const srsClause = `, SRS 'EPSG:4326'`;
  const filename = `${layerName}${format.ext}`;

  const root = await navigator.storage.getDirectory();
  const baseName = `__hdx_export_${exportId()}`;

  if (format.driver === "ESRI Shapefile") {
    const exts = [".shp", ".shx", ".dbf", ".prj", ".cpg"];
    const companions: Array<{ ext: string; name: string; handle: FileSystemFileHandle }> = [];
    for (const ext of exts) {
      const fname = `${baseName}${ext}`;
      const handle = await root.getFileHandle(fname, { create: true });
      await db.registerFileHandle(fname, handle, DuckDBDataProtocol.BROWSER_FSACCESS, true);
      companions.push({ ext, name: fname, handle });
    }
    try {
      await conn.query(
        `COPY (${select}) TO ${quotePath(`${baseName}.shp`)} WITH (FORMAT GDAL, DRIVER 'ESRI Shapefile'${srsClause}${layerNameClause}${layerOptionsClause})`,
      );
      const filesToZip: Record<string, Uint8Array> = {};
      for (const c of companions) {
        const file = await c.handle.getFile();
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length > 0) {
          filesToZip[`${layerName}${c.ext}`] = bytes;
        }
      }
      if (!filesToZip[`${layerName}.shp`]) {
        throw new Error("Shapefile export produced no .shp output");
      }
      const zipped = await new Promise<Uint8Array>((resolve, reject) => {
        fflateZip(filesToZip, (err, data) => (err ? reject(err) : resolve(data)));
      });
      return { blob: toBlob(zipped, format.mime), filename };
    } finally {
      for (const c of companions) {
        await dropFileSafe(db, c.name);
        try {
          await root.removeEntry(c.name);
        } catch {
          // not present — fine
        }
      }
    }
  }

  const name = `${baseName}${format.ext}`;
  const fileHandle = await root.getFileHandle(name, { create: true });
  await db.registerFileHandle(name, fileHandle, DuckDBDataProtocol.BROWSER_FSACCESS, true);
  try {
    await conn.query(
      `COPY (${select}) TO ${quotePath(name)} WITH (FORMAT GDAL, DRIVER ${quotePath(format.driver!)}${srsClause}${layerNameClause}${layerOptionsClause})`,
    );
    const bytes = await readOpfsFileBytes(fileHandle);
    return { blob: toBlob(bytes, format.mime), filename };
  } finally {
    await dropFileSafe(db, name);
    await removeOpfsEntries(name);
  }
}

async function exportParquet(format: ExportFormat, stem: string): Promise<ExportResult> {
  const { db, conn } = requireDb();
  const select = await buildJoinSelect(conn, LAYER_TABLE, "a.geom AS geometry");

  const path = vfsName(format.ext);
  try {
    await conn.query(`COPY (${select}) TO ${quotePath(path)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
    const bytes = await db.copyFileToBuffer(path);
    return {
      blob: toBlob(bytes, format.mime),
      filename: `${stem}${format.ext}`,
    };
  } finally {
    await dropFileSafe(db, path);
  }
}
