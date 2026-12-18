import { useState, type FormEvent } from "react";
import {
  getAddress,
  isAddress,
  keccak256,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { Details, Hero, Panel } from "./ui";

export type Deployment = {
  title: string;
  quantity: number;
  specificationHash: Hex;
  suppliers: Address[];
  arbiter: Address;
  terms: {
    commitDeadline: bigint;
    revealDeadline: bigint;
    fundingDeadline: bigint;
    deliveryDuration: bigint;
    reviewDuration: bigint;
    arbitrationDuration: bigint;
  };
};

const day = 86_400n;
const maxSpecSize = 10 * 1024 * 1024;

function addressFrom(value: string) {
  if (!isAddress(value))
    throw new Error("Enter valid Ethereum addresses for all participants.");
  const address = getAddress(value);
  if (address === zeroAddress)
    throw new Error("Participant wallets must have a nonzero address.");
  return address;
}

export function CreateTender({
  account,
  walletReady,
  busy,
  onBack,
  onReview,
}: {
  account?: Address;
  walletReady: boolean;
  busy: boolean;
  onBack: () => void;
  onReview: (deployment: Deployment) => void;
}) {
  const [error, setError] = useState("");
  const [preparing, setPreparing] = useState(false);

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!walletReady || !account || preparing) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const deadline = (name: string) => {
      const milliseconds = Date.parse(`${value(name)}:00+05:30`);
      if (!Number.isFinite(milliseconds))
        throw new Error("Enter all three deadlines.");
      return BigInt(milliseconds / 1000);
    };

    setError("");
    setPreparing(true);
    try {
      const title = value("title");
      const quantity = Number(value("quantity"));
      if (!title || !Number.isSafeInteger(quantity) || quantity < 1)
        throw new Error("Enter a name and positive quantity.");
      const specification = fields.get("specification");
      if (
        !(specification instanceof File) ||
        !specification.size ||
        specification.size > maxSpecSize
      ) {
        throw new Error("Choose a specification file up to 10 MB.");
      }

      const suppliers = value("suppliers")
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(addressFrom);
      if (suppliers.length < 1 || suppliers.length > 50)
        throw new Error("Invite between 1 and 50 supplier wallets.");
      const arbiter = addressFrom(value("arbiter"));
      if (
        new Set(
          [account, arbiter, ...suppliers].map((address) =>
            address.toLowerCase(),
          ),
        ).size !==
        suppliers.length + 2
      ) {
        throw new Error(
          "Use a distinct wallet for the buyer, each supplier, and the arbiter.",
        );
      }

      const commitDeadline = deadline("commitDeadline");
      const revealDeadline = deadline("revealDeadline");
      const fundingDeadline = deadline("fundingDeadline");
      if (
        commitDeadline >= revealDeadline ||
        revealDeadline >= fundingDeadline
      ) {
        throw new Error(
          "Commit, reveal, and funding deadlines must be in that order.",
        );
      }
      const specificationHash = keccak256(
        new Uint8Array(await specification.arrayBuffer()),
      );
      onReview({
        title,
        quantity,
        specificationHash,
        suppliers,
        arbiter,
        terms: {
          commitDeadline,
          revealDeadline,
          fundingDeadline,
          deliveryDuration: 3n * day,
          reviewDuration: 2n * day,
          arbitrationDuration: 7n * day,
        },
      });
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The tender terms are invalid.",
      );
    } finally {
      setPreparing(false);
    }
  }

  return (
    <>
      <div className="crumb">
        <a href="#tenders">Tenders</a>
        <span aria-hidden="true">/</span>New tender
      </div>
      <Hero
        title="Create a tender"
        description="Set the order terms, supplier wallets and deadlines."
      />
      {!walletReady && (
        <p className="notice warning spacer">
          Connect your buyer wallet on the local test network to deploy.
        </p>
      )}
      {error && (
        <p className="notice warning spacer" role="alert">
          {error}
        </p>
      )}
      <form className="grid spacer" onSubmit={review}>
        <div className="stack">
          <Panel title="Order specification">
            <div className="form-grid">
              <label className="field wide">
                Tender name
                <input
                  name="title"
                  placeholder="Society jersey order"
                  maxLength={120}
                  required
                />
              </label>
              <label className="field">
                Quantity
                <input
                  name="quantity"
                  type="number"
                  min="1"
                  step="1"
                  required
                />
              </label>
              <label className="field">
                Specification file
                <input
                  name="specification"
                  type="file"
                  accept=".pdf,.txt,.md"
                  required
                />
                <span className="hint">
                  The contract records the file hash.
                </span>
              </label>
            </div>
          </Panel>
          <Panel title="Invite suppliers">
            <div className="form-grid">
              <label className="field wide">
                Supplier wallet addresses
                <textarea
                  name="suppliers"
                  rows={4}
                  placeholder={"0x…\n0x…\n0x…"}
                  required
                />
                <span className="hint">
                  One address per line, up to 50 wallets.
                </span>
              </label>
            </div>
          </Panel>
          <div className="actions end">
            <button type="button" className="btn" onClick={onBack}>
              Back to tenders
            </button>
            <button
              type="submit"
              className="btn primary"
              disabled={!walletReady || busy || preparing}
            >
              Review deployment
            </button>
          </div>
        </div>
        <div className="stack">
          <Panel title="Deadlines" detail="Sri Lanka time">
            <div className="form-grid">
              <label className="field wide">
                Commit closes
                <input name="commitDeadline" type="datetime-local" required />
              </label>
              <label className="field wide">
                Reveal closes
                <input name="revealDeadline" type="datetime-local" required />
              </label>
              <label className="field wide">
                Funding closes
                <input name="fundingDeadline" type="datetime-local" required />
              </label>
            </div>
          </Panel>
          <Panel title="Dispute arbiter">
            <label className="field">
              Arbiter wallet
              <input name="arbiter" placeholder="0x…" required />
            </label>
            <div className="spacer">
              <Details
                rows={[
                  ["Delivery window", "3 days after funding"],
                  ["Review window", "2 days after delivery"],
                  ["Arbitration window", "7 days after dispute"],
                ]}
              />
            </div>
          </Panel>
        </div>
      </form>
    </>
  );
}
