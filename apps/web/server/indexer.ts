import { and, desc, eq, gt } from "drizzle-orm";
import {
  parseEventLogs,
  TransactionReceiptNotFoundError,
  type Address,
} from "viem";
import { tenderAbi } from "../generated/tender-escrow";
import { chain, chainId, checkChain } from "./chain";
import { database } from "./db";
import { checkpoints, events, tenders } from "./schema";

const batchSize = 500n;
export async function syncIndex(confirmationDepth: bigint) {
  if (confirmationDepth < 0n)
    throw new Error("Confirmation depth must be nonnegative.");
  await checkChain();
  const head = (await chain.getBlock()).number;
  const confirmed = head - confirmationDepth;
  const db = database();
  const rows = await db
    .select({ address: tenders.address })
    .from(tenders)
    .where(eq(tenders.chainId, chainId));
  for (const row of rows) {
    await syncTender(row.address, head, confirmed);
  }
}

async function syncTender(address: Address, head: bigint, confirmed: bigint) {
  const db = database();
  await db.transaction(async (tx) => {
    const [tender] = await tx
      .select()
      .from(tenders)
      .where(and(eq(tenders.chainId, chainId), eq(tenders.address, address)))
      .for("update");
    if (!tender) return;
    const cursorFilter = and(
      eq(checkpoints.chainId, chainId),
      eq(checkpoints.address, address),
    );
    const eventFilter = and(
      eq(events.chainId, chainId),
      eq(events.address, address),
    );
    const tenderFilter = and(
      eq(tenders.chainId, chainId),
      eq(tenders.address, address),
    );

    const deployment = await chain
      .getTransactionReceipt({ hash: tender.deploymentHash })
      .catch((error) => {
        if (error instanceof TransactionReceiptNotFoundError) return null;
        throw error;
      });
    if (
      !deployment ||
      deployment.contractAddress?.toLowerCase() !== address ||
      deployment.status !== "success"
    ) {
      if (tender.canonical) {
        await tx.delete(events).where(eventFilter);
        await tx.delete(checkpoints).where(cursorFilter);
        await tx.update(tenders).set({ canonical: false }).where(tenderFilter);
      }
      return;
    }
    if (deployment.blockNumber > head) return;
    const deploymentBlock = await chain.getBlock({
      blockNumber: deployment.blockNumber,
    });
    if (deploymentBlock.hash !== deployment.blockHash) return;
    if (
      !tender.canonical ||
      deployment.blockHash !== tender.deploymentBlockHash
    ) {
      await tx.delete(events).where(eventFilter);
      await tx.delete(checkpoints).where(cursorFilter);
      await tx
        .update(tenders)
        .set({
          canonical: true,
          deploymentBlock: deployment.blockNumber,
          deploymentBlockHash: deployment.blockHash,
        })
        .where(tenderFilter);
    }

    let from = deployment.blockNumber;
    const [latest] = await tx
      .select()
      .from(checkpoints)
      .where(cursorFilter)
      .orderBy(desc(checkpoints.blockNumber))
      .limit(1);
    if (latest) {
      const hashAt = async (number: bigint) =>
        number > confirmed
          ? null
          : (await chain.getBlock({ blockNumber: number })).hash;
      if ((await hashAt(latest.blockNumber)) === latest.blockHash) {
        from = latest.blockNumber + 1n;
      } else {
        const older = await tx
          .select()
          .from(checkpoints)
          .where(cursorFilter)
          .orderBy(desc(checkpoints.blockNumber));
        for (const cursor of older.slice(1)) {
          if ((await hashAt(cursor.blockNumber)) === cursor.blockHash) {
            from = cursor.blockNumber + 1n;
            break;
          }
        }
        await tx
          .delete(events)
          .where(and(eventFilter, gt(events.blockNumber, from - 1n)));
        await tx
          .delete(checkpoints)
          .where(and(cursorFilter, gt(checkpoints.blockNumber, from - 1n)));
      }
    }

    if (from > confirmed) return;
    const to =
      from + batchSize - 1n < confirmed ? from + batchSize - 1n : confirmed;
    const end = await chain.getBlock({ blockNumber: to });
    const rawLogs = await chain.getLogs({
      address,
      fromBlock: from,
      toBlock: to,
    });
    const logs = parseEventLogs({ abi: tenderAbi, logs: rawLogs });
    if ((await chain.getBlock({ blockNumber: to })).hash !== end.hash)
      throw new Error("Chain changed while reading event batch.");
    const blockHashes = new Map<bigint, string>([[to, end.hash]]);
    for (const log of logs) {
      if (!blockHashes.has(log.blockNumber)) {
        blockHashes.set(
          log.blockNumber,
          (await chain.getBlock({ blockNumber: log.blockNumber })).hash,
        );
      }
      if (blockHashes.get(log.blockNumber) !== log.blockHash)
        throw new Error("Chain changed while validating event block.");
    }
    if (logs.length) {
      await tx
        .insert(events)
        .values(
          logs.map((log) => ({
            chainId,
            address,
            transactionHash: log.transactionHash,
            logIndex: log.logIndex,
            blockNumber: log.blockNumber,
            blockHash: log.blockHash,
            name: log.eventName,
            arguments: JSON.parse(
              JSON.stringify(log.args, (_, value) =>
                typeof value === "bigint" ? value.toString() : value,
              ),
            ),
          })),
        )
        .onConflictDoNothing();
    }
    await tx
      .insert(checkpoints)
      .values({ chainId, address, blockNumber: to, blockHash: end.hash });
  });
}
