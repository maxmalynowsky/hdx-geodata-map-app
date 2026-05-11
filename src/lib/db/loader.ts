import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { DuckDBDataProtocol } from "@duckdb/duckdb-wasm";
import { unzip } from "fflate";

// Strips the GeoParquet "geo" key from the Parquet footer to disable DuckDB
// spatial extension's metadata-parsing hook (which throws on certain
// non-numeric fields). Geometry then surfaces as a plain BLOB (WKB).
function removeGeoMetaKey(buffer: Uint8Array): Uint8Array {
  const len = buffer.length;
  if (len < 12) return buffer;
  const footerSize =
    buffer[len - 8] | (buffer[len - 7] << 8) | (buffer[len - 6] << 16) | (buffer[len - 5] << 24);
  const footerStart = len - 8 - footerSize;
  if (footerStart < 4 || footerSize <= 0) return buffer;
  const needle = new Uint8Array([0x18, 0x03, 0x67, 0x65, 0x6f]);
  const result = new Uint8Array(buffer);
  for (let i = footerStart; i <= footerStart + footerSize - needle.length; i++) {
    if (
      result[i] === needle[0] &&
      result[i + 1] === needle[1] &&
      result[i + 2] === needle[2] &&
      result[i + 3] === needle[3] &&
      result[i + 4] === needle[4]
    ) {
      result[i + 2] = 0x5f;
      result[i + 3] = 0x5f;
      result[i + 4] = 0x5f;
      break;
    }
  }
  return result;
}

export const SINGLE_EXTS = [
  ".parquet",
  ".geojson",
  ".geojsonl",
  ".gpkg",
  ".fgb",
  ".kml",
  ".gml",
  ".gpx",
];
export const SHP_EXTS = [".shp", ".dbf", ".shx", ".prj", ".cpg"];

function loadGeomExpr(geomType: string, quotedCol: string): string {
  if (geomType === "BLOB") return `ST_Force2D(ST_MakeValid(ST_GeomFromWKB(${quotedCol})))`;
  if (geomType !== "GEOMETRY")
    return `ST_Force2D(ST_Transform(ST_MakeValid(${quotedCol}), 'EPSG:4326'))`;
  return `ST_Force2D(ST_MakeValid(${quotedCol}))`;
}

function ext(name: string): string {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i).toLowerCase();
}

function isSupported(name: string): boolean {
  const e = ext(name);
  return SINGLE_EXTS.includes(e) || SHP_EXTS.includes(e);
}

async function extractZip(file: File): Promise<File[]> {
  const data = new Uint8Array(await file.arrayBuffer());
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(data, (err, result) => (err ? reject(err) : resolve(result)));
  });
  const extracted: File[] = [];
  for (const [path, bytes] of Object.entries(entries)) {
    if (path.startsWith("__MACOSX/") || bytes.length === 0) continue;
    const name = path.split("/").pop()!;
    const inner = new File([bytes.slice()], name);
    Object.defineProperty(inner, "webkitRelativePath", {
      value: path,
      writable: false,
      configurable: true,
      enumerable: true,
    });
    extracted.push(inner);
  }
  return extracted;
}

async function expandZips(files: File[]): Promise<File[]> {
  const result: File[] = [];
  for (const file of files) {
    if (ext(file.name) === ".zip") {
      result.push(...(await extractZip(file)));
    } else {
      result.push(file);
    }
  }
  return result;
}

export interface OpfsRegistered {
  /** Virtual name used for ST_Read / read_parquet (and for db.dropFile cleanup) */
  name: string;
  /** OPFS handle. Caller is responsible for OPFS-side cleanup; this loader just dropFile's it. */
  handle: FileSystemFileHandle;
}

interface PreparedInput {
  filePath: string;
  isParquet: boolean;
  /** Virtual names that loader registered itself and should drop after load. */
  registeredByLoader: string[];
}

async function prepareFromFiles(
  db: AsyncDuckDB,
  files: File[],
): Promise<PreparedInput> {
  const expanded = await expandZips(files);
  const filtered = expanded.filter((f) => isSupported(f.name));

  const shp = filtered.filter((f) => SHP_EXTS.includes(ext(f.name)));
  if (shp.length > 0) {
    const relPaths = shp.map(
      (f) => (f as File & { webkitRelativePath: string }).webkitRelativePath || f.name,
    );
    await Promise.all(
      shp.map(async (file, i) => {
        const buffer = new Uint8Array(await file.arrayBuffer());
        await db.registerFileBuffer(relPaths[i], buffer);
      }),
    );
    return {
      filePath: relPaths.find((p) => p.toLowerCase().endsWith(".shp")) ?? relPaths[0],
      isParquet: false,
      registeredByLoader: relPaths,
    };
  }

  const parquet = filtered.find((f) => ext(f.name) === ".parquet");
  if (parquet) {
    const buffer = removeGeoMetaKey(new Uint8Array(await parquet.arrayBuffer()));
    await db.registerFileBuffer(parquet.name, buffer);
    return { filePath: parquet.name, isParquet: true, registeredByLoader: [parquet.name] };
  }

  const spatial = filtered.find((f) => SINGLE_EXTS.includes(ext(f.name)));
  if (spatial) {
    const buffer = new Uint8Array(await spatial.arrayBuffer());
    await db.registerFileBuffer(spatial.name, buffer);
    return { filePath: spatial.name, isParquet: false, registeredByLoader: [spatial.name] };
  }

  throw new Error(
    "No supported file found. Use a GeoJSON, GeoParquet, GeoPackage, FlatGeobuf, KML, GML, or Shapefile.",
  );
}

