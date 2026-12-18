# TenderSeal

TenderSeal is a sealed-bid procurement and escrow dApp designed as a full-stack ChainOps demo. A buyer invites suppliers to quote on an order, funds the winning bid, and settles payment after delivery or a dispute.

**Project status:** TenderSeal includes the escrow contract, wallet-connected workspace, wallet sign-in, PostgreSQL-backed drafts and tender registration, private document storage, and a confirmed-event indexer. The local demo uses test ETH.

- [Interface draft](Tender_Escrow_UI_Draft.html)
- [Full-stack implementation plan](Tender_Escrow_Full_Stack_Plan.md)

## How it works

1. **Create a tender.** The buyer sets the order specification, invites supplier wallets, names an arbiter, and sets bidding and funding deadlines.
2. **Seal and reveal quotes.** Suppliers submit commitments and save a private backup. After submissions close, they reveal their quotes using the backup.
3. **Award and fund.** The contract selects the lowest valid quote. The earliest commitment wins a tie. The buyer deposits the winning amount into escrow.
4. **Deliver and settle.** The supplier records delivery. The buyer can accept or dispute it. An arbiter can resolve a disputed order, and the credited party withdraws the funds.

The demo follows a campus society ordering 30 jerseys from three suppliers.

## Stack

| Layer | Technology |
| --- | --- |
| Smart contract | Solidity 0.8.31 and Hardhat 3.24.0 |
| Web app and API | Next.js and TypeScript |
| Wallet connection and sign-in | wagmi, viem, and Sign-In with Ethereum |
| App data and files | PostgreSQL and private S3-compatible storage |
| Tender activity | TypeScript worker that indexes confirmed contract events |

Wallets sign contract transactions directly. Private documents are held in S3-compatible storage, with verified fingerprints recorded on-chain. The app checks live wallet roles before granting access.

## Run locally

Use Node.js 24 and Docker Compose. From the repository root:

```sh
npm ci
npm test
npm run export:contract
docker compose up -d --wait
cp -n apps/web/.env.example apps/web/.env.local
npm --prefix apps/web ci
npm --prefix apps/web run services:setup
npm run chain
```

In separate terminals:

```sh
npm --prefix apps/web run dev
npm --prefix apps/web run indexer
```

Visit http://localhost:3000 and connect an injected Ethereum wallet. Configure the wallet for chain ID `31337` at `http://127.0.0.1:8545` and use distinct funded Hardhat test accounts. The app displays deadlines in Sri Lanka time. Sign in to see your tenders and private documents. Copy a contract address to inspect public state, and save each supplier's private backup before submitting a bid.

Run `npm --prefix apps/web run seed:demo` with the local services running to open the HTML draft’s jersey examples in the app. The [demo runbook](docs/demo.md) covers automated verification, ChainOps pipeline settings, and the Sepolia walkthrough.
