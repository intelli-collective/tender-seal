import { setTimeout as sleep } from "node:timers/promises";
import { closeDatabase } from "../server/db";
import { syncIndex } from "../server/indexer";

const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.on("SIGTERM", () => controller.abort());

async function run() {
  const confirmations = BigInt(process.env.INDEX_CONFIRMATIONS ?? "2");
  const interval = Number(process.env.INDEX_INTERVAL_MS ?? "3000");
  if (confirmations < 0n || !Number.isSafeInteger(interval) || interval < 250) {
    throw new Error(
      "Set nonnegative INDEX_CONFIRMATIONS and INDEX_INTERVAL_MS of at least 250.",
    );
  }
  do {
    try {
      await syncIndex(confirmations);
    } catch (error) {
      if (process.argv.includes("--once")) throw error;
      console.error(
        "Event index batch failed",
        error instanceof Error ? error.name : typeof error,
      );
    }
    if (process.argv.includes("--once")) break;
    await sleep(interval, undefined, { signal: controller.signal }).catch(
      (error) => {
        if (!controller.signal.aborted) throw error;
      },
    );
  } while (!controller.signal.aborted);
}

run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(closeDatabase);
