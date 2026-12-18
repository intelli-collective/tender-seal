import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  http,
  keccak256,
  parseEther,
  stringToHex,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { tenderAbi } from "../generated/tender-escrow";
import type { DraftTerms } from "../server/schema";

const day = 86_400;
const demoWallets = Array.from({ length: 5 }, (_, addressIndex) =>
  mnemonicToAccount(
    "test test test test test test test test test test test junk",
    { addressIndex },
  ),
);
const [buyer, arbiter, ...suppliers] = demoWallets;
const [mora, ceylon, island] = suppliers;
const accounts = [mora, ceylon, island].map((wallet) => wallet.address);
const quotes = ["0.10", "0.08", "0.09"].map((amount) => parseEther(amount));

const fixtures = [
  { title: "Society jersey order", phase: "funding", quantity: 30 },
  {
    title: "Society jersey order · Delivery dispute",
    phase: "dispute",
    quantity: 30,
  },
  {
    title: "Society jersey order · Quote reveal",
    phase: "reveal",
    quantity: 30,
  },
  {
    title: "Society jersey order · Open bidding",
    phase: "bidding",
    quantity: 30,
  },
] as const;

type Fixture = (typeof fixtures)[number];
type Published = { title: string; address: Address };
type Tender = Published & { fixture: Fixture };
type Bid = { supplier: Address; amount: bigint; salt: Hex };

function localUrl(value: string) {
  const url = new URL(value);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol)
  ) {
    throw new Error("The seed command requires loopback app and RPC URLs.");
  }
  return url;
}

const app = localUrl(process.env.APP_ORIGIN ?? "http://localhost:3000");
const endpoint = localUrl(
  process.env.RPC_URL ??
    process.env.NEXT_PUBLIC_RPC_URL ??
    "http://127.0.0.1:8545",
);
const transport = http(endpoint.href);
const chain = createPublicClient({ chain: hardhat, transport });
const wallet = createWalletClient({ chain: hardhat, transport });
const miner = createTestClient({ chain: hardhat, mode: "hardhat", transport });

function specification(fixture: Fixture) {
  return `TenderSeal demo • ${fixture.title}\nMoratuwa IT Society\n${fixture.quantity} custom jerseys with embroidered society crest.\n`;
}

