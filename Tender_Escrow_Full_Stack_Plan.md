# Sealed-Bid Procurement Escrow
## Full-stack implementation plan

The MVP lets a campus society create a tender, invite supplier wallets, receive sealed quotes, award the lowest valid bid, and settle the delivery through escrow. The jersey order uses three suppliers and test ETH. Each tender gets its own contract. A buyer can manage several tenders from the same web workspace.

## Screen drafts

Open **Tender_Escrow_UI_Draft.html** to try the views. The draft switches between sample buyer, supplier, and arbiter wallets and simulates actions with demo data.

| Screen | Main job | Implementation states |
| --- | --- | --- |
| Tender register | Find tenders linked to the connected wallet and see which need action. | Disconnected, loading, empty, active, settled, and chain activity syncing. |
| Create tender | Upload the specification, enter supplier and arbiter wallets, set deadlines, and deploy. | Incomplete fields, draft saved, wallet sign-in, review terms, wrong network, wallet rejected, deployment pending, and published. |
| Buyer workspace | Review valid bids after the reveal window, finalize the award, fund the exact amount, and review delivery. | Award ready, awaiting funding, funded, delivery submitted, dispute active, and settlement credited. |
| Seal quote | Enter a total in ETH, save a private backup, and sign the commitment. | Ineligible wallet, deadline closed, backup saved, wallet pending, and commitment confirmed. |
| Reveal quote | Import the backup and preview the public amount before signing the reveal. | Missing file, mismatched backup, reveal too early, ready, and reveal confirmed. |
| Dispute workspace | Read evidence, check the decision deadline, and choose supplier credit or buyer refund. | Evidence unavailable, adjudication open, decision pending, and buyer or supplier credited. |

The buyer workspace also provides the delivery and settlement panels for eligible wallets. Those panels cover recording delivery, uploading evidence, triggering an eligible timeout, and withdrawing a credit. Visitors can inspect public on-chain data by tender contract address while workspace documents require wallet sign-in.

### Visual design

| Token | Value | Use |
| --- | --- | --- |
| Canvas | #F5F6F1 | Workspace background |
| Surface | #FFFFFF | Forms, tables, and document panels |
| Ink | #18251F | Headings and primary text |
| Muted | #526159 | Secondary text and metadata |
| Pine | #163C30 | Payment summary and brand |
| Action | #256049 | Primary controls and active progress |
| Border | #DCE4DA | Dividers and panel edges |
| Amber | #80501F on #F8EDDB | Pending action and private-backup notices |

Use compact tables, a clear deadline timeline, tabular amounts, and one prominent action per phase. Use text alongside status colors. On mobile, stack the payment panel and tender details, keep primary actions in the content flow, and let dense tables scroll inside their panels. The prototype uses a system sans with Inter when present and monospace for addresses and identifiers.

## Architecture

Use Next.js with TypeScript for the web app and API, wagmi with viem for wallet interactions, PostgreSQL with Drizzle for app data, a private S3-compatible bucket for documents, and a small TypeScript worker for event indexing. Use local Docker Compose for the database and object storage and a local Hardhat network for the full demo. Add a Sepolia demo after local verification.

~~~mermaid
flowchart TD
    Browser["Next.js browser app"] -->|Wallet signs| RPC["Ethereum RPC"]
    Browser -->|Wallet session and files| API["Next.js API"]
    API -->|Verify tender and role| RPC
    API --> DB[("PostgreSQL")]
    API --> Storage[("Private object storage")]
    Worker["Event indexer"] -->|Read confirmed logs| RPC
    Worker -->|Project activity| DB
~~~

| Owner | Data or responsibility |
| --- | --- |
| TenderEscrow contract | Buyer, invited suppliers, arbiter, deadlines, specification hash, commitments, reveals, award, deposited amount, credits, and withdrawal events. |
| Browser and connected wallet | Quote and secret before reveal, transaction signatures, and backup export and import. |
| API and PostgreSQL | Tender drafts, titles and display labels, wallet sessions, verified contract registrations, document grants, event projections, and index checkpoints. |
| Private bucket | Specification files, delivery notes, and dispute evidence. The database records each object's owner, purpose, hash, and tender. |

Connected wallets authorize deployments, bids, payments, and withdrawals. The API checks document access using verified wallet roles, and the worker uses read-only RPC access. On-chain state governs available actions and escrow balances. Database projections support searches, activity history, and workspace lists.

## Contract and application boundaries

Keep one TenderEscrow deployment per tender. Commit and reveal stay separate, awards use the lowest valid reveal, and equal bids use commitment order. Only the buyer funds escrow. The order goes through delivery review or dispute resolution before a credit can be withdrawn. Keep the prototype rules from the contract plan, including a buyer refund when an arbitration deadline expires. Expose view functions for the current phase and deadlines, invite membership, the connected bidder’s commitment, the winning quote, and withdrawal credit. Chain deadlines are authoritative. The interface shows both the selected time zone and a time left estimate, then checks the latest block timestamp before submitting time-sensitive actions.

### Publish a tender

1. Buyer signs in with their wallet and saves a private draft. The API stores the specification and returns its content hash.
2. The frontend shows the contract terms, then the buyer wallet deploys TenderEscrow from the compiled artifact. Real deployment uses the agreed terms and invite list.
3. The app sends the deployment transaction hash to the API. Verify a successful receipt on the configured chain, a direct deployment from the buyer, and transaction input matching the pinned deployment bytecode and draft constructor arguments. Read the new contract to confirm the buyer, deadlines, specification hash, arbiter, and invites.
4. Register the address and deployment block idempotently, then queue the indexer from that block. Keep a recoverable pending deployment in the draft so wallet retries and API timeouts do not duplicate tenders in the register.

