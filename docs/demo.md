# TenderSeal demo

## Local verification

From the repository root, run:

```sh
npm ci
npx hardhat compile
npx hardhat test
npm run export:contract
npm --prefix apps/web ci
npm --prefix apps/web run build
docker compose up -d --wait
cd apps/web
npx playwright install chromium
cd ../..
bash scripts/test-workspace.sh
```

Run the suite against a fresh Compose project to keep registrations from a previous Hardhat chain separate. Compose accepts `POSTGRES_PORT` and `STORAGE_PORT` for a second local stack. Update `DATABASE_URL` and `S3_ENDPOINT` to match. The test script starts its own Hardhat node, production app, and indexer. Keep ports 3000 and 8545 free for this run. When using other ports, copy `apps/web/.env.example`, set `APP_ORIGIN`, `NEXT_PUBLIC_RPC_URL` and `RPC_URL`, rebuild with the matching public RPC URL, start Docker Compose with that same `APP_ORIGIN` for storage CORS, and pass the absolute path of the copied file as `WORKSPACE_TEST_ENV`. Set `CHROMIUM_PATH` to use an installed Chrome or Chromium.

The API tests exercise concurrent SIWE nonce consumption, request-origin binding, ownership, immutable document fingerprints, deployment verification, concurrent registration retries, and event replay across a Hardhat checkpoint reorganization. The browser suite publishes two tenders, restores a sealed bid from another browser context, and verifies both supplier payment and buyer refund. For the separate three-supplier command-line fixture, start the local chain with `npm run chain` and run `npm run demo` in another terminal.

## Load the HTML draft's example into the app

With the local web server, Hardhat, and Docker services running, seed the workspace from the repository root:

```sh
npm --prefix apps/web run seed:demo
```

The seed creates four society jersey tenders with real contracts, private specifications, and on-chain activity. It waits for short bid windows to close on the local clock and prints direct links to each tender. A repeated run keeps the existing demo contracts and their current state.

| Tender | Wallet | What to try |
| --- | --- | --- |
| Society jersey order | Hardhat account #0 | Review the three revealed bids and fund the 0.08 ETH award. |
| Society jersey order · Open bidding | Hardhat supplier accounts #2–#4 | Save a backup and seal a quote. |
| Society jersey order · Quote reveal | Hardhat supplier accounts #2–#4 | Import the matching sample backup from `apps/web/.demo/`. Files ending in `supplier-1`, `supplier-2`, and `supplier-3` correspond to accounts #2, #3, and #4. |
| Society jersey order · Delivery dispute | Hardhat account #1 | Read the private delivery note and buyer evidence, then decide the dispute. |

Run the indexer to see the seeded events in the activity panels. The seed reads the loopback `APP_ORIGIN` and `RPC_URL` from `apps/web/.env.local`. If the app uses another port, apply the same `APP_ORIGIN` to the web server and seed command and add the origin to the storage CORS setting. Keep the seeded backups local.

## ChainOps

Connect the TenderSeal repository to a ChainOps project and configure the contract pipeline as follows.

| Field | Value |
| --- | --- |
| Working directory | `./` |
| Toolchain | Node.js 24 |
| Install | `npm ci` |
| Build | `npx hardhat compile` |
| Test | `npx hardhat test` |
| Build output | `artifacts/contracts/TenderEscrow.sol/TenderEscrow.json` |

Trigger a manual run for the application commit and compare the Pipeline run's SHA with `git rev-parse HEAD`. Verify the TenderEscrow artifact and the nine passing contract tests in that run. The repository workflow runs contract and web jobs separately. It checks the exported ABI and bytecode against the same checkout SHA and verifies the export's checksum before building the web app.

To demonstrate a test failure in ChainOps, use a dedicated demo branch with a separate push trigger. Change only the expected winning amount in `testLowestQuoteDeliveryAndWithdrawal`, commit the change and push to the demo branch. Confirm the failed assertion and test stage in ChainOps, then revert the demo commit and check the next run.

## Sepolia

Use a fresh database and a private S3 bucket for the demo. In `apps/web/.env.local`, set `NEXT_PUBLIC_TENDER_CHAIN=sepolia`, set `APP_ORIGIN` to the app origin, and set `NEXT_PUBLIC_RPC_URL` to a browser-accessible Sepolia HTTPS RPC endpoint with CORS enabled. Set `RPC_URL` to the server endpoint and `INDEX_CONFIRMATIONS=3`. Configure the private bucket to allow browser PUT requests from the app origin. Keep storage and server RPC credentials in server-side variables. Copy the remaining database and storage settings from `apps/web/.env.example` and use credentials specific to the demo environment.

Export the compiled artifact, run `npm --prefix apps/web run services:setup`, build the app with the Sepolia settings, then start the app and `npm --prefix apps/web run indexer`. Use five distinct wallet addresses on Sepolia (chain ID 11155111). The buyer, all three bidders, and the arbiter need test ETH for the transactions they send. Use the wallet extension to sign.

1. Publish the jersey tender with a specification file. Record the deployment transaction and contract address. Open the register with each participant's wallet to verify access and confirm an unrelated wallet cannot download the specification.
2. Commit quotes of 0.10, 0.08, and 0.09 ETH. Save each backup in its own browser context. Allow enough time for all three commitments and reveals before their respective deadlines.
3. In the reveal window, import each backup and confirm the on-chain amount. Finalize the award after the window closes. Verify the lowest valid bid won, then fund exactly 0.08 ETH.
4. Record a delivery with a private note, accept it with the buyer wallet and withdraw the supplier credit. Record the funding and withdrawal hashes and compare the confirmed activity in the app.
5. Publish a second tender and repeat through delivery. Open a dispute with private evidence, refund the buyer from the arbiter workspace, and withdraw from the buyer wallet. Record the resolution and withdrawal hashes.

ChainOps and Sepolia verification records belong with the demo run. Capture the commit, chain ID, contract and transaction hashes, and the confirmed stage results.
