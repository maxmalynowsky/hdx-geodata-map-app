import type { CkanResource } from "./types";

export type GeoFormat =
  | "geojson"
  | "shapefile"
  | "gpkg"
  | "fgb"
  | "kml"
  | "gml"
  | "gpx"
  | "geoparquet"
  | "csv"
  | "geotiff"
  | "unknown";

interface FormatInfo {
  format: GeoFormat;
  /** File extension to use for the OPFS-side filename (incl. leading dot). */
  ext: string;
  /** Whether the resource is most likely zipped (regardless of `format` label). */
  likelyZipped: boolean;
  /** Whether the format is something this app can preview/convert via DuckDB. */
  loadable: boolean;
}

const TABLE: Record<string, FormatInfo> = {
  geojson: { format: "geojson", ext: ".geojson", likelyZipped: false, loadable: true },
  "geojson seq": { format: "geojson", ext: ".geojsonl", likelyZipped: false, loadable: true },
  topojson: { format: "geojson", ext: ".geojson", likelyZipped: false, loadable: false },
  shapefile: { format: "shapefile", ext: ".zip", likelyZipped: true, loadable: true },
  shp: { format: "shapefile", ext: ".zip", likelyZipped: true, loadable: true },
  geopackage: { format: "gpkg", ext: ".gpkg", likelyZipped: false, loadable: true },
  gpkg: { format: "gpkg", ext: ".gpkg", likelyZipped: false, loadable: true },
  flatgeobuf: { format: "fgb", ext: ".fgb", likelyZipped: false, loadable: true },
  fgb: { format: "fgb", ext: ".fgb", likelyZipped: false, loadable: true },
  kml: { format: "kml", ext: ".kml", likelyZipped: false, loadable: true },
  kmz: { format: "kml", ext: ".kmz", likelyZipped: true, loadable: true },
  gml: { format: "gml", ext: ".gml", likelyZipped: false, loadable: true },
  gpx: { format: "gpx", ext: ".gpx", likelyZipped: false, loadable: true },
  geoparquet: { format: "geoparquet", ext: ".parquet", likelyZipped: false, loadable: true },
  parquet: { format: "geoparquet", ext: ".parquet", likelyZipped: false, loadable: true },
  csv: { format: "csv", ext: ".csv", likelyZipped: false, loadable: false },
  geotiff: { format: "geotiff", ext: ".tif", likelyZipped: false, loadable: false },
  tif: { format: "geotiff", ext: ".tif", likelyZipped: false, loadable: false },
  tiff: { format: "geotiff", ext: ".tif", likelyZipped: false, loadable: false },
};

export function detectFormat(resource: Pick<CkanResource, "format" | "url" | "name">): FormatInfo {
  const fmtKey = (resource.format ?? "").trim().toLowerCase();
  const fromTable = TABLE[fmtKey];

  // Override loadable=false when URL suggests a different format. Many resources
  // are mislabeled (e.g. "ZIP" with a .gpkg inside).
  const url = (resource.url ?? "").toLowerCase();
  const looksZip = url.endsWith(".zip");

  if (fromTable) {
    return { ...fromTable, likelyZipped: fromTable.likelyZipped || looksZip };
  }

  if (looksZip) {
    return { format: "unknown", ext: ".zip", likelyZipped: true, loadable: true };
  }
  return { format: "unknown", ext: ".bin", likelyZipped: false, loadable: false };
}

/** Sanitize a string for use as an OPFS filename. */
export function safeFilename(name: string, fallback: string): string {
  const cleaned = (name ?? "").replace(/[/\\?%*:|"<>]+/g, "_").trim();
  return cleaned.length > 0 ? cleaned : fallback;
}
