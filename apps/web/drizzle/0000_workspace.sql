CREATE TABLE wallet_nonces (
  nonce text PRIMARY KEY,
  wallet text NOT NULL,
  message text NOT NULL,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE TABLE wallet_sessions (
  token_hash text PRIMARY KEY,
  wallet text NOT NULL,
  chain_id integer NOT NULL,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE TABLE tender_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id integer NOT NULL,
  owner text NOT NULL,
  terms jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  specification_id uuid,
  deployment_input text,
  deployment_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX tender_drafts_chain_id_owner_index ON tender_drafts(chain_id, owner);
--> statement-breakpoint
CREATE TABLE tenders (
  chain_id integer NOT NULL,
  address text NOT NULL,
  draft_id uuid NOT NULL UNIQUE REFERENCES tender_drafts(id),
  buyer text NOT NULL,
  arbiter text NOT NULL,
  suppliers text[] NOT NULL,
  deployment_hash text NOT NULL,
  deployment_block bigint NOT NULL,
  deployment_block_hash text NOT NULL,
  canonical boolean NOT NULL DEFAULT true,
  PRIMARY KEY (chain_id, address),
  UNIQUE (chain_id, deployment_hash)
);
--> statement-breakpoint
CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id integer NOT NULL,
  owner text NOT NULL,
  draft_id uuid REFERENCES tender_drafts(id),
  draft_revision integer,
  tender_address text,
  purpose text NOT NULL CHECK (purpose IN ('specification', 'delivery', 'dispute')),
  filename text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  digest text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (chain_id, tender_address) REFERENCES tenders(chain_id, address),
  CHECK ((purpose = 'specification' AND draft_id IS NOT NULL AND tender_address IS NULL) OR
    (purpose <> 'specification' AND draft_id IS NULL AND tender_address IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE tender_drafts ADD FOREIGN KEY (specification_id) REFERENCES documents(id);
--> statement-breakpoint
CREATE INDEX documents_chain_id_tender_address_index ON documents(chain_id, tender_address);
--> statement-breakpoint
CREATE INDEX documents_draft_id_index ON documents(draft_id);
--> statement-breakpoint
CREATE TABLE indexed_events (
  chain_id integer NOT NULL,
  address text NOT NULL,
  transaction_hash text NOT NULL,
  log_index integer NOT NULL,
  block_number bigint NOT NULL,
  block_hash text NOT NULL,
  name text NOT NULL,
  arguments jsonb NOT NULL,
  PRIMARY KEY (chain_id, transaction_hash, log_index),
  FOREIGN KEY (chain_id, address) REFERENCES tenders(chain_id, address)
);
--> statement-breakpoint
CREATE INDEX indexed_events_chain_id_address_block_number_index ON indexed_events(chain_id, address, block_number);
--> statement-breakpoint
CREATE TABLE index_checkpoints (
  chain_id integer NOT NULL,
  address text NOT NULL,
  block_number bigint NOT NULL,
  block_hash text NOT NULL,
  PRIMARY KEY (chain_id, address, block_number),
  FOREIGN KEY (chain_id, address) REFERENCES tenders(chain_id, address)
);