async function api<T>(
  path: string,
  options: { cookie?: string; method?: "POST"; body?: unknown } = {},
) {
  const response = await fetch(new URL(`/api/${path}`, app), {
    method: options.method,
    headers: {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.method ? { origin: app.origin } : {}),
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    throw new Error(
      `${path} (${response.status}) ${failure.error ?? "Check the TenderSeal app and its local services."}`,
    );
  }
  return {
    body: (await response.json()) as T,
    cookie: response.headers.get("set-cookie")?.split(";", 1)[0],
  };
}

async function signIn(account: typeof buyer) {
  const { body } = await api<{ message: string; nonce: string }>("auth/nonce", {
    method: "POST",
    body: { address: account.address },
  });
  const signature = await account.signMessage({ message: body.message });
  const { cookie } = await api("auth/verify", {
    method: "POST",
    body: { nonce: body.nonce, signature },
  });
  if (!cookie)
    throw new Error("TenderSeal did not return a demo wallet session.");
  return cookie;
}

async function upload(
  cookie: string,
  target:
    | { draftId: string; purpose: "specification" }
    | { tenderAddress: Address; purpose: "delivery" | "dispute" },
  filename: string,
  content: string,
) {
  const mime = "text/plain";
  const { body: grant } = await api<{ url: string; id: string }>(
    "documents/upload",
    {
      cookie,
      method: "POST",
      body: { ...target, filename, mime, size: Buffer.byteLength(content) },
    },
  );
  localUrl(grant.url);
  const result = await fetch(grant.url, {
    method: "PUT",
    body: content,
    headers: { "content-type": mime },
  });
  if (!result.ok)
    throw new Error(
      `Could not upload ${filename} to local object storage (${result.status}).`,
    );
  const { body } = await api<{ digest: Hash; revision: number }>(
    `documents/${grant.id}/complete`,
    { method: "POST", cookie },
  );
  return body;
}

async function deploy(
  cookie: string,
  fixture: Fixture,
  commitDeadline: number,
  revealDeadline: number,
) {
  const terms: DraftTerms = {
    title: fixture.title,
    quantity: fixture.quantity,
    suppliers: accounts,
    arbiter: arbiter.address,
    timeZone: "Asia/Colombo",
    commitDeadline,
    revealDeadline,
    fundingDeadline: revealDeadline + 2 * day,
    deliveryDuration: 3 * day,
    reviewDuration: 2 * day,
    arbitrationDuration: 7 * day,
  };
  const { body: draft } = await api<{ id: string }>("tender-drafts", {
    method: "POST",
    cookie,
    body: terms,
  });
  const file = await upload(
    cookie,
    { draftId: draft.id, purpose: "specification" },
    "Jersey specification.txt",
    specification(fixture),
  );
  const { body: prepared } = await api<{ data: Hex }>(
    `tender-drafts/${draft.id}/prepare`,
    {
      cookie,
      method: "POST",
      body: { revision: file.revision },
    },
  );
  const hash = await wallet.sendTransaction({
    account: buyer.address,
    data: prepared.data,
  });
  await api(`tender-drafts/${draft.id}/deployment`, {
    cookie,
    method: "POST",
    body: { hash },
  });
  const receipt = await chain.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success")
    throw new Error(`Deployment reverted for ${fixture.title}.`);
  const { body } = await api<Published>("tenders/register", {
    cookie,
    method: "POST",
    body: { draftId: draft.id, hash },
  });
  return { ...body, fixture };
}

async function waitForChainTime(deadline: number) {
  while ((await chain.getBlock()).timestamp < BigInt(deadline)) {
    const remaining = deadline * 1_000 - Date.now();
    if (remaining > 0) await sleep(Math.min(1_000, remaining + 50));
    else await miner.mine({ blocks: 1 });
  }
}

async function write(
  address: Address,
  account: Address,
  action:
    | {
        functionName: "commitBid" | "recordDelivery" | "openDispute";
        args: readonly [Hex];
      }
    | { functionName: "revealBid"; args: readonly [bigint, Hex] }
    | { functionName: "finalizeAward" }
    | { functionName: "fund"; value: bigint },
) {
  const data = encodeFunctionData({ abi: tenderAbi, ...action });
  const transaction = {
    account,
    to: address,
    data,
    value: "value" in action ? action.value : undefined,
  };
  await chain.call(transaction);
  const receipt = await chain.waitForTransactionReceipt({
    hash: await wallet.sendTransaction(transaction),
  });
  if (receipt.status !== "success")
    throw new Error(`${action.functionName} reverted for ${address}.`);
}

async function seal(tender: Tender) {
  const bids: Bid[] = accounts.map((supplier, index) => ({
    supplier,
    amount: quotes[index],
    salt: `0x${randomBytes(32).toString("hex")}`,
  }));
  if (tender.fixture.phase === "reveal") {
    const directory = new URL("../.demo/", import.meta.url);
    await mkdir(directory, { recursive: true });
    for (const [index, bid] of bids.entries()) {
      const path = new URL(
        `reveal-${tender.address}-supplier-${index + 1}.json`,
        directory,
      );
      await writeFile(
        path,
        JSON.stringify(
          {
            version: 1,
            chainId: hardhat.id,
            tender: tender.address,
            supplier: bid.supplier,
            amountWei: bid.amount.toString(),
            salt: bid.salt,
          },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
    }
  }
  for (const bid of bids) {
    const commitment = await chain.readContract({
      address: tender.address,
      abi: tenderAbi,
      functionName: "commitmentFor",
      args: [bid.supplier, bid.amount, bid.salt],
    });
    await write(tender.address, bid.supplier, {
      functionName: "commitBid",
      args: [commitment],
    });
  }
  return bids;
}

async function main() {
  const version = await chain.request({ method: "web3_clientVersion" });
  if (
    (await chain.getChainId()) !== hardhat.id ||
    !version.startsWith("HardhatNetwork/")
  ) {
    throw new Error(
      "The demo seed can only run against a local Hardhat node on chain 31337.",
    );
  }
  const unlocked = new Set(
    (await wallet.getAddresses()).map((address) => address.toLowerCase()),
  );
  if (demoWallets.some(({ address }) => !unlocked.has(address.toLowerCase()))) {
    throw new Error(
      "Start Hardhat with the default demo accounts to seed the workspace.",
    );
  }
  const cookie = await signIn(buyer);
  const { body: register } = await api<{ tenders: Published[] }>("tenders", {
    cookie,
  });
  const existing = new Map<string, Address>();

  for (const fixture of fixtures) {
    for (const published of register.tenders.filter(
      (item) => item.title === fixture.title,
    )) {
      const expected = keccak256(stringToHex(specification(fixture)));
      const digest = await chain
        .readContract({
          address: published.address,
          abi: tenderAbi,
          functionName: "specificationHash",
        })
        .catch(() => null);
      if (digest === expected) existing.set(fixture.title, published.address);
    }
  }

  const now = Math.max(
    Math.ceil(Date.now() / 1_000),
    Number((await chain.getBlock()).timestamp),
  );
  const commitAt = now + 35;
  const revealAt = commitAt + 20;
  const published = new Map(existing);
  const orders: { tender: Tender; bids: Bid[] }[] = [];

  for (const fixture of fixtures) {
    if (existing.has(fixture.title)) continue;
    const isBidding = fixture.phase === "bidding";
    const longReveal = isBidding || fixture.phase === "reveal";
    const tender = await deploy(
      cookie,
      fixture,
      isBidding ? now + 7 * day : commitAt,
      longReveal ? now + 14 * day : revealAt,
    );
    published.set(tender.title, tender.address);
    if (!isBidding) orders.push({ tender, bids: await seal(tender) });
  }

  if (orders.length) {
    console.log(
      "Waiting for the seeded bidding windows to close (about one minute on a fresh node)...",
    );
    await waitForChainTime(commitAt);
    for (const { tender, bids } of orders) {
      if (tender.fixture.phase === "reveal") continue;
      for (const bid of bids) {
        await write(tender.address, bid.supplier, {
          functionName: "revealBid",
          args: [bid.amount, bid.salt],
        });
      }
    }
    if (orders.some(({ tender }) => tender.fixture.phase !== "reveal"))
      await waitForChainTime(revealAt);
    for (const { tender } of orders) {
      if (tender.fixture.phase === "reveal") continue;
      const address = tender.address;
      await write(address, buyer.address, { functionName: "finalizeAward" });
      if (tender.fixture.phase === "funding") continue;

      await write(address, buyer.address, {
        functionName: "fund",
        value: quotes[1],
      });
      const supplierCookie = await signIn(ceylon);
      const delivery = await upload(
        supplierCookie,
        { tenderAddress: address, purpose: "delivery" },
        "Supplier delivery note.txt",
        "Ceylon Kit Co. recorded delivery of 30 team jerseys.",
      );
      await write(address, ceylon.address, {
        functionName: "recordDelivery",
        args: [delivery.digest],
      });
      const dispute = await upload(
        cookie,
        { tenderAddress: address, purpose: "dispute" },
        "Buyer discrepancy note.txt",
        "The society received 27 jerseys and is disputing the missing three.",
      );
      await write(address, buyer.address, {
        functionName: "openDispute",
        args: [dispute.digest],
      });
    }
  }

  console.log(
    `\nTenderSeal demo • ${app.origin}\nBuyer (Hardhat account #0) ${buyer.address}\nArbiter (account #1) ${arbiter.address}\nCeylon Kit Co. (account #3) ${ceylon.address}`,
  );
  for (const [title, address] of published)
    console.log(`${title}: ${app.origin}/#${address}`);
  console.log("Seeded quote backups are in apps/web/.demo/.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
