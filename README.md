# TenderSeal

TenderSeal is a sealed-bid procurement and escrow dApp designed as a full-stack ChainOps demo. A buyer invites suppliers to quote on an order, funds the winning bid, and settles payment after delivery or a dispute.

**Project status:** The Solidity escrow and wallet-connected Next.js workspace run against a local Hardhat chain with test ETH. The app records document fingerprints on-chain and saves tender names and addresses in the current browser. Wallet sessions, private document storage, a shared tender register, event indexing, and Sepolia remain planned.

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

Wallets sign contract transactions directly. The local application hashes documents in the browser and stores the fingerprints on-chain. Keep the original files for the demo.

## Run locally

Use Node.js 24. Install and test the contract package from the repository root:

```sh
npm ci
npm test
npm run export:contract
npm run chain
```

The contract tests compile with Solidity 0.8.31. In a second terminal start the separate web package:

```sh
cd apps/web
npm ci
npm run dev
```

Visit http://localhost:3000 and connect an injected Ethereum wallet. Configure the wallet for chain ID `31337` at `http://127.0.0.1:8545` and use the funded test accounts shown by Hardhat. Assign distinct accounts to the buyer, the arbiter, and each supplier. The app displays deadlines in Sri Lanka time. Copy a tender's contract address to open it in a different browser. Save each supplier's backup before submitting a commitment.

With the local node running, run `npm run demo` from the repository root to verify two jersey orders. The script advances the local chain clock through the bid windows and verifies both a supplier withdrawal and a dispute refund.

Run `npm --prefix apps/web run typecheck` and `npm --prefix apps/web run build` after exporting the contract artifact to check the web package.

