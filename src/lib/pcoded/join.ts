import type { AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { PCODED_TABLE } from "./load";

export interface PaintDomain {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
}

export interface JoinResult {
  values: Map<string, number>;
  domain: PaintDomain | null;
}

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

/**
 * Aggregate `valueColumn` by `pcodeColumn` (LAST non-null wins on duplicates),
 * normalize pcode to uppercase, and compute paint quantiles.
 */
export async function buildJoinValues(
  conn: AsyncDuckDBConnection,
  pcodeColumn: string,
  valueColumn: string | null,
): Promise<JoinResult> {
  const pcodeSql = quoteIdent(pcodeColumn);

  if (!valueColumn) {
    // No value column: just return the pcode set with 1s and no domain.
    const sql = `
      SELECT UPPER(TRIM(CAST(${pcodeSql} AS VARCHAR))) AS pcode
      FROM ${PCODED_TABLE}
      WHERE ${pcodeSql} IS NOT NULL
        AND TRIM(CAST(${pcodeSql} AS VARCHAR)) <> ''
      GROUP BY 1
    `;
    const rows = await conn.query(sql);
    const values = new Map<string, number>();
    for (const r of rows.toArray() as Array<{ pcode: string }>) {
      values.set(r.pcode, 1);
    }
    return { values, domain: null };
  }

  const valSql = quoteIdent(valueColumn);

  const sql = `
    WITH typed AS (
      SELECT
        UPPER(TRIM(CAST(${pcodeSql} AS VARCHAR))) AS pcode,
        TRY_CAST(${valSql} AS DOUBLE) AS v
      FROM ${PCODED_TABLE}
      WHERE ${pcodeSql} IS NOT NULL
        AND TRIM(CAST(${pcodeSql} AS VARCHAR)) <> ''
    ),
    agg AS (
      SELECT pcode, AVG(v) AS value
      FROM typed
      WHERE v IS NOT NULL
      GROUP BY pcode
    )
    SELECT pcode, value FROM agg
  `;
  const rows = await conn.query(sql);
  const values = new Map<string, number>();
  for (const r of rows.toArray() as Array<{ pcode: string; value: number | null }>) {
    if (r.value == null || !Number.isFinite(Number(r.value))) continue;
    values.set(r.pcode, Number(r.value));
  }

  let domain: PaintDomain | null = null;
  if (values.size > 0) {
    const qSql = `
      SELECT
        MIN(value) AS min,
        approx_quantile(value, 0.25) AS q1,
        approx_quantile(value, 0.5) AS median,
        approx_quantile(value, 0.75) AS q3,
        MAX(value) AS max
      FROM (
        SELECT TRY_CAST(${valSql} AS DOUBLE) AS value
        FROM ${PCODED_TABLE}
        WHERE ${pcodeSql} IS NOT NULL
          AND TRIM(CAST(${pcodeSql} AS VARCHAR)) <> ''
      ) t
      WHERE value IS NOT NULL
    `;
    const qrows = await conn.query(qSql);
    const a = qrows.toArray() as Array<{
      min: number | null;
      q1: number | null;
      median: number | null;
      q3: number | null;
      max: number | null;
    }>;
    if (a.length > 0 && a[0].min != null && a[0].max != null) {
      const r = a[0];
      const min = Number(r.min);
      const max = Number(r.max);
      const q1 = r.q1 != null ? Number(r.q1) : min;
      const median = r.median != null ? Number(r.median) : (min + max) / 2;
      const q3 = r.q3 != null ? Number(r.q3) : max;
      const stops = ensureMonotonic([min, q1, median, q3, max]);
      domain = {
        min: stops[0],
        q1: stops[1],
        median: stops[2],
        q3: stops[3],
        max: stops[4],
      };
    }
  }

  return { values, domain };
}

function ensureMonotonic(stops: number[]): number[] {
  const out = [...stops];
  for (let i = 1; i < out.length; i++) {
    if (out[i] <= out[i - 1]) {
      // Bump by enough to clear double-precision rounding.
      const base = Math.abs(out[i - 1]);
      const eps = Math.max(1e-6, base * 1e-6);
      out[i] = out[i - 1] + eps;
    }
  }
  return out;
}
