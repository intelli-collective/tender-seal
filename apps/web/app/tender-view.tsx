import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import {
  encodeFunctionData,
  formatEther,
  isAddressEqual,
  parseEther,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import { uploadDocument } from "../lib/api";
import { TenderActivity, TenderDocuments } from "./tender-panels";
import { tenderChain } from "../lib/network";
import { tenderAbi } from "../generated/tender-escrow";
import {
  commitmentFor,
  dateTime,
  outcomes,
  prepareBackup,
  restoreBackup,
  rpc,
  shortAddress,
  stages,
  type BidBackup,
  type Tender,
} from "./escrow";
import { Details, Hero, Panel, Progress } from "./ui";

type Action =
  | {
      functionName: "commitBid" | "recordDelivery" | "openDispute";
      args: readonly [Hex];
    }
  | { functionName: "revealBid"; args: readonly [bigint, Hex] }
  | { functionName: "resolveDispute"; args: readonly [boolean] }
  | {
      functionName:
        "finalizeAward" | "acceptDelivery" | "settleExpired" | "withdraw";
      args: readonly [];
    }
  | { functionName: "fund"; args: readonly []; value: bigint };

function downloadBackup(backup: BidBackup) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `tender-seal-${backup.tender}-${backup.supplier}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function TenderView({
  tender,
  title,
  quantity,
  account,
  canWrite,
  onReview,
  getSigner,
  onStatus,
  signedIn,
}: {
  tender: Tender;
  title: string;
  quantity?: number;
  account: Address;
  canWrite: boolean;
  onReview: (review: {
    title: string;
    copy: string;
    execute: () => Promise<void>;
  }) => void;
  getSigner: () => Promise<{
    account: Address;
    wallet: {
      sendTransaction: (transaction: {
        account: Address;
        to: Address;
        data: Hex;
        value?: bigint;
        chain: typeof tenderChain;
      }) => Promise<Hex>;
    };
  }>;
  onStatus: (message: string) => void;
  signedIn: boolean;
}) {
  const [quote, setQuote] = useState("");
  const [backup, setBackup] = useState<BidBackup>();
  const [restored, setRestored] = useState<BidBackup>();
  const [evidence, setEvidence] = useState<Hex>();
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const evidenceRequest = useRef(0);
  const backupRequest = useRef(0);
  const {
    address,
    stage,
    buyer,
    arbiter,
    winner,
    winningAmount,
    escrowHeld,
    credit,
    deadline,
    timestamp,
  } = tender;
  const bid = tender.bids.find((entry) =>
    isAddressEqual(entry.supplier, account),
  );
  const buyerConnected = isAddressEqual(buyer, account);
  const winnerConnected =
    winner !== zeroAddress && isAddressEqual(winner, account);
  const arbiterConnected = isAddressEqual(arbiter, account);
  const expired = deadline !== undefined && timestamp >= deadline;
  const amount = formatEther(winningAmount);
  const status = outcomes[tender.outcome] || stages[stage];
  const role = buyerConnected
    ? "Buyer"
    : arbiterConnected
      ? "Arbiter"
      : winnerConnected
        ? "Awarded supplier"
        : bid
          ? "Invited supplier"
          : "Public view";
  const validBids = tender.bids
    .filter((entry) => entry.amount > 0n)
    .sort((a, b) =>
      a.amount === b.amount
        ? a.order < b.order
          ? -1
          : 1
        : a.amount < b.amount
          ? -1
          : 1,
    );

  function review(title: string, copy: string, action: Action) {
    onReview({
      title,
      copy,
      execute: async () => {
        const { wallet, account: signer } = await getSigner();
        const data = encodeFunctionData({ abi: tenderAbi, ...action });
        const transaction = {
          to: address,
          account: signer,
          data,
          value: "value" in action ? action.value : undefined,
        };
        await rpc.call(transaction);
        onStatus("Awaiting wallet signature…");
        const hash = await wallet.sendTransaction({
          ...transaction,
          chain: tenderChain,
        });
        onStatus(`Transaction pending • ${shortAddress(hash)}`);
        const receipt = await rpc.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success")
          throw new Error("The transaction reverted.");
      },
    });
  }

  function saveBackup() {
    setError("");
    try {
      const value = quote.trim();
      if (!/^\d+(\.\d{1,18})?$/.test(value))
        throw new Error("Enter ETH with no more than 18 decimal places.");
      const wei = parseEther(value);
      if (wei <= 0n || wei >= 2n ** 256n)
        throw new Error(
          "Enter a positive quote within the supported amount range.",
        );
      const prepared = backup ?? prepareBackup(address, account, wei);
      downloadBackup(prepared);
      setBackup(prepared);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not prepare the backup.",
      );
    }
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const request = ++backupRequest.current;
    const file = event.target.files?.[0];
    setRestored(undefined);
    setError("");
    if (!file || !bid) return;
    try {
      if (file.size > 4096)
        throw new Error(
          "Choose the JSON backup downloaded when you sealed your quote.",
        );
      const restoredBackup = restoreBackup(
        await file.text(),
        address,
        account,
        bid.commitment,
      );
      if (request === backupRequest.current) setRestored(restoredBackup);
    } catch (failure) {
      if (request === backupRequest.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not read the backup.",
        );
    }
  }

  async function hashEvidence(event: ChangeEvent<HTMLInputElement>) {
    const request = ++evidenceRequest.current;
    const file = event.target.files?.[0];
    setEvidence(undefined);
    setError("");
    if (!file) return;
    if (!file.size || file.size > 10 * 1024 * 1024) {
      setError("Choose an evidence file between 1 byte and 10 MB.");
      return;
    }
    setUploading(true);
    try {
      const { digest } = await uploadDocument(file, {
        purpose: stage === 4 ? "delivery" : "dispute",
        tenderAddress: address,
      });
      if (request === evidenceRequest.current) setEvidence(digest);
    } catch (failure) {
      if (request === evidenceRequest.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not upload the evidence.",
        );
    } finally {
      if (request === evidenceRequest.current) setUploading(false);
    }
  }

  return (
    <>
      <div className="crumb">
        <a href="#tenders">Tenders</a>
        <span aria-hidden="true">/</span>
        <span className="mono">{shortAddress(address)}</span>
      </div>
      <Hero
        title={title}
        description={`${role} · ${quantity ? `${quantity} units · ` : ""}${tenderChain.name}`}
        status={status}
      />
      <Progress stage={stage} />
      {error && (
        <p className="notice warning" role="alert">
          {error}
        </p>
      )}
      <div className="grid award-layout">
        <div className="stack">
          {stage === 0 && (
            <Panel title={bid ? "Seal your quote" : "Supplier commitments"}>
              {bid && bid.order === 0n ? (
                <>
                  <label className="field">
                    Quote amount
                    <span className="input-unit">
                      <input
                        value={quote}
                        onChange={(event) => {
                          setQuote(event.target.value);
                          setBackup(undefined);
                        }}
                        inputMode="decimal"
                        placeholder="0.080"
                        disabled={!canWrite}
                      />
                      <span className="unit">ETH</span>
                    </span>
                  </label>
                  <div className="notice warning spacer">
                    <strong>Save your reveal backup</strong>
                    <span>
                      Keep this file private. You’ll need its quote and secret
                      during the reveal window.
                    </span>
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={saveBackup}
                      disabled={!canWrite}
                    >
                      Download backup
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!canWrite || !backup}
                      onClick={() =>
                        backup &&
                        review(
                          "Submit sealed quote",
                          "Sign the quote commitment. Your amount becomes public when you reveal it.",
                          {
                            functionName: "commitBid",
                            args: [commitmentFor(backup)],
                          },
                        )
                      }
                    >
                      Submit sealed quote
                    </button>
                  </div>
                </>
              ) : (
                <p className="hint">
                  {bid
                    ? "Your commitment is confirmed. Keep the backup for reveal."
                    : "Only invited supplier wallets can submit commitments."}
                </p>
              )}
              <p className="hint spacer">
                {tender.bids.filter((entry) => entry.order > 0n).length} of{" "}
                {tender.bids.length} suppliers committed
              </p>
            </Panel>
          )}
          {stage === 1 && (
            <Panel title="Reveal your quote">
              {bid && bid.order > 0n && bid.amount === 0n ? (
                <>
                  <label className="field">
                    Backup file
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={importBackup}
                    />
                  </label>
                  <div className="notice spacer">
                    {restored
                      ? `Backup matched • ${formatEther(BigInt(restored.amountWei))} ETH`
                      : "Import your backup to match it against your on-chain commitment."}
                  </div>
                  <div className="actions">
                    <button
                      className="btn primary"
                      type="button"
                      disabled={!canWrite || !restored}
                      onClick={() =>
                        restored &&
                        review(
                          "Reveal your quote",
                          `Publish your quote of ${formatEther(BigInt(restored.amountWei))} ETH.`,
                          {
                            functionName: "revealBid",
                            args: [BigInt(restored.amountWei), restored.salt],
                          },
                        )
                      }
                    >
                      Review reveal
                    </button>
                  </div>
                </>
              ) : (
                <p className="hint">
                  {bid && bid.amount > 0n
                    ? `Your quote was revealed at ${formatEther(bid.amount)} ETH.`
                    : "Only wallets with a commitment can reveal a quote."}
                </p>
              )}
            </Panel>
          )}
          {stage >= 2 && (
            <Panel
              title="Revealed quotes"
              detail={`${validBids.length} of ${tender.bids.length} revealed`}
            >
              {validBids.length === 0 ? (
                <p className="hint">No valid quotes were revealed.</p>
              ) : (
                <div className="table-box">
                  <table>
                    <thead>
                      <tr>
                        <th>Supplier</th>
                        <th>Quote</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {validBids.map(({ supplier, amount: value }) => {
                        const awarded = isAddressEqual(supplier, winner);
                        return (
                          <tr
                            key={supplier}
                            className={awarded ? "winner" : undefined}
                          >
                            <td>
                              <code title={supplier}>
                                {shortAddress(supplier)}
                              </code>
                            </td>
                            <td className="amount nowrap">
                              {formatEther(value)} ETH
                            </td>
                            <td>
                              {awarded ? (
                                <span className="pill">Awarded</span>
                              ) : (
                                "Revealed"
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {stage === 2 && (
                <div className="actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!canWrite}
                    onClick={() =>
                      review(
                        "Finalize the award",
                        "Close bidding and record the lowest valid quote while the funding window remains open.",
                        { functionName: "finalizeAward", args: [] },
                      )
                    }
                  >
                    Finalize award
                  </button>
                </div>
              )}
            </Panel>
          )}
          {((stage === 4 && winnerConnected) ||
            (stage === 5 && buyerConnected)) &&
            !expired && (
              <Panel
                title={stage === 4 ? "Record delivery" : "Review delivery"}
              >
                {stage === 5 && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!canWrite}
                    onClick={() =>
                      review(
                        "Accept delivery",
                        `Credit ${amount} ETH to supplier ${shortAddress(winner)}.`,
                        { functionName: "acceptDelivery", args: [] },
                      )
                    }
                  >
                    Accept delivery
                  </button>
                )}
                <label className="field spacer">
                  {stage === 4 ? "Delivery note" : "Dispute evidence"}
                  <input
                    type="file"
                    accept=".pdf,.txt,.md,.png,.jpg,.jpeg"
                    disabled={!signedIn || uploading}
                    onChange={hashEvidence}
                  />
                  <span className="hint">
                    {!signedIn
                      ? "Sign in to upload private evidence."
                      : uploading
                        ? "Uploading and verifying…"
                        : evidence
                          ? "Private evidence verified."
                          : "The file stays private. Its fingerprint is recorded on-chain."}
                  </span>
                </label>
                <div className="actions">
                  <button
                    type="button"
                    className={`btn ${stage === 4 ? "primary" : "danger"}`}
                    disabled={!canWrite || !signedIn || !evidence}
                    onClick={() =>
                      evidence &&
                      review(
                        stage === 4 ? "Record delivery" : "Open a dispute",
                        stage === 4
                          ? "Record the delivery fingerprint and start the buyer’s review window."
                          : `Record the evidence fingerprint and keep ${amount} ETH in escrow for arbitration.`,
                        {
                          functionName:
                            stage === 4 ? "recordDelivery" : "openDispute",
                          args: [evidence],
                        },
                      )
                    }
                  >
                    {stage === 4 ? "Record delivery" : "Open a dispute"}
                  </button>
                </div>
              </Panel>
            )}
          {stage === 6 && (
            <Panel title="Resolve a delivery dispute">
              <p className="hint">
                Decision due {dateTime(tender.deadline!)} Sri Lanka time. An
                expired dispute refunds the buyer.
              </p>
              {arbiterConnected && !expired && (
                <div className="actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!canWrite}
                    onClick={() =>
                      review(
                        "Credit the supplier",
                        `Credit ${amount} ETH to ${shortAddress(winner)}.`,
                        { functionName: "resolveDispute", args: [true] },
                      )
                    }
                  >
                    Award {amount} ETH to supplier
                  </button>
                  <button
                    type="button"
                    className="btn danger"
                    disabled={!canWrite}
                    onClick={() =>
                      review(
                        "Refund the buyer",
                        `Credit ${amount} ETH to ${shortAddress(buyer)}.`,
                        { functionName: "resolveDispute", args: [false] },
                      )
                    }
                  >
                    Refund {amount} ETH to buyer
                  </button>
                </div>
              )}
            </Panel>
          )}
          {stage >= 5 && (
            <Panel title="Evidence fingerprints">
              <Details
                rows={[
                  [
                    "Delivery note",
                    <code key="delivery">
                      {tender.deliveryEvidence === zeroHash
                        ? "—"
                        : tender.deliveryEvidence}
                    </code>,
                  ],
                  [
                    "Dispute evidence",
                    <code key="dispute">
                      {tender.disputeEvidence === zeroHash
                        ? "—"
                        : tender.disputeEvidence}
                    </code>,
                  ],
                ]}
              />
            </Panel>
          )}
          <TenderActivity address={address} head={tender.blockNumber} />
        </div>
        <div className="stack">
          <Panel
            title={
              stage === 3
                ? "Fund the escrow"
                : stage < 3
                  ? "Escrow"
                  : stage === 7
                    ? "Settlement"
                    : "Escrow held"
            }
            className="dark"
          >
            <div className="eth">
              {formatEther(
                stage === 3 || stage === 7 ? winningAmount : escrowHeld,
              )}{" "}
              <span>ETH</span>
            </div>
            <p>{stage === 3 ? "Pay the winning quote in test ETH." : status}</p>
            <Details
              rows={[
                ...(winningAmount > 0n
                  ? [
                      [
                        "Supplier",
                        <code key="winner" title={winner}>
                          {shortAddress(winner)}
                        </code>,
                      ] as [string, ReactNode],
                    ]
                  : []),
                ...(deadline
                  ? [
                      [
                        "Phase deadline",
                        `${dateTime(deadline)}${expired ? " · closed" : ` · ~${(deadline - timestamp + 59n) / 60n} min left`}`,
                      ] as [string, string],
                    ]
                  : []),
                ["Withdrawable credit", `${formatEther(credit)} ETH`],
              ]}
            />
            {stage === 3 && buyerConnected && !expired && (
              <button
                type="button"
                className="btn light full"
                disabled={!canWrite}
                onClick={() =>
                  review(
                    "Fund the escrow",
                    `Deposit exactly ${amount} ETH for supplier ${shortAddress(winner)}.`,
                    { functionName: "fund", args: [], value: winningAmount },
                  )
                }
              >
                Review funding
              </button>
            )}
            {stage >= 3 && stage <= 6 && expired && (
              <button
                type="button"
                className="btn light full"
                disabled={!canWrite}
                onClick={() =>
                  review(
                    "Settle expired phase",
                    stage === 3
                      ? "Close the unpaid tender."
                      : `Credit ${amount} ETH to ${stage === 5 ? `supplier ${shortAddress(winner)}` : `buyer ${shortAddress(buyer)}`}.`,
                    { functionName: "settleExpired", args: [] },
                  )
                }
              >
                Settle expired phase
              </button>
            )}
            {credit > 0n && (
              <button
                type="button"
                className="btn light full"
                disabled={!canWrite}
                onClick={() =>
                  review(
                    "Withdraw credit",
                    `Withdraw ${formatEther(credit)} ETH to ${shortAddress(account)}.`,
                    { functionName: "withdraw", args: [] },
                  )
                }
              >
                Withdraw credit
              </button>
            )}
          </Panel>
          <Panel title="Order details" className="order-details">
            <Details
              rows={[
                ["Contract", <code key="contract">{address}</code>],
                [
                  "Buyer",
                  <code key="buyer" title={buyer}>
                    {shortAddress(buyer)}
                  </code>,
                ],
                [
                  "Arbiter",
                  <code key="arbiter" title={arbiter}>
                    {shortAddress(arbiter)}
                  </code>,
                ],
                ["Invited suppliers", tender.bids.length],
                [
                  "Specification hash",
                  <code key="spec">{tender.specificationHash}</code>,
                ],
              ]}
            />
          </Panel>
          <TenderDocuments
            address={address}
            account={account}
            signedIn={signedIn}
          />
          <Panel title="Bidding deadlines" detail="Sri Lanka time">
            <Details
              rows={[
                ["Commit closes", dateTime(tender.commitDeadline)],
                ["Reveal closes", dateTime(tender.revealDeadline)],
                ["Funding closes", dateTime(tender.fundingDeadline)],
              ]}
            />
          </Panel>
        </div>
      </div>
    </>
  );
}