async function prepareFromOpfs(
  db: AsyncDuckDB,
  registered: OpfsRegistered[],
): Promise<PreparedInput> {
  const filtered = registered.filter((r) => isSupported(r.name));
  if (filtered.length === 0) {
    throw new Error("No supported file in OPFS download.");
  }

  for (const r of filtered) {
    await db.registerFileHandle(r.name, r.handle, DuckDBDataProtocol.BROWSER_FSACCESS, true);
  }

  const shp = filtered.filter((r) => SHP_EXTS.includes(ext(r.name)));
  if (shp.length > 0) {
    const main = shp.find((r) => ext(r.name) === ".shp") ?? shp[0];
    return { filePath: main.name, isParquet: false, registeredByLoader: filtered.map((r) => r.name) };
  }
  const parquet = filtered.find((r) => ext(r.name) === ".parquet");
  if (parquet) {
    return { filePath: parquet.name, isParquet: true, registeredByLoader: filtered.map((r) => r.name) };
  }
  const spatial = filtered.find((r) => SINGLE_EXTS.includes(ext(r.name)));
  if (!spatial) throw new Error("No supported file in OPFS download.");
  return { filePath: spatial.name, isParquet: false, registeredByLoader: filtered.map((r) => r.name) };
}

async function buildLayer(
  db: AsyncDuckDB,
  conn: AsyncDuckDBConnection,
  prep: PreparedInput,
): Promise<void> {
  await conn.query("DROP TABLE IF EXISTS raw_layer");
  await conn.query("DROP TABLE IF EXISTS layer_01");
  await conn.query("DROP TABLE IF EXISTS layer_attr");

  const sqlPath = "'" + prep.filePath.replace(/'/g, "''") + "'";
  const readFn = prep.isParquet ? `read_parquet(${sqlPath})` : `ST_Read(${sqlPath})`;

  await conn.query(`
    CREATE OR REPLACE TABLE raw_layer AS
    SELECT *, row_number() OVER () AS fid FROM ${readFn}
  `);

  const desc = await conn.query("DESCRIBE raw_layer");
  const schema = desc.toArray() as Array<{ column_name: string; column_type: string }>;

  const WKB_NAMES = ["geometry", "geom", "wkb_geometry", "the_geom"];
  const geomRow =
    schema.find((r) => r.column_type.startsWith("GEOMETRY")) ??
    (prep.isParquet
      ? schema.find(
          (r) => r.column_type === "BLOB" && WKB_NAMES.includes(r.column_name.toLowerCase()),
        )
      : undefined);
  if (!geomRow) throw new Error("No geometry column found in the loaded file.");

  const { column_name: geomCol, column_type: geomType } = geomRow;
  const excludeCols = schema
    .filter(
      (r) =>
        r.column_type.startsWith("GEOMETRY") ||
        (r.column_type === "BLOB" && r.column_name === geomCol) ||
        (r.column_name.endsWith("_bbox") && r.column_type.startsWith("STRUCT")),
    )
    .map((r) => JSON.stringify(r.column_name));
  const excludeSQL = excludeCols.length > 0 ? `EXCLUDE (${excludeCols.join(", ")})` : "";

  await conn.query(`
    CREATE OR REPLACE TABLE layer_attr AS
    SELECT * ${excludeSQL}
    FROM raw_layer
  `);

  const quotedGeomCol = JSON.stringify(geomCol);
  await conn.query(`
    CREATE OR REPLACE TABLE layer_01 AS
    SELECT fid, ${loadGeomExpr(geomType, quotedGeomCol)} AS geom
    FROM raw_layer
  `);

  await conn.query("DROP TABLE raw_layer");

  for (const name of prep.registeredByLoader) {
    try {
      await db.dropFile(name);
    } catch {
      // best-effort
    }
  }
}

/** Load from drag-dropped File[]. Used for ad-hoc local files. */
export async function loadFromFiles(
  db: AsyncDuckDB,
  conn: AsyncDuckDBConnection,
  files: File[],
): Promise<void> {
  const prep = await prepareFromFiles(db, files);
  await buildLayer(db, conn, prep);
}

/**
 * Load from OPFS file handles. Used after streaming an HDX resource into OPFS.
 * For zipped shapefiles, pass one OpfsRegistered per companion file.
 */
export async function loadFromOpfsHandles(
  db: AsyncDuckDB,
  conn: AsyncDuckDBConnection,
  registered: OpfsRegistered[],
): Promise<void> {
  const prep = await prepareFromOpfs(db, registered);
  await buildLayer(db, conn, prep);
}