### Seal and reveal a quote

The buyer's draft holds the order terms. The supplier's browser holds the private quote. Generate a fresh cryptographic salt in the browser, build the commitment from the chain ID, contract, supplier, amount in wei, and salt, and download a versioned JSON backup before enabling the commit action. The app sends the commitment hash with the wallet transaction. The indexer reads the public commitment transaction while the amount and salt stay in the supplier’s browser and downloaded backup.

During reveal, validate the recovered backup against the connected wallet, chain ID, tender address, and exact on-chain commitment. Preview the amount, simulate the reveal, ask for the wallet signature, and update the UI after the receipt. A supplier who loses the backup needs their original amount and salt to reconstruct it.

### Handle payments and documents

Before a write, check chain and wallet, simulate supported contract calls, and present a review with the exact amount and beneficiary. Show distinct states for awaiting signature, pending on-chain, confirmed, and failed. After a receipt, refresh the live contract read and let the indexer update the activity history.

Use wallet sign-in for private documents. The server issues a short-lived, single-use challenge bound to the origin and chain, verifies the signed message, and establishes an HttpOnly session. Check membership on the server when issuing short-lived upload or download URLs. The buyer and invited suppliers can access the specification. The buyer, awarded supplier, and assigned arbiter can access delivery and dispute evidence. Verify file hashes against the corresponding contract terms or recorded evidence hashes. Public chain views can show the hashes and transaction records. The underlying files stay private.

## API and storage

| Route | Purpose |
| --- | --- |
| POST /api/auth/nonce and POST /api/auth/verify | Start and verify wallet sign-in. |
| POST /api/auth/logout | End the wallet session. |
| GET /api/tenders | Return the signed-in wallet's tenders and outstanding actions. |
| POST /api/tender-drafts and PATCH /api/tender-drafts/:id | Save draft metadata, parties, time zone, and terms before deployment. |
| POST /api/tenders/register | Verify the deployment and register it once. |
| GET /api/tenders/:id and GET /api/tenders/:id/activity | Read workspace metadata and confirmed event history. |
| POST /api/documents/upload, POST /api/documents/:id/complete, and GET /api/documents/:id/download | Authorize a private file transfer, verify the stored object, and grant a short-lived download. |

Use tables for wallet nonces and sessions, tender drafts, registered tenders, documents, indexed events, and index checkpoints. Identify a tender by chain ID and contract address. Identify confirmed logs by chain ID, transaction hash, and log index, and persist block hash for reconciliation. Validate the object size and type and compute its content hash when completing an upload. Treat uploaded documents as private data and serve them as attachments.

The indexer polls in bounded block ranges, applies a configurable confirmation depth, and commits each batch and cursor in one database transaction. On restart it resumes the last committed checkpoint. If checkpoint hashes change, roll back the affected projection to the last matching checkpoint and replay canonical logs. The indexer can catch up independently of a wallet transaction, so the interface distinguishes a confirmed payment from delayed activity history.

## Implement and verify

| Milestone | Deliverable | Acceptance check |
| --- | --- | --- |
| 1. Contract baseline | Solidity contract, Hardhat tests and the local three-supplier demo fixture. | Commit and reveal boundaries, tie-breaks, funding, delivery, disputes, and withdrawals pass on the local chain. |
| 2. Web shell and wallet | Responsive screens, wallet switching, chain validation, and session authentication. | Buyer, invited supplier, and arbiter can reach the correct actions. Invalid or replayed sign-in messages fail. |
| 3. Drafts, files, and publication | Draft CRUD, object storage, wallet deployment, API registration, and tender register. | A buyer can publish a tender with a verified specification. An unrelated wallet cannot fetch private documents. Registration retries produce one record. |
| 4. Wallet workflow and event history | Bid backups, reveals, funding, delivery, dispute, withdrawal, and indexer. | A bid sealed in one browser can be revealed from its backup in another. Local end-to-end tests cover successful delivery and a dispute refund. |
| 5. ChainOps and demo | Separate contract and app build pipelines, a repeatable demo, and documentation. | ChainOps reports the correct SHA, compile artifact, and test results. The app build and end-to-end run start from clean services. |

Keep the Hardhat package and lockfile at the repository root so ChainOps can run npm ci, npx hardhat compile, and npx hardhat test using its existing settings. Put the application and indexer in apps/web with a separate lockfile and process commands. The app build depends on the compiled contract ABI and deployment bytecode, shared through a small generated artifact export that app CI verifies. App CI then runs TypeScript checks, framework build, API integration tests, and the local browser flow. Use Node.js 24, Hardhat 3.24.0, and Solidity 0.8.31 for the initial ChainOps compatibility target.

In the demo, create the jersey tender, seal and reveal 0.10, 0.08, and 0.09 test ETH, fund 0.08 ETH, and show a supplier withdrawal after delivery acceptance. Run a second fixture with a dispute refund. Show the ChainOps baseline, push a test-only commit with an intentionally wrong award assertion, and revert the commit after confirming the failure log.

Implementation references. [Next.js Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers) · [Sign-In with Ethereum](https://eips.ethereum.org/EIPS/eip-4361) · [Viem transaction simulation](https://viem.sh/docs/contract/simulateContract) · [ChainOps Hardhat fixture](https://github.com/intelli-collective/ChainOps/tree/main/apps/api/test/fixtures/chainvault)
