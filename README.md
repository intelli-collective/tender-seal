# TenderSeal

TenderSeal is a sealed-bid procurement and escrow dApp designed as a full-stack ChainOps demo. A buyer invites suppliers to quote on an order, funds the winning bid, and settles payment after delivery or a dispute.

**Project status:** Six UI screens are available as an interactive prototype with simulated transactions. The contract, web app, and backend are planned. The demo uses test ETH.

## How it works

1. **Create a tender.** The buyer sets the order specification, invites supplier wallets, names an arbiter, and sets bidding and funding deadlines.
2. **Seal and reveal quotes.** Suppliers submit commitments and save a private backup. After submissions close, they reveal their quotes using the backup.
3. **Award and fund.** The contract selects the lowest valid quote. The earliest commitment wins a tie. The buyer deposits the winning amount into escrow.
4. **Deliver and settle.** The supplier records delivery. The buyer can accept or dispute it. An arbiter can resolve a disputed order, and the credited party withdraws the funds.

The demo follows a campus society ordering 30 jerseys from three suppliers.

## Planned stack

| Layer | Technology |
| --- | --- |
| Smart contract | Solidity 0.8.31 and Hardhat 3.24.0 |
| Web app and API | Next.js and TypeScript |
| Wallet connection and sign-in | wagmi, viem, and Sign-In with Ethereum |
| App data and files | PostgreSQL and private S3-compatible storage |
| Tender activity | TypeScript worker that indexes confirmed contract events |

Wallets sign contract transactions directly. Order documents and dispute evidence stay in private storage, with document hashes recorded on-chain.

