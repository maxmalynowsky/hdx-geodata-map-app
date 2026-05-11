import type { AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";

export interface JoinedGeoJSON {
  geojson: string;
  bounds: [number, number, number, number] | null;
}

/**
 * Materialize layer_01 + layer_attr as a single GeoJSON FeatureCollection
 * string, plus the layer's bounding box. Adapted from edge-matcher's pipeline.
 */
export async function buildJoinedGeoJSON(conn: AsyncDuckDBConnection): Promise<JoinedGeoJSON> {
  const attrDesc = await conn.query("DESCRIBE layer_attr");
  const attrSchema = attrDesc.toArray() as Array<{ column_name: string; column_type: string }>;
  const isIncompatible = (t: string) =>
    t === "BLOB" ||
    t === "HUGEINT" ||
    t === "UHUGEINT" ||
    t.startsWith("STRUCT") ||
    t.startsWith("MAP") ||
    t.includes("[]");
  const cols = attrSchema
    .filter((r) => r.column_name !== "fid")
    .map((r) => {
      const col = JSON.stringify(r.column_name);
      return isIncompatible(r.column_type)
        ? `CAST(b.${col} AS VARCHAR) AS ${col}`
        : `b.${col}`;
    });
  const selectCols = cols.length ? ", " + cols.join(", ") : "";

  const rows = await conn.query(`
    SELECT ST_AsGeoJSON(a.geom) AS _geom${selectCols}
    FROM layer_01 AS a
    LEFT JOIN layer_attr AS b ON a.fid = b.fid
    WHERE a.geom IS NOT NULL
  `);

  const features: Array<{ type: "Feature"; geometry: unknown; properties: Record<string, unknown> }> = [];
  for (const r of rows.toArray() as Array<Record<string, unknown>>) {
    const geomStr = r._geom as string | null;
    if (!geomStr) continue;
    const props: Record<string, unknown> = {};
    for (const k of Object.keys(r)) {
      if (k === "_geom") continue;
      props[k] = r[k];
    }
    features.push({
      type: "Feature",
      geometry: JSON.parse(geomStr),
      properties: props,
    });
  }

  const geojson = JSON.stringify(
    { type: "FeatureCollection", features },
    (_, v) => (typeof v === "bigint" ? Number(v) : v),
  );

  let bounds: [number, number, number, number] | null = null;
  try {
    const bbox = await conn.query(`
      SELECT MIN(ST_XMin(geom)) AS xmin, MIN(ST_YMin(geom)) AS ymin,
             MAX(ST_XMax(geom)) AS xmax, MAX(ST_YMax(geom)) AS ymax
      FROM layer_01 WHERE geom IS NOT NULL
    `);
    const row = bbox.toArray()[0] as
      | { xmin: number | null; ymin: number | null; xmax: number | null; ymax: number | null }
      | undefined;
    if (
      row &&
      Number.isFinite(row.xmin) &&
      Number.isFinite(row.ymin) &&
      Number.isFinite(row.xmax) &&
      Number.isFinite(row.ymax)
    ) {
      bounds = [row.xmin as number, row.ymin as number, row.xmax as number, row.ymax as number];
    }
  } catch {
    // bbox failure isn't fatal — map just won't fit-bounds.
  }

  return { geojson, bounds };
}
