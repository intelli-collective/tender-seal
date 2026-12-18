import { and, arrayContains, desc, eq, isNull, or } from "drizzle-orm";
import { encodeDeployData, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { tenderAbi, tenderBytecode } from "../generated/tender-escrow";
import { requireSession } from "./auth";
import { chain, chainId, checkChain, contractTerms } from "./chain";
import { database } from "./db";
import {
  hashSchema,
  HttpError,
  idSchema,
  json,
  respond,
  walletAddress,
} from "./http";
import { documents, drafts, tenders, type DraftTerms } from "./schema";

const second = z.number().int().positive().max(4_102_444_800);
const duration = z
  .number()
  .int()
  .positive()
  .max(365 * 86400);
const termsSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    quantity: z.number().int().positive().max(1_000_000),
    arbiter: walletAddress,
    suppliers: z.array(walletAddress).min(1).max(50),
    timeZone: z.literal("Asia/Colombo"),
    commitDeadline: second,
    revealDeadline: second,
    fundingDeadline: second,
    deliveryDuration: duration,
    reviewDuration: duration,
    arbitrationDuration: duration,
  })
  .refine(
    (terms) =>
      terms.commitDeadline < terms.revealDeadline &&
      terms.revealDeadline < terms.fundingDeadline,
    { message: "Commit, reveal, and funding deadlines must be in that order." },
  );

type Draft = typeof drafts.$inferSelect;
type Database = ReturnType<typeof database>;

export function ownedDraft(id: string, wallet: Address) {
  return and(
    eq(drafts.id, id),
    eq(drafts.chainId, chainId),
    eq(drafts.owner, wallet),
    isNull(drafts.archivedAt),
  );
}

async function lockedDraft(
  tx: Pick<Database, "select">,
  id: string,
  wallet: Address,
) {
  const [draft] = await tx
    .select()
    .from(drafts)
    .where(ownedDraft(id, wallet))
    .for("update");
  if (!draft) throw new HttpError(404, "Draft not found.");
  return draft;
}

function draftSummary(draft: Draft) {
  const { deploymentInput, ...summary } = draft;
  return { ...summary, prepared: deploymentInput !== null };
}

function checkParticipants(terms: DraftTerms, buyer: Address) {
  const participants = [buyer, terms.arbiter, ...terms.suppliers];
  if (
    participants.includes(zeroAddress) ||
    new Set(participants).size !== participants.length
  ) {
    throw new HttpError(
      422,
      "Use a distinct nonzero wallet for each participant.",
    );
  }
}

export async function listDrafts() {
  const { wallet } = await requireSession();
  const db = database();
  const rows = await db
    .select({ draft: drafts, specificationHash: documents.digest })
    .from(drafts)
    .leftJoin(tenders, eq(tenders.draftId, drafts.id))
    .leftJoin(documents, eq(documents.id, drafts.specificationId))
    .where(
      and(
        eq(drafts.chainId, chainId),
        eq(drafts.owner, wallet),
        isNull(tenders.draftId),
        isNull(drafts.archivedAt),
      ),
    )
    .orderBy(desc(drafts.updatedAt));
  return respond({
    drafts: rows.map(({ draft, specificationHash }) => ({
      ...draftSummary(draft),
      specificationHash,
    })),
  });
}

export async function getDraft(id: string) {
  const { wallet } = await requireSession();
  const [row] = await database()
    .select({ draft: drafts, specificationHash: documents.digest })
    .from(drafts)
    .leftJoin(documents, eq(documents.id, drafts.specificationId))
    .where(ownedDraft(id, wallet));
  if (!row) throw new HttpError(404, "Draft not found.");
  return respond({
    ...draftSummary(row.draft),
    specificationHash: row.specificationHash,
  });
}

export async function discardDraft(id: string) {
  const { wallet } = await requireSession();
  await database().transaction(async (tx) => {
    const draft = await lockedDraft(tx, id, wallet);
    if (draft.deploymentInput)
      throw new HttpError(
        409,
        "Recover the prepared deployment before discarding this draft.",
      );
    await tx
      .update(drafts)
      .set({ archivedAt: new Date() })
      .where(eq(drafts.id, id));
  });
  return respond({ ok: true });
}

export async function createDraft(request: Request) {
  const { wallet } = await requireSession();
  const terms = await json(request, termsSchema);
  checkParticipants(terms, wallet);
  const [draft] = await database()
    .insert(drafts)
    .values({ chainId, owner: wallet, terms })
    .returning();
  return respond(draftSummary(draft), 201);
}

