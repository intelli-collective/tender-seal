import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import type { Address, Hash, Hex } from "viem";

export type DraftTerms = {
  title: string;
  quantity: number;
  arbiter: Address;
  suppliers: Address[];
  timeZone: "Asia/Colombo";
  commitDeadline: number;
  revealDeadline: number;
  fundingDeadline: number;
  deliveryDuration: number;
  reviewDuration: number;
  arbitrationDuration: number;
};

const datetime = (name: string) => timestamp(name, { withTimezone: true });
const height = (name: string) => bigint(name, { mode: "bigint" });

export const nonces = pgTable("wallet_nonces", {
  nonce: text("nonce").primaryKey(),
  wallet: text("wallet").$type<Address>().notNull(),
  message: text("message").notNull(),
  expiresAt: datetime("expires_at").notNull(),
});

export const sessions = pgTable("wallet_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  wallet: text("wallet").$type<Address>().notNull(),
  chainId: integer("chain_id").notNull(),
  expiresAt: datetime("expires_at").notNull(),
});

export const drafts = pgTable(
  "tender_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chainId: integer("chain_id").notNull(),
    owner: text("owner").$type<Address>().notNull(),
    terms: jsonb("terms").$type<DraftTerms>().notNull(),
    revision: integer("revision").notNull().default(0),
    specificationId: uuid("specification_id"),
    deploymentInput: text("deployment_input").$type<Hex>(),
    deploymentHash: text("deployment_hash").$type<Hash>(),
    createdAt: datetime("created_at").notNull().defaultNow(),
    updatedAt: datetime("updated_at").notNull().defaultNow(),
    archivedAt: datetime("archived_at"),
  },
  (t) => [index().on(t.chainId, t.owner)],
);

export const tenders = pgTable(
  "tenders",
  {
    chainId: integer("chain_id").notNull(),
    address: text("address").$type<Address>().notNull(),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => drafts.id)
      .unique(),
    buyer: text("buyer").$type<Address>().notNull(),
    arbiter: text("arbiter").$type<Address>().notNull(),
    suppliers: text("suppliers").$type<Address>().array().notNull(),
    deploymentHash: text("deployment_hash").$type<Hash>().notNull(),
    deploymentBlock: height("deployment_block").notNull(),
    deploymentBlockHash: text("deployment_block_hash").$type<Hash>().notNull(),
    canonical: boolean("canonical").notNull().default(true),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.address] }),
    unique().on(t.chainId, t.deploymentHash),
  ],
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chainId: integer("chain_id").notNull(),
    owner: text("owner").$type<Address>().notNull(),
    draftId: uuid("draft_id").references(() => drafts.id),
    draftRevision: integer("draft_revision"),
    tenderAddress: text("tender_address").$type<Address>(),
    purpose: text("purpose", {
      enum: ["specification", "delivery", "dispute"],
    }).notNull(),
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    digest: text("digest").$type<Hex>(),
    createdAt: datetime("created_at").notNull().defaultNow(),
  },
  (t) => [index().on(t.chainId, t.tenderAddress), index().on(t.draftId)],
);

export const events = pgTable(
  "indexed_events",
  {
    chainId: integer("chain_id").notNull(),
    address: text("address").$type<Address>().notNull(),
    transactionHash: text("transaction_hash").$type<Hash>().notNull(),
    logIndex: integer("log_index").notNull(),
    blockNumber: height("block_number").notNull(),
    blockHash: text("block_hash").$type<Hash>().notNull(),
    name: text("name").notNull(),
    arguments: jsonb("arguments").$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.transactionHash, t.logIndex] }),
    index().on(t.chainId, t.address, t.blockNumber),
  ],
);

export const checkpoints = pgTable(
  "index_checkpoints",
  {
    chainId: integer("chain_id").notNull(),
    address: text("address").$type<Address>().notNull(),
    blockNumber: height("block_number").notNull(),
    blockHash: text("block_hash").$type<Hash>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.chainId, t.address, t.blockNumber] })],
);
