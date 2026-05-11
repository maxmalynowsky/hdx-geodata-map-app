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

// Formats where ST_Read_Meta is worth probing for multiple sub-layers.
const MULTILAYER_PROBE_EXTS = new Set([".gpkg", ".gml", ".kml", ".gpx"]);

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

function quoteSql(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}

function shortHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

function makeLayerId(file: string, gdalLayer?: string): string {
  return shortHash(`${file}${gdalLayer ?? ""}`);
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
  /** Virtual name used for ST_Read / read_parquet (and for db.dropFile cleanup). */
  name: string;
  /** OPFS handle. */
  handle: FileSystemFileHandle;
  /** Original zip-relative path or other human-friendly label for UI. */
  displayName?: string;
}

export type LayerKind = "shapefile" | "parquet" | "gdal-single" | "gdal-sublayer";

export interface LayerSource {
  /** Stable, opaque, URL-safe id (hash of file + gdalLayer). */
  id: string;
  /** Human-friendly label for the picker. */
  displayName: string;
  /** OPFS-registered virtual filename passed to ST_Read / read_parquet. */
  file: string;
  /** GDAL sub-layer name; undefined for shapefile / parquet / single-layer formats. */
  gdalLayer?: string;
  kind: LayerKind;
  /** Approximate feature count from ST_Read_Meta when available. */
  featureCount?: number;
}

export async function registerOpfsHandles(
  db: AsyncDuckDB,
  registered: OpfsRegistered[],
): Promise<void> {
  for (const r of registered) {
    if (!isSupported(r.name)) continue;
    await db.registerFileHandle(r.name, r.handle, DuckDBDataProtocol.BROWSER_FSACCESS, true);
  }
}

export async function disposeRegisteredFiles(
  db: AsyncDuckDB,
  registered: OpfsRegistered[],
): Promise<void> {
  for (const r of registered) {
    try {
      await db.dropFile(r.name);
    } catch {
      // best-effort
    }
  }
}

interface ProbedLayer {
  name: string;
  feature_count: number | null;
}

async function probeGdalLayers(
  conn: AsyncDuckDBConnection,
  file: string,
): Promise<ProbedLayer[] | null> {
  // ST_Read_Meta(file) returns one row per file with a `layers` STRUCT array.
  // Wrapped in try/catch so a spatial-extension schema change degrades to a
  // single-layer fallback rather than blocking the whole load.
  try {
    const sql = `
      SELECT
        unnest(layers).name AS layer_name,
        TRY_CAST(unnest(layers).feature_count AS BIGINT) AS feature_count
      FROM ST_Read_Meta(${quoteSql(file)})
    `;
    const rows = await conn.query(sql);
    const out: ProbedLayer[] = [];
    for (const r of rows.toArray() as Array<{
      layer_name: string | null;
      feature_count: bigint | number | null;
    }>) {
      if (!r.layer_name) continue;
      const fc = r.feature_count;
      out.push({
        name: r.layer_name,
        feature_count: fc === null || fc === undefined ? null : Number(fc),
      });
    }
    return out;
  } catch {
    return null;
  }
}

function stemOf(name: string, exts: string[]): string {
  const lower = name.toLowerCase();
  for (const e of exts) {
    if (lower.endsWith(e)) return name.slice(0, -e.length);
  }
  return name;
}

export async function discoverLayers(
  conn: AsyncDuckDBConnection,
  registered: OpfsRegistered[],
): Promise<LayerSource[]> {
  const filtered = registered.filter((r) => isSupported(r.name));
  if (filtered.length === 0) {
    throw new Error("No supported file in registered handles.");
  }

  const sources: LayerSource[] = [];

  // 1. Shapefiles — each .shp is one source. Companions are registered alongside
  //    but never become sources themselves; ST_Read finds them by basename.
  const shps = filtered.filter((r) => ext(r.name) === ".shp");
  for (const r of shps) {
    const display = stemOf(r.displayName ?? r.name, [".shp"]);
    sources.push({
      id: makeLayerId(r.name),
      displayName: display,
      file: r.name,
      kind: "shapefile",
    });
  }

  // 2. Parquet — each is one source.
  const parquets = filtered.filter((r) => ext(r.name) === ".parquet");
  for (const r of parquets) {
    const display = stemOf(r.displayName ?? r.name, [".parquet"]);
    sources.push({
      id: makeLayerId(r.name),
      displayName: display,
      file: r.name,
      kind: "parquet",
    });
  }

  // 3. Other single-file spatial — probe for sub-layers when the format supports it,
  //    otherwise treat as one source.
  const others = filtered.filter((r) => {
    const e = ext(r.name);
    return e !== ".shp" && e !== ".parquet" && SINGLE_EXTS.includes(e);
  });
  for (const r of others) {
    const e = ext(r.name);
    const baseDisplay = stemOf(r.displayName ?? r.name, [e]);
    if (MULTILAYER_PROBE_EXTS.has(e)) {
      const layers = await probeGdalLayers(conn, r.name);
      if (layers && layers.length > 0) {
        const nonEmpty = layers.filter((l) => l.feature_count === null || l.feature_count > 0);
        const use = nonEmpty.length > 0 ? nonEmpty : layers;
        if (use.length === 1) {
          sources.push({
            id: makeLayerId(r.name, use[0].name),
            displayName: baseDisplay,
            file: r.name,
            gdalLayer: use[0].name,
            kind: "gdal-sublayer",
            featureCount: use[0].feature_count ?? undefined,
          });
        } else {
          for (const l of use) {
            sources.push({
              id: makeLayerId(r.name, l.name),
              displayName: l.name,
              file: r.name,
              gdalLayer: l.name,
              kind: "gdal-sublayer",
              featureCount: l.feature_count ?? undefined,
            });
          }
        }
        continue;
      }
      // probe failed — fall through to single-layer treatment
    }
    sources.push({
      id: makeLayerId(r.name),
      displayName: baseDisplay,
      file: r.name,
      kind: "gdal-single",
    });
  }

  if (sources.length === 0) {
    throw new Error("No layers discovered.");
  }
  return sources;
}

