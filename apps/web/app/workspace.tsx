"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useConnect,
  useConnection,
  useConnectors,
  useDisconnect,
  useSwitchChain,
  useWalletClient,
} from "wagmi";
import {
  BaseError,
  encodeDeployData,
  formatEther,
  getAddress,
  isAddress,
  isAddressEqual,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { tenderAbi, tenderBytecode } from "../generated/tender-escrow";
import {
  api,
  clearPendingHash,
  savePendingHash,
  type TenderRecord,
  type DraftRecord,
} from "../lib/api";
import { tenderChain } from "../lib/network";
import {
  dateTime,
  loadTender,
  outcomes,
  rpc,
  shortAddress,
  stages,
} from "./escrow";
import { CreateTender } from "./create-tender";
import { TenderView } from "./tender-view";
import { Details, Hero, Panel } from "./ui";

type Screen =
  | { view: "register" }
  | { view: "create"; draftId?: string }
  | { view: "tender"; address: Address };
type Review = { title: string; copy: string; execute: () => Promise<void> };
const poll = { refetchInterval: 5_000, retry: false } as const;
const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function readLocation(): Screen {
  const hash = location.hash.slice(1);
  if (hash === "create") return { view: "create" };
  if (hash.startsWith("draft/") && uuidPattern.test(hash.slice(6)))
    return { view: "create", draftId: hash.slice(6) };
  if (isAddress(hash)) return { view: "tender", address: getAddress(hash) };
  return { view: "register" };
}

function message(failure: unknown) {
  if (failure instanceof BaseError) return failure.shortMessage;
  return failure instanceof Error
    ? failure.message
    : "The workspace action could not be completed.";
}

export function Workspace() {
  const { address: account, chainId } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();
  const { data: wallet } = useWalletClient();
  const queries = useQueryClient();
  const [screen, setScreen] = useState<Screen>({ view: "register" });
  const [inspectAddress, setInspectAddress] = useState("");
  const [review, setReview] = useState<Review>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);

  const walletReady = !!account && chainId === tenderChain.id && !!wallet;
  const session = useQuery({
    queryKey: ["session"],
    queryFn: () => api<{ wallet: Address | null }>("auth/session"),
    retry: false,
  });
  const signedIn =
    !!walletReady &&
    !!session.data?.wallet &&
    isAddressEqual(session.data.wallet, account);
  const draftsKey = ["drafts", account];
  const draftList = useQuery({
    queryKey: draftsKey,
    queryFn: () => api<{ drafts: DraftRecord[] }>("tender-drafts"),
    enabled: signedIn,
    retry: false,
  });
  const register = useQuery({
    queryKey: ["register", account],
    queryFn: async () => {
      const { tenders } = await api<{ tenders: TenderRecord[] }>("tenders");
      const states = await Promise.allSettled(
        tenders.map((record) => loadTender(record.address, account)),
      );
      return tenders.map((record, index) => {
        const state = states[index];
        return {
          record,
          tender: state.status === "fulfilled" ? state.value : undefined,
        };
      });
    },
    enabled: signedIn && screen.view === "register",
    ...poll,
  });

  const activeAddress = screen.view === "tender" ? screen.address : undefined;
  const tender = useQuery({
    queryKey: ["tender", activeAddress, account],
    queryFn: () => loadTender(activeAddress!, account),
    enabled: !!activeAddress,
    ...poll,
  });
  const metadata = useQuery({
    queryKey: ["metadata", activeAddress, account],
    queryFn: () => api<TenderRecord>(`tenders/${activeAddress}`),
    enabled: !!activeAddress && signedIn,
    retry: false,
  });
  const selectedDraft =
    screen.view === "create" && screen.draftId
      ? draftList.data?.drafts.find((draft) => draft.id === screen.draftId)
      : undefined;

  useEffect(() => {
    const change = () => setScreen(readLocation());
    change();
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);

  useEffect(() => {
    if (review && !dialog.current?.open) dialog.current?.showModal();
  }, [review]);

  function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = inspectAddress.trim();
    if (!isAddress(value)) {
      setError("Enter a valid tender contract address.");
      return;
    }
    setError("");
    location.hash = getAddress(value);
  }

  async function getSigner() {
    if (!walletReady || !wallet || !account)
      throw new Error(`Connect a wallet on ${tenderChain.name}.`);
    const [network, addresses] = await Promise.all([
      wallet.getChainId(),
      wallet.getAddresses(),
    ]);
    if (
      network !== tenderChain.id ||
      !addresses[0] ||
      !isAddressEqual(addresses[0], account)
    ) {
      throw new Error(
        "The wallet or network changed. Review the transaction again.",
      );
    }
    return { wallet, account };
  }

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(message(failure));
      setStatus("");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function signIn() {
    return run(async () => {
      const signer = await getSigner();
      setStatus("Preparing wallet sign-in…");
      const challenge = await api<{ message: string; nonce: string }>(
        "auth/nonce",
        {
          method: "POST",
          data: { address: signer.account },
        },
      );
      setStatus("Awaiting wallet signature…");
      const signature = await signer.wallet.signMessage({
        account: signer.account,
        message: challenge.message,
      });
      const verified = await api<{ wallet: Address }>("auth/verify", {
        method: "POST",
        data: { nonce: challenge.nonce, signature },
      });
      queries.setQueryData(["session"], verified);
      setStatus("");
    });
  }

  function signOut() {
    return run(async () => {
      await api("auth/logout", { method: "POST" });
      queries.setQueryData(["session"], { wallet: null });
      await disconnect.mutateAsync();
      setStatus("");
    });
  }

  function cacheDraft(draft: DraftRecord) {
    queries.setQueryData<{ drafts: DraftRecord[] }>(draftsKey, (previous) => ({
      drafts: [
        draft,
        ...(previous?.drafts ?? []).filter((entry) => entry.id !== draft.id),
      ],
    }));
  }

  async function publish(draft: DraftRecord, hash: Hash) {
    const record = await api<TenderRecord>("tenders/register", {
      method: "POST",
      data: { draftId: draft.id, hash },
    });
    clearPendingHash(draft.id);
    queries.setQueryData(
      ["metadata", getAddress(record.address), account],
      record,
    );
    queries.setQueryData<{ drafts: DraftRecord[] }>(draftsKey, (previous) => ({
      drafts: (previous?.drafts ?? []).filter((entry) => entry.id !== draft.id),
    }));
    location.hash = getAddress(record.address);
    await queries.invalidateQueries({ queryKey: ["register"] });
  }

  async function recover(draft: DraftRecord, hash: Hash) {
    await publish(draft, hash);
    setStatus("Deployment registered.");
  }

  async function release(draft: DraftRecord) {
    await api(`tender-drafts/${draft.id}/release`, {
      method: "POST",
      data: { rejected: false },
    });
    clearPendingHash(draft.id);
    await draftList.refetch();
  }

  function deploy(draft: DraftRecord) {
    const specHash = draft.specificationHash;
    if (!specHash) {
      setError("Verify the specification before deploying.");
      return;
    }
    const terms = draft.terms;
    const args = [
      specHash,
      terms.arbiter,
      terms.suppliers,
      {
        commitDeadline: BigInt(terms.commitDeadline),
        revealDeadline: BigInt(terms.revealDeadline),
        fundingDeadline: BigInt(terms.fundingDeadline),
        deliveryDuration: BigInt(terms.deliveryDuration),
        reviewDuration: BigInt(terms.reviewDuration),
        arbitrationDuration: BigInt(terms.arbitrationDuration),
      },
    ] as const;
    const expected = encodeDeployData({
      abi: tenderAbi,
      bytecode: tenderBytecode,
      args,
    });
    setReview({
      title: "Review deployment",
      copy: `Publish “${terms.title}” for ${terms.suppliers.length} supplier wallets. Commit closes ${dateTime(BigInt(terms.commitDeadline))} and reveal closes ${dateTime(BigInt(terms.revealDeadline))} Sri Lanka time.`,
      execute: async () => {
        const signer = await getSigner();
        await rpc.estimateGas({ account: signer.account, data: expected });
        const { data } = await api<{ data: Hex }>(
          `tender-drafts/${draft.id}/prepare`,
          {
            method: "POST",
            data: { revision: draft.revision },
          },
        );
        cacheDraft({ ...draft, prepared: true });
        location.hash = `draft/${draft.id}`;
        if (data.toLowerCase() !== expected.toLowerCase()) {
          await api(`tender-drafts/${draft.id}/release`, {
            method: "POST",
            data: { rejected: true },
          });
          await draftList.refetch();
          throw new Error(
            "The prepared contract terms changed. Reopen the draft.",
          );
        }
        setStatus("Awaiting wallet signature…");
        let hash: Hash;
        try {
          hash = await signer.wallet.deployContract({
            account: signer.account,
            abi: tenderAbi,
            bytecode: tenderBytecode,
            args,
          });
        } catch (failure) {
          if (
            failure instanceof BaseError &&
            failure.walk(
              (cause) =>
                cause instanceof Error &&
                cause.name === "UserRejectedRequestError",
            )
          ) {
            await api(`tender-drafts/${draft.id}/release`, {
              method: "POST",
              data: { rejected: true },
            });
            await draftList.refetch();
          }
          throw failure;
        }
        savePendingHash(draft.id, hash);
        cacheDraft({ ...draft, prepared: true, deploymentHash: hash });
        setStatus(`Deployment pending • ${shortAddress(hash)}`);
        await api(`tender-drafts/${draft.id}/deployment`, {
          method: "POST",
          data: { hash },
        });
        const receipt = await rpc.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success")
          throw new Error(
            "The deployment reverted. Release the draft before retrying.",
          );
        await publish(draft, hash);
      },
    });
  }

  function confirm(event: FormEvent) {
    event.preventDefault();
    if (!review || inFlight.current) return;
    dialog.current?.close();
    setReview(undefined);
    return run(async () => {
      setStatus("Checking the latest chain state…");
      await review.execute();
      await Promise.all([
        queries.invalidateQueries({ queryKey: ["tender"] }),
        queries.invalidateQueries({ queryKey: ["register"] }),
        queries.invalidateQueries({ queryKey: ["documents"] }),
        queries.invalidateQueries({ queryKey: ["activity"] }),
      ]);
      setStatus("Transaction confirmed.");
    });
  }

  const rows = signedIn ? (register.data ?? []) : [];
  const activeCount = rows.filter(
    (row) => row.tender && row.tender.stage !== 7,
  ).length;
  const held = rows.reduce(
    (sum, row) => sum + (row.tender?.escrowHeld ?? 0n),
    0n,
  );
  const currentError =
    error || connect.error?.message || switchChain.error?.message;

  return (
    <>
      <header className="top">
        <a className="brand" href="#tenders">
          <span className="mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          TenderSeal
        </a>
        <div className="top-meta">
          <span className="wallet-status">
            {account && chainId !== tenderChain.id
              ? "Wrong network"
              : tenderChain.name}
          </span>
          {account ? (
            <>
              {chainId !== tenderChain.id && (
                <button
                  className="btn primary"
                  type="button"
                  onClick={() =>
                    switchChain.mutate({ chainId: tenderChain.id })
                  }
                >
                  Switch network
                </button>
              )}
              {chainId === tenderChain.id && !signedIn && (
                <button
                  className="btn primary"
                  type="button"
                  disabled={!walletReady || busy || session.isLoading}
                  onClick={signIn}
                >
                  Sign in
                </button>
              )}
              <button
                className="wallet"
                type="button"
                title="Disconnect wallet"
                disabled={busy}
                onClick={() => (signedIn ? signOut() : disconnect.mutate())}
              >
                <span className="avatar" aria-hidden="true">
                  W
                </span>
                <span className="mono">{shortAddress(account)}</span>
              </button>
            </>
          ) : (
            <button
              className="btn primary"
              type="button"
              disabled={connect.isPending}
              onClick={() =>
                connectors[0]
                  ? connect.mutate({ connector: connectors[0] })
                  : setError("Install an injected Ethereum wallet.")
              }
            >
              {connect.isPending ? "Connecting…" : "Connect wallet"}
            </button>
          )}
        </div>
      </header>
      <div className="shell">
        <aside className="rail">
          <nav aria-label="Workspace">
            <div className="nav-group">
              <span className="nav-label">Workspace</span>
              <a
                href="#tenders"
                aria-current={screen.view === "register" ? "page" : undefined}
              >
                <i className="nav-dot" />
                Tender register
              </a>
              <a
                href="#create"
                aria-current={screen.view === "create" ? "page" : undefined}
              >
                <i className="nav-dot" />
                Create tender
              </a>
              {activeAddress && (
                <a href={`#${activeAddress}`} aria-current="page">
                  <i className="nav-dot" />
                  Tender workspace
                </a>
              )}
            </div>
          </nav>
          <div className="rail-footer">
            <strong>Procurement workspace</strong>
            {tenderChain.name} · chain {tenderChain.id}
          </div>
        </aside>
        <main>
          {currentError && (
            <p className="notice warning" role="alert">
              {currentError}
            </p>
          )}
          {status && (
            <p className="notice" role="status">
              {status}
            </p>
          )}
          {screen.view === "register" && (
            <>
              <div className="crumb">Procurement workspace</div>
              <Hero
                title="Tender register"
                description="Open a tender to check its next deadline and escrow status."
                action={
                  <a className="btn primary" href="#create">
                    New tender
                  </a>
                }
              />
              <div className="metric-line">
                <div className="panel">
                  <small>My tenders</small>
                  <strong>{signedIn ? rows.length : "—"}</strong>
                </div>
                <div className="panel">
                  <small>Active tenders</small>
                  <strong>{signedIn ? activeCount : "—"}</strong>
                </div>
                <div className="panel">
                  <small>Escrow held</small>
                  <strong>{signedIn ? `${formatEther(held)} ETH` : "—"}</strong>
                </div>
              </div>
              <section className="panel register">
                <div className="register-head">
                  <h2>My tenders</h2>
                </div>
                {!signedIn ? (
                  <p className="empty">
                    Sign in to see tenders linked to your wallet.
                  </p>
                ) : register.isError ? (
                  <p className="empty" role="alert">
                    {message(register.error)}
                  </p>
                ) : register.isLoading ? (
                  <p className="empty">Loading tenders…</p>
                ) : !rows.length ? (
                  <p className="empty">
                    No published tenders are linked to this wallet.
                  </p>
                ) : (
                  <div className="table-box">
                    <table>
                      <thead>
                        <tr>
                          <th>Tender</th>
                          <th>Stage</th>
                          <th>Next deadline</th>
                          <th>Workspace</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(({ record, tender: data }) => (
                          <tr key={record.address}>
                            <td>
                              <a
                                className="table-link"
                                href={`#${record.address}`}
                              >
                                {record.title}
                              </a>
                              <span className="subcell mono">
                                {shortAddress(record.address)}
                              </span>
                            </td>
                            <td>
                              <span className="pill neutral">
                                {data
                                  ? outcomes[data.outcome] || stages[data.stage]
                                  : "Chain unavailable"}
                              </span>
                            </td>
                            <td>
                              {data?.deadline ? dateTime(data.deadline) : "—"}
                            </td>
                            <td>
                              <a className="btn" href={`#${record.address}`}>
                                Open tender
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              {signedIn && !!draftList.data?.drafts.length && (
                <Panel title="Tender drafts" className="spacer">
                  <Details
                    rows={draftList.data.drafts.map((draft) => [
                      draft.terms.title,
                      <a
                        key={draft.id}
                        className="btn"
                        href={`#draft/${draft.id}`}
                      >
                        {draft.prepared ? "Recover deployment" : "Open draft"}
                      </a>,
                    ])}
                  />
                </Panel>
              )}
              <Panel title="Inspect a tender" className="spacer">
                <form onSubmit={inspect}>
                  <label className="field">
                    Contract address
                    <input
                      value={inspectAddress}
                      onChange={(event) =>
                        setInspectAddress(event.target.value)
                      }
                      placeholder="0x…"
                      required
                    />
                  </label>
                  <div className="actions">
                    <button className="btn" type="submit">
                      Open contract
                    </button>
                  </div>
                </form>
              </Panel>
            </>
          )}
          {screen.view === "create" &&
            (screen.draftId && (!selectedDraft || !signedIn) ? (
              <p className="empty">
                {!signedIn
                  ? "Sign in with the wallet that owns this draft."
                  : draftList.isLoading
                    ? "Loading draft…"
                    : "Draft unavailable."}
              </p>
            ) : (
              <CreateTender
                key={`${account ?? ""}:${screen.draftId ?? "new"}:${selectedDraft?.prepared ?? false}`}
                account={account}
                ready={signedIn}
                existing={selectedDraft}
                busy={busy}
                onBack={() => {
                  location.hash = "tenders";
                  void draftList.refetch();
                }}
                onReview={deploy}
                onSaved={(draft) => {
                  cacheDraft(draft);
                  setStatus("Draft saved.");
                }}
                onRecover={recover}
                onRelease={release}
              />
            ))}
          {activeAddress && (
            <>
              {tender.isLoading && (
                <p className="empty">Reading the tender from the chain…</p>
              )}
              {tender.error && (
                <Panel title="Could not read tender">
                  <p>{message(tender.error)}</p>
                  <div className="actions">
                    <button
                      className="btn"
                      type="button"
                      onClick={() => tender.refetch()}
                    >
                      Retry
                    </button>
                    <a className="btn" href="#tenders">
                      Back to register
                    </a>
                  </div>
                </Panel>
              )}
              {tender.data && (
                <TenderView
                  key={`${activeAddress}:${account ?? ""}`}
                  tender={tender.data}
                  title={
                    signedIn
                      ? (metadata.data?.title ?? shortAddress(activeAddress))
                      : shortAddress(activeAddress)
                  }
                  quantity={signedIn ? metadata.data?.quantity : undefined}
                  account={account ?? zeroAddress}
                  signedIn={signedIn}
                  canWrite={walletReady && !busy}
                  onReview={setReview}
                  getSigner={getSigner}
                  onStatus={setStatus}
                />
              )}
            </>
          )}
        </main>
      </div>
      <dialog
        ref={dialog}
        onClose={() => setReview(undefined)}
        aria-labelledby="review-title"
      >
        {review && (
          <>
            <h2 id="review-title">{review.title}</h2>
            <p>{review.copy}</p>
            <div className="spacer">
              <Details
                rows={[
                  ["Network", tenderChain.name],
                  [
                    "Signing wallet",
                    account ? shortAddress(account) : "Disconnected",
                  ],
                ]}
              />
            </div>
            <form className="actions end" onSubmit={confirm}>
              <button
                className="btn"
                type="button"
                onClick={() => dialog.current?.close()}
              >
                Cancel
              </button>
              <button className="btn primary" type="submit">
                Confirm in wallet
              </button>
            </form>
          </>
        )}
      </dialog>
    </>
  );
}