export async function updateDraft(request: Request, id: string) {
  const { wallet } = await requireSession();
  const { terms, revision } = await json(
    request,
    z.object({ terms: termsSchema, revision: z.number().int().nonnegative() }),
  );
  checkParticipants(terms, wallet);
  const draft = await database().transaction(async (tx) => {
    const existing = await lockedDraft(tx, id, wallet);
    if (existing.deploymentInput || existing.revision !== revision)
      throw new HttpError(
        409,
        "This draft changed or is being deployed. Reopen it.",
      );
    const [updated] = await tx
      .update(drafts)
      .set({ terms, revision: revision + 1, updatedAt: new Date() })
      .where(eq(drafts.id, id))
      .returning();
    return updated;
  });
  return respond(draftSummary(draft));
}

export async function prepareDraft(request: Request, id: string) {
  const { wallet } = await requireSession();
  const { revision } = await json(
    request,
    z.object({ revision: z.number().int().nonnegative() }),
  );
  await checkChain();
  const { timestamp } = await chain.getBlock();
  const data = await database().transaction(async (tx) => {
    const draft = await lockedDraft(tx, id, wallet);
    if (draft.deploymentInput || draft.revision !== revision)
      throw new HttpError(
        409,
        "This draft changed or is being deployed. Reopen it.",
      );
    if (!draft.specificationId)
      throw new HttpError(422, "Upload a specification before deploying.");
    const [file] = await tx
      .select()
      .from(documents)
      .where(
        and(eq(documents.id, draft.specificationId), eq(documents.draftId, id)),
      );
    if (!file?.digest)
      throw new HttpError(422, "Verify the specification before deploying.");
    if (BigInt(draft.terms.commitDeadline) <= timestamp)
      throw new HttpError(
        422,
        "The commit deadline has already passed on-chain.",
      );

    const input = encodeDeployData({
      abi: tenderAbi,
      bytecode: tenderBytecode,
      args: [
        file.digest,
        draft.terms.arbiter,
        draft.terms.suppliers,
        contractTerms(draft.terms),
      ],
    });
    await tx
      .update(drafts)
      .set({ deploymentInput: input, updatedAt: new Date() })
      .where(eq(drafts.id, id));
    return input;
  });
  return respond({ data });
}

export async function recordDeployment(request: Request, id: string) {
  const { wallet } = await requireSession();
  const { hash } = await json(request, z.object({ hash: hashSchema }));
  await database().transaction(async (tx) => {
    const draft = await lockedDraft(tx, id, wallet);
    if (
      !draft.deploymentInput ||
      (draft.deploymentHash && draft.deploymentHash !== hash)
    ) {
      throw new HttpError(409, "The draft is bound to a different deployment.");
    }
    await tx
      .update(drafts)
      .set({ deploymentHash: hash, updatedAt: new Date() })
      .where(eq(drafts.id, id));
  });
  return respond({ hash });
}

