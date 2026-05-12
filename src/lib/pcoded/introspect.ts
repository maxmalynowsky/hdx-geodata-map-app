import type { AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import type { CkanDataset } from "../hdx/types";
import { PCODED_TABLE } from "./load";

export interface PcodeColumn {
  name: string;
  level: number;
}

export interface PcodedSchema {
  /** P-code columns with their inferred admin level, deepest level first. */
  pcodeColumns: PcodeColumn[];
  /** Levels with at least one non-empty row. */
  availableLevels: number[];
  /** P-code column to use for a given level. */
  pcodeForLevel: Record<number, string>;
  /** Numeric column names (suitable as choropleth values). */
  numericColumns: string[];
  /** All column names. */
  allColumns: string[];
}

const PCODE_PATTERNS: Array<{ re: RegExp; levelGroup: number }> = [
  { re: /^adm(\d+)_?pcode$/i, levelGroup: 1 },
  { re: /^admin(\d+)_?pcode$/i, levelGroup: 1 },
  { re: /^admin(\d+)_?code$/i, levelGroup: 1 },
  { re: /^pcode[_-]?adm(\d+)$/i, levelGroup: 1 },
  { re: /^adm(\d+)cd$/i, levelGroup: 1 },
  { re: /^adm(\d+)code$/i, levelGroup: 1 },
];

const BARE_PCODE = /^pcode$/i;

/**
 * Parse a HXL tag string like "#adm1 +code +en" and return the admin level
 * if this tag identifies a P-code column. Returns null otherwise.
 */
export function levelFromHxl(tag: string): number | null {
  if (!tag) return null;
  const t = tag.toLowerCase();
  // Must include +code (HXL attribute) and a #admN or #country hashtag.
  const hasCode = /\+\s*code\b/.test(t);
  if (!hasCode) return null;
  const m = t.match(/#\s*adm(\d+)\b/);
  if (m) {
    const lvl = Number(m[1]);
    if (Number.isFinite(lvl) && lvl >= 0 && lvl <= 4) return lvl;
  }
  // #country+code → adm0
  if (/#\s*country\b/.test(t)) return 0;
  return null;
}

const NUMERIC_TYPE = /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL)/i;

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

function detectPcodeColumns(
  columns: Array<{ name: string; type: string }>,
  hxlTags: Record<string, string> = {},
): PcodeColumn[] {
  const matches: PcodeColumn[] = [];
  const seen = new Set<string>();
  let bareLevel: number | null = null;

  // 1) HXL tags (most reliable when present).
  for (const col of columns) {
    const tag = hxlTags[col.name];
    if (!tag) continue;
    const lvl = levelFromHxl(tag);
    if (lvl != null && lvl > 0 && !seen.has(col.name)) {
      matches.push({ name: col.name, level: lvl });
      seen.add(col.name);
    }
  }

  // 2) Column-name regex.
  for (const col of columns) {
    if (seen.has(col.name)) continue;
    let matched = false;
    for (const { re, levelGroup } of PCODE_PATTERNS) {
      const m = col.name.match(re);
      if (m) {
        const level = Number(m[levelGroup]);
        if (Number.isFinite(level) && level > 0 && level <= 4) {
          matches.push({ name: col.name, level });
          seen.add(col.name);
          matched = true;
          break;
        }
      }
    }
    if (!matched && BARE_PCODE.test(col.name)) {
      bareLevel = bareLevel ?? 1;
    }
  }

  if (!matches.some((m) => m.level === 1) && bareLevel != null) {
    const bareCol = columns.find((c) => BARE_PCODE.test(c.name) && !seen.has(c.name));
    if (bareCol) matches.push({ name: bareCol.name, level: bareLevel });
  }

  // Deepest first.
  matches.sort((a, b) => b.level - a.level);
  return matches;
}

export async function introspectPcodedData(
  conn: AsyncDuckDBConnection,
  hxlTags: Record<string, string> = {},
): Promise<PcodedSchema> {
  const desc = await conn.query(`DESCRIBE ${PCODED_TABLE}`);
  const columns = (desc.toArray() as Array<{ column_name: string; column_type: string }>).map(
    (r) => ({ name: r.column_name, type: r.column_type }),
  );

  const pcodeColumns = detectPcodeColumns(columns, hxlTags);

  // Per pcode column, count non-empty rows.
  const availableLevels: number[] = [];
  const pcodeForLevel: Record<number, string> = {};
  for (const pc of pcodeColumns) {
    const sql = `
      SELECT COUNT(*)::BIGINT AS n
      FROM ${PCODED_TABLE}
      WHERE ${quoteIdent(pc.name)} IS NOT NULL
        AND TRIM(CAST(${quoteIdent(pc.name)} AS VARCHAR)) <> ''
    `;
    const rows = await conn.query(sql);
    const n = Number((rows.toArray()[0] as { n: bigint }).n);
    if (n > 0 && !(pc.level in pcodeForLevel)) {
      pcodeForLevel[pc.level] = pc.name;
      availableLevels.push(pc.level);
    }
  }
  availableLevels.sort((a, b) => a - b);

  const numericColumns = columns
    .filter((c) => NUMERIC_TYPE.test(c.type))
    .map((c) => c.name)
    // Don't offer pcode columns as choropleth values even if numeric.
    .filter((n) => !pcodeColumns.some((p) => p.name === n));

  return {
    pcodeColumns,
    availableLevels,
    pcodeForLevel,
    numericColumns,
    allColumns: columns.map((c) => c.name),
  };
}

/** Extract ISO3 from the dataset's groups (HDX groups use lowercase ISO3 names). */
export function detectIso3(dataset: CkanDataset | null): string | null {
  if (!dataset?.groups) return null;
  for (const g of dataset.groups) {
    if (g?.name && /^[a-z]{3}$/.test(g.name)) return g.name.toUpperCase();
  }
  return null;
}
