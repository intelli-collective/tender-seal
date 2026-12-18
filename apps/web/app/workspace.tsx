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
  const [inspectError, setInspectError] = useState("");
  const [search, setSearch] = useState("");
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
  const metaMaskConnector = connectors.find(
    (connector) => connector.id === "metaMask",
  );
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
    const change = () => {
      setScreen(readLocation());
      document.getElementById("workspace-content")?.focus();
      window.scrollTo(0, 0);
    };
    setScreen(readLocation());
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
      setInspectError("Enter a valid tender contract address.");
      return;
    }
    setInspectError("");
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
  const term = search.trim().toLowerCase();
  const visibleRows = rows.filter(
    ({ record }) =>
      record.title.toLowerCase().includes(term) ||
      record.address.toLowerCase().includes(term),
  );
  const activeCount = rows.filter(
    (row) => row.tender && row.tender.stage !== 7,
  ).length;
  const held = rows.reduce(
    (sum, row) => sum + (row.tender?.escrowHeld ?? 0n),
    0n,
  );
  const hasRegister = signedIn && !!register.data && !register.isError;
  const hasChainTotals = hasRegister && rows.every((row) => row.tender);
  const wrongNetwork = !!account && chainId !== tenderChain.id;
  const registerPrompt = wrongNetwork
    ? `Switch to ${tenderChain.name} to access your tenders.`
    : account
      ? "Sign a message with your wallet to see your tenders and drafts."
      : "Connect your wallet and sign in to see your tenders and drafts.";
  const currentError =
    error || connect.error?.message || switchChain.error?.message;

  return (
    <>
      <a
        className="skip-link"
        href="#workspace-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("workspace-content")?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="top">
        <a className="brand" href="#tenders">
          <span className="mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          TenderSeal
        </a>
        <div className="top-workspace">
          <span className="workspace-label">Procurement workspace</span>
          <div className="top-meta">
            <span
              className={
                wrongNetwork ? "wallet-status wrong-network" : "wallet-status"
              }
            >
              {wrongNetwork ? "Wrong network" : tenderChain.name}
            </span>
            {account ? (
              <>
                {wrongNetwork && (
                  <button
                    className="btn primary"
                    type="button"
                    disabled={switchChain.isPending}
                    onClick={() =>
                      switchChain.mutate({ chainId: tenderChain.id })
                    }
                  >
                    {switchChain.isPending ? "Switching…" : "Switch network"}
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
                  aria-label={`Disconnect wallet ${shortAddress(account)}`}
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
                disabled={connect.isPending || !metaMaskConnector}
                onClick={() =>
                  metaMaskConnector
                    ? connect.mutate(
                        { connector: metaMaskConnector },
                        {
                          onError: (failure) => {
                            setError(
                              failure instanceof Error
                                ? `MetaMask connection failed: ${failure.message}`
                                : "MetaMask connection failed. Unlock MetaMask and try again.",
                            );
                          },
                        },
                      )
                    : setError(
                        "MetaMask was not detected. Install or unlock the MetaMask browser extension, then reload this page.",
                      )
                }
              >
                {connect.isPending
                  ? "Connecting to MetaMask…"
                  : metaMaskConnector
                    ? "Connect MetaMask"
                    : "MetaMask unavailable"}
              </button>
            )}
          </div>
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
                <span className="icon icon-grid" aria-hidden="true" />
                Tender register
              </a>
              <a
                href="#create"
                aria-current={screen.view === "create" ? "page" : undefined}
              >
                <span className="icon icon-plus" aria-hidden="true" />
                Create tender
              </a>
              {activeAddress && (
                <a href={`#${activeAddress}`} aria-current="page">
                  <span className="icon icon-document" aria-hidden="true" />
                  Tender workspace
                </a>
              )}
            </div>
          </nav>
          <div className="rail-footer">
            <span className="network-indicator" aria-hidden="true" />
            <div>
              <strong>{tenderChain.name}</strong>
              Chain ID {tenderChain.id}
            </div>
          </div>
        </aside>
        <main id="workspace-content" tabIndex={-1}>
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
              <Hero
                title="Tender register"
                description="Track sealed-bid tenders, upcoming deadlines and escrow balances in one workspace."
                illustrated
                action={
                  <a className="btn primary" href="#create">
                    <span className="icon icon-plus" aria-hidden="true" />
                    New tender
                  </a>
                }
              />
              <div className="metric-line">
                <div className="panel">
                  <span className="metric-icon">
                    <span className="icon icon-document" aria-hidden="true" />
                  </span>
                  <small>My tenders</small>
                  <strong>{hasRegister ? rows.length : "—"}</strong>
                </div>
                <div className="panel">
                  <span className="metric-icon">
                    <span className="icon icon-clock" aria-hidden="true" />
                  </span>
                  <small>Active tenders</small>
                  <strong>{hasChainTotals ? activeCount : "—"}</strong>
                </div>
                <div className="panel">
                  <span className="metric-icon">
                    <span className="icon icon-lock" aria-hidden="true" />
                  </span>
                  <small>Escrow held</small>
                  <strong className="eth">
                    {hasChainTotals ? (
                      <>
                        {formatEther(held)} <span>ETH</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </strong>
                </div>
              </div>
              <div className="register-layout">
                <div className="stack">
                  <section
                    className="panel register"
                    aria-labelledby="my-tenders"
                  >
                    <div className="register-head">
                      <h2 id="my-tenders">My tenders</h2>
                      {hasRegister && rows.length > 0 && (
                        <label className="register-search">
                          <span
                            className="icon icon-search"
                            aria-hidden="true"
                          />
                          <span className="sr-only">
                            Search tenders by name or address
                          </span>
                          <input
                            type="search"
                            placeholder="Search tenders"
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                          />
                        </label>
                      )}
                    </div>
                    {!signedIn ? (
                      <div className="register-empty">
                        <span className="empty-icon">
                          <span className="icon icon-lock" aria-hidden="true" />
                        </span>
                        <h3>
                          {account
                            ? "Sign in to your workspace"
                            : "Your workspace is private"}
                        </h3>
                        <p>{registerPrompt}</p>
                      </div>
                    ) : register.isError ? (
                      <div className="register-empty">
                        <h3>Could not load tenders</h3>
                        <p role="alert">{message(register.error)}</p>
                        <button
                          className="btn"
                          type="button"
                          onClick={() => void register.refetch()}
                          disabled={register.isFetching}
                        >
                          Retry
                        </button>
                      </div>
                    ) : register.isLoading ? (
                      <p className="register-empty" aria-live="polite">
                        Loading tenders…
                      </p>
                    ) : !rows.length ? (
                      <div className="register-empty">
                        <span className="empty-icon">
                          <span
                            className="icon icon-document"
                            aria-hidden="true"
                          />
                        </span>
                        <h3>No published tenders</h3>
                        <p>Tenders linked to your wallet will appear here.</p>
                      </div>
                    ) : !visibleRows.length ? (
                      <div className="register-empty" aria-live="polite">
                        <h3>No matching tenders</h3>
                        <p>Try a different name or contract address.</p>
                        <button
                          className="btn"
                          type="button"
                          onClick={() => setSearch("")}
                        >
                          Clear search
                        </button>
                      </div>
                    ) : (
                      <div
                        className="table-box"
                        role="region"
                        aria-label="Tender results"
                        tabIndex={0}
                      >
                        <table role="table">
                          <thead role="rowgroup">
                            <tr role="row">
                              <th role="columnheader" scope="col">
                                Tender
                              </th>
                              <th role="columnheader" scope="col">
                                Stage
                              </th>
                              <th role="columnheader" scope="col">
                                Next deadline
                              </th>
                              <th role="columnheader" scope="col">
                                <span className="sr-only">Workspace</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody role="rowgroup">
                            {visibleRows.map(({ record, tender: data }) => (
                              <tr key={record.address} role="row">
                                <td role="cell" className="register-title">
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
                                <td role="cell">
                                  <span
                                    className="register-cell-label"
                                    aria-hidden="true"
                                  >
                                    Stage
                                  </span>
                                  <span
                                    className={
                                      data
                                        ? `pill ${data.stage === 7 ? "neutral" : ""}`
                                        : "pill wait"
                                    }
                                  >
                                    {data
                                      ? outcomes[data.outcome] ||
                                        stages[data.stage]
                                      : "Chain unavailable"}
                                  </span>
                                </td>
                                <td role="cell">
                                  <span
                                    className="register-cell-label"
                                    aria-hidden="true"
                                  >
                                    Next deadline
                                  </span>
                                  {data?.deadline ? (
                                    <time
                                      dateTime={new Date(
                                        Number(data.deadline) * 1000,
                                      ).toISOString()}
                                    >
                                      {dateTime(data.deadline)}
                                    </time>
                                  ) : (
                                    "—"
                                  )}
                                </td>
                                <td role="cell" className="register-open">
                                  <a
                                    className="btn"
                                    href={`#${record.address}`}
                                    aria-label={`Open tender: ${record.title}`}
                                  >
                                    Open <span aria-hidden="true">↗</span>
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
                    <Panel title="Tender drafts">
                      <Details
                        rows={draftList.data.drafts.map((draft) => [
                          draft.terms.title,
                          <a
                            key={draft.id}
                            className="btn"
                            href={`#draft/${draft.id}`}
                          >
                            {draft.prepared
                              ? "Recover deployment"
                              : "Open draft"}
                          </a>,
                          draft.id,
                        ])}
                      />
                    </Panel>
                  )}
                  {signedIn && draftList.isError && (
                    <Panel title="Tender drafts">
                      <p className="hint" role="alert">
                        {message(draftList.error)}
                      </p>
                      <div className="actions">
                        <button
                          className="btn"
                          type="button"
                          onClick={() => void draftList.refetch()}
                          disabled={draftList.isFetching}
                        >
                          Retry drafts
                        </button>
                      </div>
                    </Panel>
                  )}
                </div>
                <Panel title="Inspect a tender" className="inspect-panel">
                  <p className="hint">
                    View the public status of any tender using its contract
                    address.
                  </p>
                  <form onSubmit={inspect}>
                    <label className="field">
                      Contract address
                      <input
                        value={inspectAddress}
                        onChange={(event) => {
                          setInspectAddress(event.target.value);
                          setInspectError("");
                        }}
                        placeholder="0x…"
                        autoCapitalize="none"
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={!!inspectError}
                        aria-describedby={
                          inspectError ? "inspect-error" : undefined
                        }
                        required
                      />
                    </label>
                    {inspectError && (
                      <p className="hint error" id="inspect-error" role="alert">
                        {inspectError}
                      </p>
                    )}
                    <div className="actions">
                      <button className="btn full" type="submit">
                        Open contract <span aria-hidden="true">↗</span>
                      </button>
                    </div>
                  </form>
                </Panel>
              </div>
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
