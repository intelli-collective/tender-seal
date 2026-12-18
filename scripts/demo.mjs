import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseEther,
  stringToHex,
} from "viem";
import { hardhat } from "viem/chains";

const transport = http(hardhat.rpcUrls.default.http[0]);
const chain = createPublicClient({ chain: hardhat, transport });
const wallet = createWalletClient({ chain: hardhat, transport });
const [buyer, arbiter, ...suppliers] = (await wallet.getAddresses()).slice(
  0,
  5,
);
assert.equal(
  suppliers.length,
  3,
  "Start the local Hardhat network with its default accounts",
);
const { abi, bytecode } = JSON.parse(
  await readFile(
    new URL(
      "../artifacts/contracts/TenderEscrow.sol/TenderEscrow.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const hash = (text) => keccak256(stringToHex(text));
const advanceTo = async (timestamp) => {
  await chain.request({
    method: "evm_setNextBlockTimestamp",
    params: [Number(timestamp)],
  });
  await chain.request({ method: "evm_mine" });
};

async function runOrder(refund) {
  const { timestamp } = await chain.getBlock();
  const terms = {
    commitDeadline: timestamp + 60n,
    revealDeadline: timestamp + 120n,
    fundingDeadline: timestamp + 180n,
    deliveryDuration: 3600n,
    reviewDuration: 3600n,
    arbitrationDuration: 3600n,
  };
  const deployment = await wallet.deployContract({
    abi,
    bytecode,
    account: buyer,
    args: [hash("Society jersey order: 30 jerseys"), arbiter, suppliers, terms],
  });
  const { contractAddress: address, status } =
    await chain.waitForTransactionReceipt({ hash: deployment });
  assert.equal(status, "success");
  assert.ok(address);
  const read = (functionName, args = []) =>
    chain.readContract({ address, abi, functionName, args });
  const write = async (account, functionName, args = [], value) => {
    const { request } = await chain.simulateContract({
      address,
      abi,
      account,
      functionName,
      args,
      value,
    });
    const receipt = await chain.waitForTransactionReceipt({
      hash: await wallet.writeContract(request),
    });
    assert.equal(receipt.status, "success", functionName);
  };

  const quotes = ["0.10", "0.08", "0.09"].map((amount) => parseEther(amount));
  const salts = suppliers.map(() => `0x${randomBytes(32).toString("hex")}`);
  for (const [index, supplier] of suppliers.entries()) {
    const commitment = await read("commitmentFor", [
      supplier,
      quotes[index],
      salts[index],
    ]);
    await write(supplier, "commitBid", [commitment]);
  }

  await advanceTo(terms.commitDeadline);
  for (const [index, supplier] of suppliers.entries()) {
    await write(supplier, "revealBid", [quotes[index], salts[index]]);
  }
  await advanceTo(terms.revealDeadline);
  await write(buyer, "finalizeAward");
  assert.equal(
    (await read("winner")).toLowerCase(),
    suppliers[1].toLowerCase(),
  );
  assert.equal(await read("winningAmount"), quotes[1]);

  await write(buyer, "fund", [], quotes[1]);
  await write(suppliers[1], "recordDelivery", [hash("Signed delivery note")]);
  if (refund) {
    await write(buyer, "openDispute", [
      hash("Delivery did not match the specification"),
    ]);
    await write(arbiter, "resolveDispute", [false]);
  } else {
    await write(buyer, "acceptDelivery");
  }

  const beneficiary = refund ? buyer : suppliers[1];
  assert.equal(await read("credits", [beneficiary]), quotes[1]);
  await write(beneficiary, "withdraw");
  assert.equal(await read("credits", [beneficiary]), 0n);
  assert.equal(await chain.getBalance({ address }), 0n);
  console.log(
    `${refund ? "Buyer refund" : "Supplier payment"} verified for ${address}`,
  );
}

await runOrder(false);
await runOrder(true);
