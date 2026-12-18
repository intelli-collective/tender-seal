import { expect, test, type Browser } from "@playwright/test";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

const rpcUrl = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const origin = process.env.APP_ORIGIN ?? "http://localhost:3000";
const chain = createPublicClient({ chain: hardhat, transport: http(rpcUrl) });
const mining = createTestClient({
  mode: "hardhat",
  chain: hardhat,
  transport: http(rpcUrl),
});
const wallet = createWalletClient({ chain: hardhat, transport: http(rpcUrl) });
const mnemonic = "test test test test test test test test test test test junk";

async function actor(
  browser: Browser,
  index: number,
  path = "/",
  mobile = false,
) {
  const context = await browser.newContext({
    baseURL: origin,
    viewport: mobile ? { width: 390, height: 844 } : undefined,
  });
  const account = mnemonicToAccount(mnemonic, { addressIndex: index });
  await context.exposeBinding(
    "walletRpc",
    async (_source, method: string, params: unknown[] = []) => {
      if (method === "personal_sign")
        return account.signMessage({ message: { raw: params[0] as Hex } });
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const body = await response.json();
      if (body.error) throw new Error(body.error.message);
      return body.result;
    },
  );
  await context.addInitScript((address) => {
    Object.defineProperty(window, "ethereum", {
      value: {
        isMetaMask: true,
        on() {},
        removeListener() {},
        async request({
          method,
          params = [],
        }: {
          method: string;
          params?: unknown[];
        }) {
          if (method === "eth_requestAccounts" || method === "eth_accounts")
            return [address];
          const mocked = window as unknown as {
            walletRpc: (method: string, params: unknown[]) => Promise<unknown>;
          };
          return mocked.walletRpc(method, params);
        },
      },
    });
  }, account.address);
  const page = await context.newPage();
  await page.goto(path);
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toHaveCount(0);
  return { page, context };
}

const confirm = async (
  page: Awaited<ReturnType<typeof actor>>["page"],
  name: string,
) => {
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Confirm in wallet" }).click();
  await expect(page.getByRole("status")).toHaveText("Transaction confirmed.");
};

async function warp(timestamp: number) {
  await mining.setNextBlockTimestamp({ timestamp: BigInt(timestamp) });
  await mining.mine({ blocks: 1 });
}

for (const refund of [false, true]) {
  test(
    refund
      ? "arbiter refunds a disputed delivery"
      : "supplier opens a cross-browser quote backup and withdraws payment",
    async ({ browser }, info) => {
      const buyer = await actor(browser, 0);
      const [, arbiter, ...suppliers] = (await wallet.getAddresses()).slice(
        0,
        5,
      );
      const base =
        Math.ceil(Number((await chain.getBlock()).timestamp) / 60) * 60;
      const localTime = (seconds: number) =>
        new Date((base + seconds + 19_800) * 1000).toISOString().slice(0, 16);
      const title = refund ? "Disputed jersey order" : "Accepted jersey order";

      const { page } = buyer;
      await page.getByRole("link", { name: "New tender" }).click();
      await page.getByLabel("Tender name").fill(title);
      await page.getByLabel("Quantity").fill("30");
      await page.getByLabel("Specification file").setInputFiles({
        name: "jerseys.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("30 jerseys"),
      });
      await page
        .getByLabel("Supplier wallet addresses")
        .fill(suppliers.join("\n"));
      await page.getByLabel("Arbiter wallet").fill(arbiter);
      await page.getByLabel("Commit closes").fill(localTime(600));
      await page.getByLabel("Reveal closes").fill(localTime(1_200));
      await page.getByLabel("Funding closes").fill(localTime(1_800));
      await confirm(page, "Review deployment");
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      const path = new URL(page.url()).hash;

      const supplier = await actor(browser, 3, path, true);
      await expect(
        supplier.page.getByRole("heading", { name: title }),
      ).toBeVisible();
      await expect(supplier.page.getByText("jerseys.txt")).toBeVisible();
      expect(
        await supplier.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBeTruthy();
      await supplier.page.getByLabel("Quote amount").fill("0.08");
      const downloadPending = supplier.page.waitForEvent("download");
      await supplier.page
        .getByRole("button", { name: "Download backup" })
        .click();
      const backup = info.outputPath("supplier-backup.json");
      await (await downloadPending).saveAs(backup);
      await confirm(supplier.page, "Submit sealed quote");
      await supplier.context.close();

      await warp(base + 600);
      const restored = await actor(browser, 3, path);
      await restored.page.getByLabel("Backup file").setInputFiles(backup);
      await expect(
        restored.page.getByText("Backup matched • 0.08 ETH"),
      ).toBeVisible();
      await confirm(restored.page, "Review reveal");

      await warp(base + 1_200);
      await confirm(page, "Finalize award");
      await confirm(page, "Review funding");
      await restored.page.getByLabel("Delivery note").setInputFiles({
        name: "delivery.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Delivery note for 30 jerseys."),
      });
      await confirm(restored.page, "Record delivery");

      if (refund) {
        await page.getByLabel("Dispute evidence").setInputFiles({
          name: "dispute.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Received fewer than 30 jerseys."),
        });
        await confirm(page, "Open a dispute");
        const judge = await actor(browser, 1, path);
        await expect(judge.page.getByText("dispute.txt")).toBeVisible();
        await expect(judge.page.getByText("delivery.txt")).toBeVisible();
        await expect(judge.page.getByText("jerseys.txt")).toHaveCount(0);
        await confirm(judge.page, "Refund 0.08 ETH to buyer");
        await confirm(page, "Withdraw credit");
        await judge.context.close();
      } else {
        await expect(page.getByText("delivery.txt")).toBeVisible();
        await confirm(page, "Accept delivery");
        await confirm(restored.page, "Withdraw credit");
      }

      await expect(
        page.getByText("Credit withdrawn", { exact: false }),
      ).toBeVisible({ timeout: 20_000 });
      await restored.context.close();
      await buyer.context.close();
    },
  );
}
