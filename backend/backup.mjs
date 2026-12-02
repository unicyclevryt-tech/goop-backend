// Copies every table of the Goop Chat database (Turso) into one JSON file.
// Used by .github/workflows/backup.yml, which encrypts the file before storing it.
//   TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... node backend/backup.mjs out.json
import { createClient } from '@libsql/client';
import { writeFileSync } from 'node:fs';

const url = process.env.TURSO_DATABASE_URL, authToken = process.env.TURSO_AUTH_TOKEN;
if (!url) { console.error('TURSO_DATABASE_URL is not set.'); process.exit(1); }
const db = createClient({ url, authToken });
const tables = (await db.execute("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).rows;
const out = { made: new Date().toISOString(), tables: {} };
for (const t of tables) {
  const rows = (await db.execute(`SELECT * FROM "${String(t.name).replace(/"/g, '""')}"`)).rows;
  out.tables[t.name] = { sql: t.sql, rows: rows.map(r => ({ ...r })) };
  console.log(t.name + ': ' + rows.length + ' rows');
}
writeFileSync(process.argv[2] || 'backup.json', JSON.stringify(out, (k, v) => typeof v === 'bigint' ? Number(v) : v));
