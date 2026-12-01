// Applies db/schema.sql to DATABASE_URL. Usage: npm run db:migrate
import { readFileSync } from "node:fs";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set (add it to .env.local)"); process.exit(1); }
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
await sql.unsafe(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
console.log("Schema applied.");
await sql.end();
