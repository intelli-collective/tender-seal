import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { api, type Activity, type TenderDocument } from "../lib/api";
import { shortAddress } from "./escrow";
import { Panel } from "./ui";

const labels: Record<string, string> = {
  BidCommitted: "Supplier commitment recorded",
  BidRevealed: "Supplier quote revealed",
  AwardFinalized: "Award finalized",
  EscrowFunded: "Escrow funded",
  DeliveryRecorded: "Delivery recorded",
  DisputeOpened: "Buyer opened a dispute",
  Settled: "Settlement credited",
  CreditWithdrawn: "Credit withdrawn",
};

export function TenderActivity({
  address,
  head,
}: {
  address: Address;
  head: bigint;
}) {
  const query = useQuery({
    queryKey: ["activity", address],
    queryFn: () => api<Activity>(`tenders/${address}/activity`),
    refetchInterval: 5_000,
    retry: false,
  });
  const syncing =
    query.data?.indexedThrough == null ||
    BigInt(query.data.indexedThrough) < head;
  return (
    <Panel
      title="Activity"
      detail={query.data && syncing ? "Chain activity syncing" : undefined}
      className="activity-card"
    >
      {query.isLoading ? (
        <p className="hint">Loading confirmed activity…</p>
      ) : query.isError ? (
        <p className="hint">
          Indexed activity is unavailable for this contract.
        </p>
      ) : !query.data?.events.length ? (
        <p className="hint">No confirmed activity yet.</p>
      ) : (
        <ol className="activity">
          {query.data.events.map((event) => (
            <li key={`${event.transactionHash}:${event.logIndex}`}>
              <span>
                {labels[event.name] ?? event.name}{" "}
                <code title={event.transactionHash}>
                  {shortAddress(event.transactionHash)}
                </code>
              </span>
              <time>Block {event.blockNumber}</time>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

export function TenderDocuments({
  address,
  account,
  signedIn,
}: {
  address: Address;
  account: Address;
  signedIn: boolean;
}) {
  const [error, setError] = useState("");
  const documents = useQuery({
    queryKey: ["documents", address, account],
    queryFn: () =>
      api<{ documents: TenderDocument[] }>(`tenders/${address}/documents`),
    enabled: signedIn,
    retry: false,
    refetchInterval: 5_000,
  });

  async function download(id: string) {
    setError("");
    try {
      const result = await api<{ url: string }>(`documents/${id}/download`);
      location.assign(result.url);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not open the document.",
      );
    }
  }

  return (
    <Panel title="Private documents">
      {error && (
        <p className="notice warning" role="alert">
          {error}
        </p>
      )}
      {!signedIn ? (
        <p className="hint">Sign in to see documents you can access.</p>
      ) : documents.isLoading ? (
        <p className="hint">Checking document access…</p>
      ) : !documents.data?.documents.length ? (
        <p className="hint">
          No verified documents are available to this wallet.
        </p>
      ) : (
        documents.data.documents.map((file) => (
          <div className="file" key={file.id}>
            <span className="file-name">{file.filename}</span>
            <button
              className="btn"
              type="button"
              onClick={() => download(file.id)}
            >
              Download
            </button>
          </div>
        ))
      )}
    </Panel>
  );
}
