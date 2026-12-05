import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { Pool as PgPool } from "pg";
import { config } from "./config.js";

type Row = Record<string, unknown>;

type Embedded = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
  exec: (sql: string) => Promise<unknown>;
};

let pool: PgPool | null = null;
let embedded: Embedded | null = null;

const isEmbedded = (): boolean => config.databaseUrl.startsWith("pglite://");

export async function initDb(): Promise<void> {
  if (isEmbedded()) {
    const { PGlite } = await import("@electric-sql/pglite");
    const target = config.databaseUrl.replace("pglite://", "");
    embedded = new PGlite(target === "" || target === "memory://" ? undefined : target) as unknown as Embedded;
  } else {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
  }
  await applySchema();
}

async function schemaSql(): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(process.cwd(), "db", "schema.sql"),
    join(here, "..", "db", "schema.sql"),
    join(here, "..", "..", "db", "schema.sql"),
  ];
  for (const path of candidates) {
    try {
      return await readFile(path, "utf8");
    } catch {
      /* siguiente candidato */
    }
  }
  throw new Error("No se encontró db/schema.sql");
}

async function applySchema(): Promise<void> {
  const sql = await schemaSql();
  if (embedded) {
    await embedded.exec(sql);
    return;
  }
  if (!pool) throw new Error("Base de datos no inicializada");
  await pool.query(sql);
}

export async function query<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  if (embedded) {
    const result = await embedded.query(sql, params);
    return result.rows as T[];
  }
  if (!pool) throw new Error("Base de datos no inicializada");
  const result = await pool.query(sql, params);
  return result.rows as T[];
}

export async function one<T = Row>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows[0] ?? null;
}

export async function closeDb(): Promise<void> {
  if (pool) await pool.end();
  pool = null;
  embedded = null;
}

export function dbKind(): string {
  return isEmbedded() ? "pglite" : "postgres";
}
