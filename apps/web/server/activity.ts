import { and, desc, eq } from "drizzle-orm";
import type { Address } from "viem";
import { chainId } from "./chain";
import { database } from "./db";
import { respond } from "./http";
import { checkpoints, events } from "./schema";
import { findTender } from "./tenders";

export async function listActivity(address: Address) {
  const { tender } = await findTender(address);
  const db = database();
  const [rows, [cursor]] = await Promise.all([
    db
      .select()
      .from(events)
      .where(and(eq(events.chainId, chainId), eq(events.address, address)))
      .orderBy(desc(events.blockNumber), desc(events.logIndex))
      .limit(100),
    db
      .select()
      .from(checkpoints)
      .where(
        and(eq(checkpoints.chainId, chainId), eq(checkpoints.address, address)),
      )
      .orderBy(desc(checkpoints.blockNumber))
      .limit(1),
  ]);
  return respond({
    deploymentBlock: tender.deploymentBlock,
    indexedThrough: cursor?.blockNumber ?? null,
    events: rows,
  });
}
