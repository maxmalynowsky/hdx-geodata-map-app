import type { AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { PCODED_TABLE } from "./load";

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

const CACHE_SIZE = 200;

export class PcodeRowCache {
  private cache = new Map<string, Record<string, unknown> | null>();
  constructor(
    private conn: AsyncDuckDBConnection,
    private pcodeColumn: string,
  ) {}

  async lookup(pcode: string): Promise<Record<string, unknown> | null> {
    const key = pcode.toUpperCase();
    if (this.cache.has(key)) {
      const cached = this.cache.get(key) ?? null;
      // LRU touch
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const sql = `
      SELECT * FROM ${PCODED_TABLE}
      WHERE UPPER(TRIM(CAST(${quoteIdent(this.pcodeColumn)} AS VARCHAR))) = ?
      LIMIT 1
    `;
    const stmt = await this.conn.prepare(sql);
    const result = await stmt.query(key);
    await stmt.close();
    const rows = result.toArray() as Array<Record<string, unknown>>;
    const row = rows.length > 0 ? coerceRow(rows[0]) : null;
    this.cache.set(key, row);
    while (this.cache.size > CACHE_SIZE) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return row;
  }

  clear(): void {
    this.cache.clear();
  }
}

function coerceRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === "bigint") out[k] = Number(v);
    else out[k] = v;
  }
  return out;
}
