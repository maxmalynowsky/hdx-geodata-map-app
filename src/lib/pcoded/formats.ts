import type { CkanResource } from "../hdx/types";

export type TabularFormat = "csv" | "xlsx" | "xls" | "json" | "unknown";

export interface TabularFormatInfo {
  format: TabularFormat;
  ext: string;
  likelyZipped: boolean;
  loadable: boolean;
}

const TABLE: Record<string, TabularFormatInfo> = {
  csv: { format: "csv", ext: ".csv", likelyZipped: false, loadable: true },
  "csv ": { format: "csv", ext: ".csv", likelyZipped: false, loadable: true },
  tsv: { format: "csv", ext: ".tsv", likelyZipped: false, loadable: true },
  xlsx: { format: "xlsx", ext: ".xlsx", likelyZipped: false, loadable: true },
  xls: { format: "xls", ext: ".xls", likelyZipped: false, loadable: true },
  "excel": { format: "xlsx", ext: ".xlsx", likelyZipped: false, loadable: true },
  json: { format: "json", ext: ".json", likelyZipped: false, loadable: true },
};

const URL_EXT_TABLE: Record<string, TabularFormatInfo> = {
  ".csv": { format: "csv", ext: ".csv", likelyZipped: false, loadable: true },
  ".tsv": { format: "csv", ext: ".tsv", likelyZipped: false, loadable: true },
  ".xlsx": { format: "xlsx", ext: ".xlsx", likelyZipped: false, loadable: true },
  ".xls": { format: "xls", ext: ".xls", likelyZipped: false, loadable: true },
  ".json": { format: "json", ext: ".json", likelyZipped: false, loadable: true },
};

/** Tabular format detector for P-coded resources (CSV/XLSX/JSON). */
export function detectTabularFormat(
  resource: Pick<CkanResource, "format" | "url" | "name">,
): TabularFormatInfo {
  const fmtKey = (resource.format ?? "").trim().toLowerCase();
  const fromTable = TABLE[fmtKey];
  const url = (resource.url ?? "").toLowerCase();
  const looksZip = url.endsWith(".zip");

  if (fromTable) {
    return { ...fromTable, likelyZipped: fromTable.likelyZipped || looksZip };
  }

  for (const [ext, info] of Object.entries(URL_EXT_TABLE)) {
    if (url.endsWith(ext)) return { ...info, likelyZipped: looksZip };
  }

  if (looksZip) {
    return { format: "unknown", ext: ".zip", likelyZipped: true, loadable: false };
  }
  return { format: "unknown", ext: ".bin", likelyZipped: false, loadable: false };
}

export function safeFilename(name: string, fallback: string): string {
  const cleaned = (name ?? "").replace(/[/\\?%*:|"<>]+/g, "_").trim();
  return cleaned.length > 0 ? cleaned : fallback;
}