export async function loadLayer(
  _db: AsyncDuckDB,
  conn: AsyncDuckDBConnection,
  source: LayerSource,
): Promise<void> {
  await conn.query("DROP TABLE IF EXISTS raw_layer");
  await conn.query("DROP TABLE IF EXISTS layer_01");
  await conn.query("DROP TABLE IF EXISTS layer_attr");

  const sqlPath = quoteSql(source.file);
  let readFn: string;
  if (source.kind === "parquet") {
    readFn = `read_parquet(${sqlPath})`;
  } else if (source.gdalLayer) {
    readFn = `ST_Read(${sqlPath}, layer=${quoteSql(source.gdalLayer)})`;
  } else {
    readFn = `ST_Read(${sqlPath})`;
  }

  await conn.query(`
    CREATE OR REPLACE TABLE raw_layer AS
    SELECT *, row_number() OVER () AS fid FROM ${readFn}
  `);

  const desc = await conn.query("DESCRIBE raw_layer");
  const schema = desc.toArray() as Array<{ column_name: string; column_type: string }>;

  const WKB_NAMES = ["geometry", "geom", "wkb_geometry", "the_geom"];
  const geomRow =
    schema.find((r) => r.column_type.startsWith("GEOMETRY")) ??
    (source.kind === "parquet"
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
}

/**
 * Load from drag-dropped File[]. Convenience for ad-hoc local files; uses the
 * first discovered layer (drag-drop has no UI for picking among sub-layers).
 */
export async function loadFromFiles(
  db: AsyncDuckDB,
  conn: AsyncDuckDBConnection,
  files: File[],
): Promise<void> {
  const expanded = await expandZips(files);
  const filtered = expanded.filter((f) => isSupported(f.name));
  if (filtered.length === 0) {
    throw new Error(
      "No supported file found. Use a GeoJSON, GeoParquet, GeoPackage, FlatGeobuf, KML, GML, or Shapefile.",
    );
  }

  const registeredNames: string[] = [];
  const shp = filtered.filter((f) => SHP_EXTS.includes(ext(f.name)));
  if (shp.length > 0) {
    const relPaths = shp.map(
      (f) => (f as File & { webkitRelativePath: string }).webkitRelativePath || f.name,
    );
    await Promise.all(
      shp.map(async (file, i) => {
        const buffer = new Uint8Array(await file.arrayBuffer());
        await db.registerFileBuffer(relPaths[i], buffer);
        registeredNames.push(relPaths[i]);
      }),
    );
    const mainPath = relPaths.find((p) => p.toLowerCase().endsWith(".shp")) ?? relPaths[0];
    const source: LayerSource = {
      id: makeLayerId(mainPath),
      displayName: stemOf(mainPath, [".shp"]),
      file: mainPath,
      kind: "shapefile",
    };
    try {
      await loadLayer(db, conn, source);
    } finally {
      for (const n of registeredNames) {
        try {
          await db.dropFile(n);
        } catch {
          // best-effort
        }
      }
    }
    return;
  }

  const parquet = filtered.find((f) => ext(f.name) === ".parquet");
  if (parquet) {
    const buffer = removeGeoMetaKey(new Uint8Array(await parquet.arrayBuffer()));
    await db.registerFileBuffer(parquet.name, buffer);
    const source: LayerSource = {
      id: makeLayerId(parquet.name),
      displayName: stemOf(parquet.name, [".parquet"]),
      file: parquet.name,
      kind: "parquet",
    };
    try {
      await loadLayer(db, conn, source);
    } finally {
      try {
        await db.dropFile(parquet.name);
      } catch {
        // best-effort
      }
    }
    return;
  }

  const spatial = filtered.find((f) => SINGLE_EXTS.includes(ext(f.name)));
  if (!spatial) throw new Error("No supported file found.");
  const buffer = new Uint8Array(await spatial.arrayBuffer());
  await db.registerFileBuffer(spatial.name, buffer);
  const source: LayerSource = {
    id: makeLayerId(spatial.name),
    displayName: stemOf(spatial.name, [ext(spatial.name)]),
    file: spatial.name,
    kind: "gdal-single",
  };
  try {
    await loadLayer(db, conn, source);
  } finally {
    try {
      await db.dropFile(spatial.name);
    } catch {
      // best-effort
    }
  }
}
