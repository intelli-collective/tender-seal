import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { keccak256, zeroHash, type Address } from "viem";
import { z } from "zod";
import { requireSession } from "./auth";
import { chainId, checkChain, roles } from "./chain";
import { database } from "./db";
import { HttpError, idSchema, json, respond, walletAddress } from "./http";
import { documents, drafts, tenders } from "./schema";
import {
  allowedMime,
  downloadUrl,
  maximumDocumentSize,
  readUpload,
  removeStaging,
  storeVerified,
  uploadUrl,
} from "./storage";
import { findTender, ownedDraft } from "./tenders";

type Document = typeof documents.$inferSelect;
const metadata = {
  filename: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .refine((value) => !/[\x00-\x1f\x7f/\\]/.test(value), "Invalid filename."),
  mime: z.enum(allowedMime),
  size: z.number().int().positive().max(maximumDocumentSize),
};
const uploadSchema = z.discriminatedUnion("purpose", [
  z.object({
    ...metadata,
    purpose: z.literal("specification"),
    draftId: idSchema,
  }),
  z.object({
    ...metadata,
    purpose: z.enum(["delivery", "dispute"]),
    tenderAddress: walletAddress,
  }),
]);

function mayRead(
  wallet: Address,
  purpose: Document["purpose"],
  participants: Awaited<ReturnType<typeof roles>>,
) {
  return (
    purpose === "specification"
      ? [participants.buyer, ...participants.suppliers]
      : [participants.buyer, participants.winner, participants.arbiter]
  ).includes(wallet);
}

async function authorizeEvidenceUpload(
  tenderAddress: Address,
  purpose: "delivery" | "dispute",
  wallet: Address,
) {
  await findTender(tenderAddress);
  await checkChain();
  const participants = await roles(tenderAddress);
  const allowed =
    purpose === "delivery"
      ? participants.winner === wallet && participants.stage === 4
      : participants.buyer === wallet && participants.stage === 5;
  if (!allowed)
    throw new HttpError(
      403,
      "This wallet cannot add evidence in the current phase.",
    );
}

export async function requestUpload(request: Request) {
  const { wallet } = await requireSession();
  const input = await json(request, uploadSchema);
  const db = database();
  let draftRevision: number | undefined;
  if (input.purpose === "specification") {
    const [draft] = await db
      .select()
      .from(drafts)
      .where(ownedDraft(input.draftId, wallet));
    if (!draft) throw new HttpError(404, "Draft not found.");
    if (draft.deploymentInput)
      throw new HttpError(
        409,
        "The verified specification is locked for deployment.",
      );
    draftRevision = draft.revision;
  } else {
    await authorizeEvidenceUpload(input.tenderAddress, input.purpose, wallet);
  }
  const [document] = await db
    .insert(documents)
    .values({ ...input, draftRevision, chainId, owner: wallet })
    .returning();
  return respond(
    {
      id: document.id,
      url: await uploadUrl(document.id, document.mime, document.size),
    },
    201,
  );
}

export async function completeUpload(id: string) {
  const { wallet } = await requireSession();
  const db = database();
  const result = await db.transaction(async (tx) => {
    const [file] = await tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.chainId, chainId),
          eq(documents.id, id),
          eq(documents.owner, wallet),
        ),
      )
      .for("update");
    if (!file) throw new HttpError(404, "Document not found.");
    if (file.digest) return { digest: file.digest };

    const bytes = await readUpload(file.id, file.mime, file.size);
    const digest = keccak256(bytes);
    let revision: number | undefined;

    if (file.draftId && file.draftRevision !== null) {
      const [draft] = await tx
        .select()
        .from(drafts)
        .where(ownedDraft(file.draftId, wallet))
        .for("update");
      if (
        !draft ||
        draft.deploymentInput ||
        draft.revision !== file.draftRevision
      ) {
        throw new HttpError(
          409,
          "The draft changed or was locked during upload. Reopen it.",
        );
      }
      revision = draft.revision + 1;
      await tx
        .update(drafts)
        .set({ specificationId: file.id, revision, updatedAt: new Date() })
        .where(eq(drafts.id, draft.id));
    } else if (file.tenderAddress && file.purpose !== "specification") {
      await authorizeEvidenceUpload(file.tenderAddress, file.purpose, wallet);
    } else {
      throw new HttpError(409, "The document has no active tender or draft.");
    }

    await storeVerified(file.id, bytes);
    await tx.update(documents).set({ digest }).where(eq(documents.id, file.id));
    return { digest, revision };
  });
  await removeStaging(id).catch(() => undefined);
  return respond(result);
}

export async function listDocuments(address: Address) {
  const { wallet } = await requireSession();
  const { draft } = await findTender(address);
  await checkChain();
  const participants = await roles(address);
  const visible = (["specification", "delivery", "dispute"] as const).filter(
    (purpose) => mayRead(wallet, purpose, participants),
  );
  if (!visible.length) return respond({ documents: [] });

  const rows = await database()
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.chainId, chainId),
        inArray(documents.purpose, visible),
        isNotNull(documents.digest),
        or(
          draft.specificationId
            ? eq(documents.id, draft.specificationId)
            : undefined,
          eq(documents.tenderAddress, address),
        ),
      ),
    )
    .orderBy(desc(documents.createdAt));

  const files = new Map<
    Document["purpose"],
    { id: string; purpose: Document["purpose"]; filename: string }
  >();
  for (const row of rows) {
    if (
      row.digest &&
      row.digest !== zeroHash &&
      row.digest === participants[row.purpose] &&
      !files.has(row.purpose)
    ) {
      files.set(row.purpose, {
        id: row.id,
        purpose: row.purpose,
        filename: row.filename,
      });
    }
  }
  return respond({ documents: [...files.values()] });
}

export async function getDownload(id: string) {
  const { wallet } = await requireSession();
  const db = database();
  const [file] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.chainId, chainId), eq(documents.id, id)));
  if (!file?.digest) throw new HttpError(404, "Document not found.");

  let address = file.tenderAddress;
  if (file.draftId) {
    const [draft] = await db
      .select()
      .from(drafts)
      .where(eq(drafts.id, file.draftId));
    if (draft?.specificationId !== id || draft.archivedAt)
      throw new HttpError(404, "Document not found.");
    const [published] = await db
      .select()
      .from(tenders)
      .where(eq(tenders.draftId, file.draftId));
    if (!published) {
      if (file.owner !== wallet)
        throw new HttpError(404, "Document not found.");
      return respond({ url: await downloadUrl(id, file.filename) });
    }
    address = published.address;
  }

  if (!address) throw new HttpError(404, "Document not found.");
  await findTender(address);
  await checkChain();
  const participants = await roles(address);
  if (
    !mayRead(wallet, file.purpose, participants) ||
    participants[file.purpose] !== file.digest
  ) {
    throw new HttpError(404, "Document not found.");
  }
  return respond({ url: await downloadUrl(id, file.filename) });
}
