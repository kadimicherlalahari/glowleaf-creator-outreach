// Starts a throwaway in-memory Postgres (PGlite) for tests and applies db/schema.sql.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import postgres from "postgres";

export async function startDb(port = 54400 + Math.floor(Math.random() * 500)) {
  const db = await PGlite.create("memory://");
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 20 });
  await server.start();
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const admin = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  await admin.unsafe(readFileSync(new URL("../../db/schema.sql", import.meta.url), "utf8"));
  await admin.end();
  return {
    url,
    async stop() { await server.stop(); await db.close(); },
  };
}
