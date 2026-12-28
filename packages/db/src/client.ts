import Database from "better-sqlite3";
import { drizzle as drizzleSqlite, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { migrate } from "./migrate.js";
import { migratePostgres } from "./migrate.postgres.js";
import { postgresSchema } from "./schema.postgres.js";
import { sqliteSchema } from "./schema.js";

export type SqliteDatabase = BetterSQLite3Database<typeof sqliteSchema>;
export type PostgresDatabase = PostgresJsDatabase<typeof postgresSchema>;

export interface SqliteHandle {
  dialect: "sqlite";
  sqlite: Database.Database;
  db: SqliteDatabase;
  close: () => void;
}

export interface PostgresHandle {
  dialect: "postgres";
  sql: Sql;
  db: PostgresDatabase;
  close: () => Promise<void>;
}

export type DatabaseHandle = SqliteHandle | PostgresHandle;

export function openDatabase(filename: string): {
  sqlite: Database.Database;
  db: SqliteDatabase;
} {
  const sqlite = new Database(filename);
  sqlite.pragma("foreign_keys = ON");
  if (filename !== ":memory:") sqlite.pragma("journal_mode = WAL");
  migrate(sqlite);
  const db = drizzleSqlite(sqlite, { schema: sqliteSchema });
  return { sqlite, db };
}

export function openSqliteHandle(filename: string): SqliteHandle {
  const opened = openDatabase(filename);
  return {
    dialect: "sqlite",
    sqlite: opened.sqlite,
    db: opened.db,
    close: () => opened.sqlite.close(),
  };
}

export async function openPostgresHandle(databaseUrl: string): Promise<PostgresHandle> {
  const sql = postgres(databaseUrl, { max: 8, onnotice: () => undefined });
  await migratePostgres(sql);
  const db = drizzlePostgres(sql, { schema: postgresSchema });
  return {
    dialect: "postgres",
    sql,
    db,
    close: async () => {
      await sql.end({ timeout: 5 });
    },
  };
}

export async function openConfiguredDatabase(options: {
  databaseFile?: string;
  databaseUrl?: string | null;
}): Promise<DatabaseHandle> {
  const url = options.databaseUrl?.trim();
  if (url) return openPostgresHandle(url);
  return openSqliteHandle(options.databaseFile ?? ":memory:");
}

export type ViocodeDatabase = SqliteDatabase;
