import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  stringToHex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

const origin = process.env.APP_ORIGIN ?? "http://localhost:3000";
const url = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const chain = createPublicClient({ chain: hardhat, transport: http(url) });
const wallet = createWalletClient({ chain: hardhat, transport: http(url) });
const [buyer, arbiter, supplierA, supplierB, supplierC, stranger] = (
  await wallet.getAddresses()
).slice(0, 6);
const mnemonic = "test test test test test test test test test test test junk";
const { abi } = JSON.parse(
  await readFile(
    new URL(
      "../../../artifacts/contracts/TenderEscrow.sol/TenderEscrow.json",
      import.meta.url,
    ),
  ),
);

async function api(
  path,
  { method = "GET", data, cookie, originHeader = origin } = {},
) {
  const response = await fetch(`${origin}/api/${path}`, {
    method,
    headers: {
      ...(method === "GET" ? {} : { origin: originHeader }),
      ...(data === undefined ? {} : { "content-type": "application/json" }),
      ...(cookie ? { cookie } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return {
    status: response.status,
    body: await response.json(),
    cookie: response.headers.get("set-cookie"),
  };
}

const post = (path, data, cookie) =>
  api(path, { method: "POST", data, cookie });
const sign = (index, message) =>
  mnemonicToAccount(mnemonic, { addressIndex: index }).signMessage({ message });

async function signIn(index, address) {
  const issued = await post("auth/nonce", { address });
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  const signature = await sign(index, issued.body.message);
  const verified = await post("auth/verify", {
    nonce: issued.body.nonce,
    signature,
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.match(verified.cookie, /HttpOnly/i);
  assert.match(verified.cookie, /SameSite=Lax/i);
  return {
    cookie: verified.cookie.split(";")[0],
    signed: { nonce: issued.body.nonce, signature },
  };
}

test("wallet sessions reject foreign origins, wrong signers, and concurrent nonce replay", async () => {
  const blocked = await api("auth/nonce", {
    method: "POST",
    data: { address: buyer },
    originHeader: "https://example.org",
  });
  assert.equal(blocked.status, 403);
  const challenge = (await post("auth/nonce", { address: buyer })).body;
  const invalid = await post("auth/verify", {
    nonce: challenge.nonce,
    signature: await sign(1, challenge.message),
  });
  assert.equal(invalid.status, 401);
  const payload = {
    nonce: challenge.nonce,
    signature: await sign(0, challenge.message),
  };
  const concurrent = await Promise.all([
    post("auth/verify", payload),
    post("auth/verify", payload),
  ]);
  assert.deepEqual(
    concurrent.map((response) => response.status).sort(),
    [200, 401],
  );
  const cookie = concurrent
    .find((response) => response.cookie)
    .cookie.split(";")[0];
  assert.equal(
    (await api("auth/session", { cookie })).body.wallet,
    buyer.toLowerCase(),
  );
  assert.equal((await post("auth/logout", undefined, cookie)).status, 200);
  assert.equal((await api("tenders", { cookie })).status, 401);
});

test("drafts, verified private files, idempotent registration, and canonical event replay", async () => {
  const sessions = await Promise.all([
    signIn(0, buyer),
    signIn(2, supplierA),
    signIn(5, stranger),
  ]);
  const [buyerCookie, supplierCookie, strangerCookie] = sessions.map(
    (session) => session.cookie,
  );
  const now = Number((await chain.getBlock()).timestamp);
  const terms = {
    title: "API jersey order",
    quantity: 30,
    arbiter,
    suppliers: [supplierA, supplierB, supplierC],
    timeZone: "Asia/Colombo",
    commitDeadline: now + 60,
    revealDeadline: now + 120,
    fundingDeadline: now + 180,
    deliveryDuration: 3600,
    reviewDuration: 3600,
    arbitrationDuration: 3600,
  };
  const disposable = await post("tender-drafts", terms, buyerCookie);
  assert.equal(disposable.status, 201);
  const disposablePath = `tender-drafts/${disposable.body.id}`;
  assert.equal(
    (await api(disposablePath, { cookie: buyerCookie })).status,
    200,
  );
  assert.equal(
    (await api(disposablePath, { method: "DELETE", cookie: strangerCookie }))
      .status,
    404,
  );
  assert.equal(
    (await api(disposablePath, { method: "DELETE", cookie: buyerCookie }))
      .status,
    200,
  );
  assert.equal(
    (await api(disposablePath, { cookie: buyerCookie })).status,
    404,
  );

  const created = await post("tender-drafts", terms, buyerCookie);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  const patch = (cookie, revision) =>
    api(`tender-drafts/${id}`, {
      method: "PATCH",
      cookie,
      data: { revision, terms },
    });
  assert.equal((await patch(strangerCookie, 0)).status, 404);
  assert.equal((await patch(buyerCookie, 0)).status, 200);
  assert.equal((await patch(buyerCookie, 0)).status, 409);

  const file = "30 jerseys, three sample sizes";
  const grant = await post(
    "documents/upload",
    {
      purpose: "specification",
      draftId: id,
      filename: "jerseys.txt",
      mime: "text/plain",
      size: Buffer.byteLength(file),
    },
    buyerCookie,
  );
  assert.equal(grant.status, 201, JSON.stringify(grant.body));
  assert.equal(
    (
      await post(
        `documents/${grant.body.id}/complete`,
        undefined,
        strangerCookie,
      )
    ).status,
    404,
  );
  assert.equal(
    (await post(`documents/${grant.body.id}/complete`, undefined, buyerCookie))
      .status,
    409,
  );
  const transfer = await fetch(grant.body.url, {
    method: "PUT",
    body: file,
    headers: { "content-type": "text/plain" },
  });
  assert.ok(transfer.ok, await transfer.text());
  const completed = await post(
    `documents/${grant.body.id}/complete`,
    undefined,
    buyerCookie,
  );
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.digest, keccak256(stringToHex(file)));
  assert.equal(
    await fetch(grant.body.url.replace(/\?.*$/, "")).then(
      (response) => response.status,
    ),
    403,
  );

  const prepared = await post(
    `tender-drafts/${id}/prepare`,
    { revision: completed.body.revision },
    buyerCookie,
  );
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  assert.equal(
    (
      await post(
        `tender-drafts/${id}/prepare`,
        { revision: completed.body.revision },
        buyerCookie,
      )
    ).status,
    409,
  );
  const unrelated = await wallet.sendTransaction({
    account: buyer,
    to: supplierA,
    value: 0n,
  });
  await chain.waitForTransactionReceipt({ hash: unrelated });
  assert.equal(
    (
      await post(
        "tenders/register",
        { draftId: id, hash: unrelated },
        buyerCookie,
      )
    ).status,
    422,
  );

  const hash = await wallet.sendTransaction({
    account: buyer,
    data: prepared.body.data,
  });
  await chain.waitForTransactionReceipt({ hash });
  assert.equal(
    (await post(`tender-drafts/${id}/deployment`, { hash }, buyerCookie))
      .status,
    200,
  );
  const registrations = await Promise.all([
    post("tenders/register", { draftId: id, hash }, buyerCookie),
    post("tenders/register", { draftId: id, hash }, buyerCookie),
  ]);
  const [registered, retried] = registrations;
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  assert.deepEqual(retried, registered);
  const { address } = registered.body;
  const list = await api("tenders", { cookie: supplierCookie });
  assert.equal(
    list.body.tenders.filter((entry) => entry.address === address).length,
    1,
  );
  assert.equal(
    (await api(`tenders/${address}`, { cookie: strangerCookie })).status,
    404,
  );

  const path = `documents/${grant.body.id}/download`;
  assert.equal((await api(path, { cookie: strangerCookie })).status, 404);
  assert.equal(
    (await api(`tenders/${address}/documents`, { cookie: supplierCookie })).body
      .documents.length,
    1,
  );
  const download = await api(path, { cookie: supplierCookie });
  assert.equal(download.status, 200, JSON.stringify(download.body));
  const privateResponse = await fetch(download.body.url);
  assert.equal(await privateResponse.text(), file);
  assert.match(
    privateResponse.headers.get("content-disposition"),
    /attachment/i,
  );

  const index = () =>
    execFileSync(
      process.execPath,
      ["--import", "tsx", "scripts/index.ts", "--once"],
      {
        env: { ...process.env, INDEX_CONFIRMATIONS: "0" },
        stdio: "inherit",
      },
    );
  index();
  const snapshot = await chain.request({ method: "evm_snapshot" });
  const commit = async (account, quote) => {
    const firstHash = await wallet.writeContract({
      account,
      abi,
      address,
      functionName: "commitBid",
      args: [keccak256(stringToHex(quote))],
    });
    await chain.waitForTransactionReceipt({ hash: firstHash });
    return firstHash;
  };
  const removed = await commit(supplierA, "orphaned");
  index();
  const activity = () => api(`tenders/${address}/activity`);
  assert.ok(
    (await activity()).body.events.some(
      (event) => event.transactionHash === removed,
    ),
  );
  assert.equal(
    await chain.request({ method: "evm_revert", params: [snapshot] }),
    true,
  );
  const replacement = await commit(supplierB, "canonical");
  index();
  index();
  const events = (await activity()).body.events;
  assert.deepEqual(
    events.map((event) => event.transactionHash),
    [replacement],
  );
});
