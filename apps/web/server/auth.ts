import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import { cookies } from "next/headers";
import { getAddress, type Hex } from "viem";
import { createSiweMessage } from "viem/siwe";
import { z } from "zod";
import { chain, chainId, checkChain } from "./chain";
import { database } from "./db";
import { appOrigin, HttpError, json, respond, walletAddress } from "./http";
import { nonces, sessions } from "./schema";

const cookieName = "tender_session";
const sessionSeconds = 8 * 60 * 60;
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export async function getSession() {
  const token = (await cookies()).get(cookieName)?.value;
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const [session] = await database()
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.tokenHash, digest(token)),
        eq(sessions.chainId, chainId),
        gt(sessions.expiresAt, new Date()),
      ),
    );
  return session ?? null;
}

export async function requireSession() {
  const session = await getSession();
  if (!session) throw new HttpError(401, "Sign in with your wallet.");
  return session;
}

export async function issueNonce(request: Request) {
  const { address } = await json(request, z.object({ address: walletAddress }));
  const origin = appOrigin();
  const nonce = randomBytes(16).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60_000);
  const message = createSiweMessage({
    address: getAddress(address),
    domain: origin.host,
    scheme: origin.protocol.slice(0, -1),
    uri: origin.origin,
    nonce,
    chainId,
    version: "1",
    issuedAt: now,
    expirationTime: expiresAt,
    statement: "Sign in to TenderSeal.",
  });
  const db = database();
  await db.transaction(async (tx) => {
    await tx.delete(nonces).where(lt(nonces.expiresAt, now));
    await tx
      .insert(nonces)
      .values({ nonce, wallet: address, message, expiresAt });
  });
  return respond({ nonce, message });
}

export async function verifySignIn(request: Request) {
  const { nonce, signature } = await json(
    request,
    z.object({
      nonce: z.string().regex(/^[0-9a-f]{32}$/),
      signature: z
        .string()
        .regex(/^0x(?:[0-9a-fA-F]{2}){1,4096}$/)
        .transform((value) => value as Hex),
    }),
  );
  const now = new Date();
  const db = database();
  const challengeFilter = and(
    eq(nonces.nonce, nonce),
    gt(nonces.expiresAt, now),
  );
  const [challenge] = await db.select().from(nonces).where(challengeFilter);
  if (!challenge)
    throw new HttpError(401, "Challenge expired or was already used.");
  await checkChain();
  const valid = await chain
    .verifySiweMessage({
      address: getAddress(challenge.wallet),
      message: challenge.message,
      signature,
      nonce,
      domain: appOrigin().host,
      scheme: appOrigin().protocol.slice(0, -1),
    })
    .catch(() => false);
  if (!valid)
    throw new HttpError(401, "Wallet signature could not be verified.");

  const jar = await cookies();
  const previous = jar.get(cookieName)?.value;
  const token = randomBytes(32).toString("hex");
  await db.transaction(async (tx) => {
    const [consumed] = await tx
      .delete(nonces)
      .where(and(eq(nonces.nonce, nonce), gt(nonces.expiresAt, new Date())))
      .returning({ nonce: nonces.nonce });
    if (!consumed)
      throw new HttpError(401, "Challenge expired or was already used.");
    if (previous)
      await tx.delete(sessions).where(eq(sessions.tokenHash, digest(previous)));
    await tx.delete(sessions).where(lt(sessions.expiresAt, now));
    await tx.insert(sessions).values({
      tokenHash: digest(token),
      wallet: challenge.wallet,
      chainId,
      expiresAt: new Date(now.getTime() + sessionSeconds * 1_000),
    });
  });
  jar.set(cookieName, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: appOrigin().protocol === "https:",
    maxAge: sessionSeconds,
  });
  return respond({ wallet: challenge.wallet, chainId });
}

export async function logout() {
  const jar = await cookies();
  const token = jar.get(cookieName)?.value;
  if (token)
    await database()
      .delete(sessions)
      .where(eq(sessions.tokenHash, digest(token)));
  jar.delete(cookieName);
  return respond({ ok: true });
}