export async function releaseDeployment(request: Request, id: string) {
  const { wallet } = await requireSession();
  const { rejected } = await json(request, z.object({ rejected: z.boolean() }));
  await database().transaction(async (tx) => {
    const draft = await lockedDraft(tx, id, wallet);
    if (!draft.deploymentInput) return;
    if (draft.deploymentHash) {
      await checkChain();
      const receipt = await chain
        .getTransactionReceipt({ hash: draft.deploymentHash })
        .catch(() => null);
      if (
        receipt?.status !== "reverted" ||
        receipt.from.toLowerCase() !== wallet ||
        receipt.to !== null
      ) {
        throw new HttpError(
          409,
          "The deployment has not been confirmed as reverted.",
        );
      }
    } else if (!rejected) {
      throw new HttpError(
        409,
        "Recover the transaction hash before releasing this draft.",
      );
    }
    await tx
      .update(drafts)
      .set({
        deploymentInput: null,
        deploymentHash: null,
        revision: draft.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(drafts.id, id));
  });
  return respond({ ok: true });
}

export async function registerTender(request: Request) {
  const { wallet } = await requireSession();
  const { draftId, hash } = await json(
    request,
    z.object({ draftId: idSchema, hash: hashSchema }),
  );
  const db = database();
  const [draft] = await db
    .select()
    .from(drafts)
    .where(ownedDraft(draftId, wallet));
  if (!draft?.deploymentInput || !draft.specificationId)
    throw new HttpError(
      409,
      "Prepare this draft before registering a deployment.",
    );
  if (draft.deploymentHash && draft.deploymentHash !== hash)
    throw new HttpError(409, "This draft has another pending deployment.");

  const [existing] = await db
    .select()
    .from(tenders)
    .where(eq(tenders.draftId, draftId));
  if (existing) {
    if (existing.deploymentHash !== hash)
      throw new HttpError(409, "This draft has already been published.");
    return respond(tenderSummary(existing, draft.terms));
  }

  await checkChain();
  const [transaction, receipt] = await Promise.all([
    chain.getTransaction({ hash }).catch(() => null),
    chain.getTransactionReceipt({ hash }).catch(() => null),
  ]);
  if (!transaction || !receipt)
    throw new HttpError(409, "The deployment has not confirmed yet.");
  if (
    receipt.status !== "success" ||
    !receipt.contractAddress ||
    receipt.from.toLowerCase() !== wallet ||
    transaction.from.toLowerCase() !== wallet ||
    transaction.to !== null ||
    receipt.to !== null ||
    transaction.input.toLowerCase() !== draft.deploymentInput.toLowerCase() ||
    transaction.blockHash !== receipt.blockHash
  ) {
    throw new HttpError(
      422,
      "The transaction does not match the prepared direct deployment.",
    );
  }

  const [file] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, draft.specificationId));
  const address = receipt.contractAddress.toLowerCase() as Address;
  const options = {
    abi: tenderAbi,
    address,
    blockNumber: receipt.blockNumber,
  } as const;
  const [buyer, arbiter, specification, suppliers, terms, block] =
    await Promise.all([
      chain.readContract({ ...options, functionName: "buyer" }),
      chain.readContract({ ...options, functionName: "arbiter" }),
      chain.readContract({ ...options, functionName: "specificationHash" }),
      chain.readContract({ ...options, functionName: "getSuppliers" }),
      chain.readContract({ ...options, functionName: "terms" }),
      chain.getBlock({ blockNumber: receipt.blockNumber }),
    ]);
  const officialTerms = Object.values(contractTerms(draft.terms));
  if (
    block.hash !== receipt.blockHash ||
    buyer.toLowerCase() !== wallet ||
    arbiter.toLowerCase() !== draft.terms.arbiter ||
    specification !== file?.digest ||
    suppliers.length !== draft.terms.suppliers.length ||
    suppliers.some(
      (supplier, index) =>
        supplier.toLowerCase() !== draft.terms.suppliers[index],
    ) ||
    terms.some((term, index) => term !== officialTerms[index])
  ) {
    throw new HttpError(
      422,
      "The contract state does not match the prepared tender.",
    );
  }

  const registered = await db.transaction(async (tx) => {
    const current = await lockedDraft(tx, draftId, wallet);
    if (
      current.deploymentInput !== draft.deploymentInput ||
      (current.deploymentHash && current.deploymentHash !== hash)
    ) {
      throw new HttpError(409, "The prepared deployment changed.");
    }
    const [inserted] = await tx
      .insert(tenders)
      .values({
        chainId,
        draftId,
        address,
        buyer: wallet,
        arbiter: draft.terms.arbiter,
        suppliers: draft.terms.suppliers,
        deploymentHash: hash,
        deploymentBlock: receipt.blockNumber,
        deploymentBlockHash: receipt.blockHash,
      })
      .onConflictDoNothing()
      .returning();
    const [saved] = inserted
      ? [inserted]
      : await tx.select().from(tenders).where(eq(tenders.draftId, draftId));
    if (!saved || saved.deploymentHash !== hash)
      throw new HttpError(
        409,
        "This deployment is already registered to another draft.",
      );
    await tx
      .update(drafts)
      .set({ deploymentHash: hash, updatedAt: new Date() })
      .where(eq(drafts.id, draftId));
    return saved;
  });
  return respond(tenderSummary(registered, draft.terms));
}

export function tenderSummary(
  tender: typeof tenders.$inferSelect,
  terms: DraftTerms,
) {
  return {
    address: tender.address,
    title: terms.title,
    quantity: terms.quantity,
    timeZone: terms.timeZone,
    deploymentBlock: tender.deploymentBlock,
  };
}

export async function findTender(address: Address) {
  const [result] = await database()
    .select({ tender: tenders, draft: drafts })
    .from(tenders)
    .innerJoin(drafts, eq(drafts.id, tenders.draftId))
    .where(
      and(
        eq(tenders.chainId, chainId),
        eq(tenders.address, address),
        eq(tenders.canonical, true),
      ),
    );
  if (!result) throw new HttpError(404, "Published tender not found.");
  return result;
}

export async function getTenders() {
  const { wallet } = await requireSession();
  const rows = await database()
    .select({ tender: tenders, terms: drafts.terms })
    .from(tenders)
    .innerJoin(drafts, eq(drafts.id, tenders.draftId))
    .where(
      and(
        eq(tenders.chainId, chainId),
        eq(tenders.canonical, true),
        or(
          eq(tenders.buyer, wallet),
          eq(tenders.arbiter, wallet),
          arrayContains(tenders.suppliers, [wallet]),
        ),
      ),
    )
    .orderBy(desc(tenders.deploymentBlock));
  return respond({
    tenders: rows.map(({ tender, terms }) => tenderSummary(tender, terms)),
  });
}

export async function getTender(address: Address) {
  const { wallet } = await requireSession();
  const { tender, draft } = await findTender(address);
  if (![tender.buyer, tender.arbiter, ...tender.suppliers].includes(wallet))
    throw new HttpError(404, "Published tender not found.");
  return respond(tenderSummary(tender, draft.terms));
}
