import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "./migrate.js";
import { sqliteSchema } from "./schema.js";

export function openDatabase(filename: string): {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof sqliteSchema>;
} {
  const sqlite = new Database(filename);
  sqlite.pragma("foreign_keys = ON");
  if (filename !== ":memory:") sqlite.pragma("journal_mode = WAL");
  migrate(sqlite);
  const db = drizzle(sqlite, { schema: sqliteSchema });
  return { sqlite, db };
}

export type ViocodeDatabase = BetterSQLite3Database<typeof sqliteSchema>;
