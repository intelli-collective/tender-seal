import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDatabase, database } from "../server/db";
import { initializeBucket } from "../server/storage";

async function setup() {
  await migrate(database(), {
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
  });
  await initializeBucket();
}

setup()
  .then(() =>
    console.log("TenderSeal database and private document bucket are ready."),
  )
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(closeDatabase);
