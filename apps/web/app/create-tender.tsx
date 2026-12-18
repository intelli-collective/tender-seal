import { useState, type FormEvent } from "react";
import { isAddress, zeroAddress, type Address, type Hash } from "viem";
import { api, pendingHash, uploadDocument, type DraftRecord } from "../lib/api";
import type { DraftTerms } from "../server/schema";
import { Details, Hero, Panel } from "./ui";

const day = 86_400;
const maximumSize = 10 * 1024 * 1024;

function addressFrom(value: string) {
  if (!isAddress(value) || value.toLowerCase() === zeroAddress) {
    throw new Error(
      "Enter valid, nonzero Ethereum addresses for all participants.",
    );
  }
  return value.toLowerCase() as Address;
}

function colomboInput(timestamp?: number) {
  return timestamp
    ? new Date((timestamp + 19_800) * 1000).toISOString().slice(0, 16)
    : "";
}

export function CreateTender({
  account,
  ready,
  busy,
  existing,
  onBack,
  onReview,
  onSaved,
  onRecover,
  onRelease,
}: {
  account?: Address;
  ready: boolean;
  busy: boolean;
  existing?: DraftRecord;
  onBack: () => void;
  onReview: (draft: DraftRecord) => void;
  onSaved: (draft: DraftRecord) => void;
  onRecover: (draft: DraftRecord, hash: Hash) => Promise<void>;
  onRelease: (draft: DraftRecord) => Promise<void>;
}) {
  const [draft, setDraft] = useState(existing);
  const [hash, setHash] = useState(
    existing?.deploymentHash ?? (existing ? pendingHash(existing.id) : ""),
  );
  const [error, setError] = useState("");
  const [pendingAction, setPendingAction] = useState<
    "save" | "deploy" | "discard"
  >();
  const [discarding, setDiscarding] = useState(false);
  const saving = !!pendingAction;
  const terms = draft?.terms;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !account || saving || busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const deploy =
      submitter instanceof HTMLButtonElement && submitter.value === "deploy";
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const deadline = (name: string) => {
      const milliseconds = Date.parse(`${value(name)}:00+05:30`);
      if (!Number.isFinite(milliseconds))
        throw new Error("Enter all three deadlines.");
      return milliseconds / 1000;
    };

    setError("");
    setPendingAction(deploy ? "deploy" : "save");
    try {
      const suppliers = value("suppliers")
        .split(/[\s,]+/)
        .filter(Boolean)
        .map(addressFrom);
      const arbiter = addressFrom(value("arbiter"));
      const title = value("title");
      const quantity = Number(value("quantity"));
      const commitDeadline = deadline("commitDeadline");
      const revealDeadline = deadline("revealDeadline");
      const fundingDeadline = deadline("fundingDeadline");
      if (!title || !Number.isSafeInteger(quantity) || quantity < 1)
        throw new Error("Enter a name and positive quantity.");
      if (suppliers.length < 1 || suppliers.length > 50)
        throw new Error("Invite between 1 and 50 supplier wallets.");
      if (
        new Set([account.toLowerCase(), arbiter, ...suppliers]).size !==
        suppliers.length + 2
      ) {
        throw new Error(
          "Use a distinct wallet for the buyer, suppliers, and arbiter.",
        );
      }
      if (
        commitDeadline >= revealDeadline ||
        revealDeadline >= fundingDeadline
      ) {
        throw new Error(
          "Commit, reveal, and funding deadlines must be in that order.",
        );
      }
      const specification = fields.get("specification");
      const file =
        specification instanceof File && specification.size
          ? specification
          : null;
      if (file && file.size > maximumSize)
        throw new Error("Choose a specification no larger than 10 MB.");
      if (deploy && !file && !draft?.specificationHash)
        throw new Error("Choose a specification file before deploying.");

      const newTerms: DraftTerms = {
        title,
        quantity,
        arbiter,
        suppliers,
        commitDeadline,
        revealDeadline,
        fundingDeadline,
        timeZone: "Asia/Colombo",
        deliveryDuration: 3 * day,
        reviewDuration: 2 * day,
        arbitrationDuration: 7 * day,
      };
      const saved = draft
        ? await api<DraftRecord>(`tender-drafts/${draft.id}`, {
            method: "PATCH",
            data: { revision: draft.revision, terms: newTerms },
          })
        : await api<DraftRecord>("tender-drafts", {
            method: "POST",
            data: newTerms,
          });
      let current = {
        ...saved,
        specificationHash: draft?.specificationHash ?? null,
      };
      setDraft(current);
      onSaved(current);
      if (file) {
        const verified = await uploadDocument(file, {
          purpose: "specification",
          draftId: saved.id,
        });
        current = {
          ...current,
          specificationId: verified.id,
          specificationHash: verified.digest,
          revision: verified.revision ?? saved.revision + 1,
        };
        setDraft(current);
        onSaved(current);
        const input = form.elements.namedItem("specification");
        if (input instanceof HTMLInputElement) input.value = "";
      }
      if (deploy) onReview(current);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The draft could not be saved.",
      );
    } finally {
      setPendingAction(undefined);
    }
  }

  async function recover(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !ready || !/^0x[0-9a-fA-F]{64}$/.test(hash.trim())) {
      setError("Enter the deployment transaction hash from your wallet.");
      return;
    }
    setError("");
    try {
      await onRecover(draft, hash.trim() as Hash);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Registration failed.",
      );
    }
  }

  async function discard() {
    if (!draft || busy || saving || !ready) return;
    setError("");
    setPendingAction("discard");
    try {
      await api(`tender-drafts/${draft.id}`, { method: "DELETE" });
      onBack();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not discard the draft.",
      );
    } finally {
      setPendingAction(undefined);
      setDiscarding(false);
    }
  }

  return (
    <>
      <div className="crumb">
        <a href="#tenders">Tenders</a>
        <span aria-hidden="true">/</span>
        {draft ? "Draft" : "New tender"}
      </div>
      <Hero
        title={draft ? "Tender draft" : "Create a tender"}
        description="Set the order terms, supplier wallets and deadlines."
      />
      {!ready && (
        <p className="notice warning spacer">
          Sign in with your buyer wallet on the configured test network.
        </p>
      )}
      {error && (
        <p className="notice warning spacer" role="alert">
          {error}
        </p>
      )}

      {draft?.prepared ? (
        <Panel title="Recover deployment">
          <p className="hint">
            Use the deployment hash from your wallet or retry registration after
            confirmation.
          </p>
          <form onSubmit={recover}>
            <label className="field spacer">
              Deployment transaction hash
              <input
                value={hash}
                onChange={(event) => setHash(event.target.value)}
                required
              />
            </label>
            <div className="actions">
              <button
                type="submit"
                className="btn primary"
                disabled={!ready || busy}
              >
                Register deployment
              </button>
              {!!draft.deploymentHash && (
                <button
                  type="button"
                  className="btn"
                  disabled={!ready || busy}
                  onClick={() =>
                    onRelease(draft).catch((failure) =>
                      setError(failure.message),
                    )
                  }
                >
                  Release reverted deployment
                </button>
              )}
            </div>
          </form>
        </Panel>
      ) : (
        <form className="grid spacer" onSubmit={save}>
          <div className="stack">
            <Panel title="Order specification">
              <div className="form-grid">
                <label className="field wide">
                  Tender name
                  <input
                    name="title"
                    defaultValue={terms?.title}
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
                    defaultValue={terms?.quantity}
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
                    accept=".pdf,.txt,.md,.png,.jpeg,.jpg"
                  />
                  <span className="hint">
                    {draft?.specificationHash
                      ? "Private specification verified."
                      : "Upload a private specification to record its hash."}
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
                    defaultValue={terms?.suppliers.join("\n")}
                    placeholder={"0x…\n0x…\n0x…"}
                    required
                  />
                  <span className="hint">
                    One address per line, up to 50 wallets.
                  </span>
                </label>
              </div>
            </Panel>
          </div>
          <div className="stack">
            <Panel title="Deadlines" detail="Sri Lanka time">
              <div className="form-grid">
                <label className="field wide">
                  Commit closes
                  <input
                    name="commitDeadline"
                    type="datetime-local"
                    defaultValue={colomboInput(terms?.commitDeadline)}
                    required
                  />
                </label>
                <label className="field wide">
                  Reveal closes
                  <input
                    name="revealDeadline"
                    type="datetime-local"
                    defaultValue={colomboInput(terms?.revealDeadline)}
                    required
                  />
                </label>
                <label className="field wide">
                  Funding closes
                  <input
                    name="fundingDeadline"
                    type="datetime-local"
                    defaultValue={colomboInput(terms?.fundingDeadline)}
                    required
                  />
                </label>
              </div>
            </Panel>
            <Panel title="Dispute arbiter">
              <label className="field">
                Arbiter wallet
                <input
                  name="arbiter"
                  defaultValue={terms?.arbiter}
                  placeholder="0x…"
                  required
                />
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
          <div className="form-footer">
            {draft && (
              <div className="actions">
                <button
                  type="button"
                  className="btn danger"
                  disabled={!ready || busy || saving}
                  onClick={() => (discarding ? discard() : setDiscarding(true))}
                >
                  {pendingAction === "discard"
                    ? "Discarding…"
                    : discarding
                      ? "Confirm discard"
                      : "Discard draft"}
                </button>
                {discarding && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setDiscarding(false)}
                  >
                    Cancel discard
                  </button>
                )}
              </div>
            )}
            <div className="actions end">
              <button type="button" className="btn" onClick={onBack}>
                Back to tenders
              </button>
              <button
                type="submit"
                className="btn"
                value="save"
                disabled={!ready || busy || saving}
              >
                {pendingAction === "save" ? "Saving…" : "Save draft"}
              </button>
              <button
                type="submit"
                className="btn primary"
                value="deploy"
                disabled={!ready || busy || saving}
              >
                {pendingAction === "deploy"
                  ? "Preparing…"
                  : "Review deployment"}
              </button>
            </div>
          </div>
        </form>
      )}
    </>
  );
}
