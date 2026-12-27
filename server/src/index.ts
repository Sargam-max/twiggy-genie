import { config } from './config.ts';
import { createDb } from './db.ts';
import { startSimulator } from './commerce/orders.ts';
import { createApp } from './http/app.ts';
import { migrateAndSeed } from './seed.ts';

const db = await createDb(config.databaseUrl, config.pgliteDir);
await migrateAndSeed(db);
startSimulator(db);
createApp(db).listen(config.port, () => {
  console.log(`Twiggy Genie on http://localhost:${config.port}  (MCP at /mcp, db: ${config.databaseUrl ? 'postgres' : 'embedded'})`);
});
