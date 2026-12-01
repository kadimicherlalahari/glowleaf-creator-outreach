// Local testing only: an in-process Postgres (PGlite) on 127.0.0.1:54329, so no Postgres install is needed.
// Usage: npm run db:local   then DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const db = await PGlite.create(process.argv[2] ?? "memory://");
const server = new PGLiteSocketServer({ db, port: 54329, host: "127.0.0.1", maxConnections: 20 });
await server.start();
console.log("Local Postgres (PGlite) listening on 127.0.0.1:54329");
process.on("SIGINT", async () => { await server.stop(); await db.close(); process.exit(0); });
