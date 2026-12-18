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
} from "viem";
import { tenderAbi, tenderBytecode } from "../generated/tender-escrow";
import { localChain } from "./providers";
import {
  dateTime,
  loadTender,
  outcomes,
  rpc,
  shortAddress,
  stages,
} from "./escrow";
import { CreateTender, type Deployment } from "./create-tender";
import { TenderView } from "./tender-view";
import { Details, Hero } from "./ui";

type Record = { address: Address; title: string; quantity?: number };
type View = "register" | "create" | "tender";
type Review = { title: string; copy: string; execute: () => Promise<void> };

const storageKey = `tender-seal:${localChain.id}:register`;
const poll = { refetchInterval: 5_000, retry: false } as const;

function readRegister(): Record[] {
  try {
    const records: unknown = JSON.parse(
      localStorage.getItem(storageKey) ?? "[]",
    );
    if (!Array.isArray(records)) return [];
    return records.filter(
      (item): item is Record =>
        !!item &&
        typeof item.address === "string" &&
        isAddress(item.address) &&
        typeof item.title === "string",
    );
  } catch {
    return [];
  }
}

export function Workspace() {
  const { address: account, chainId } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();
  const { data: wallet } = useWalletClient();
  const queries = useQueryClient();
  const [records, setRecords] = useState<Record[]>([]);
  const [view, setView] = useState<View>("register");
  const [active, setActive] = useState<Record>();
  const [inspectAddress, setInspectAddress] = useState("");
  const [review, setReview] = useState<Review>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);

  const walletReady = !!account && chainId === localChain.id && !!wallet;
  const tender = useQuery({
    queryKey: ["tender", active?.address, account],
    queryFn: () => loadTender(active!.address, account),
    enabled: view === "tender" && !!active,
    ...poll,
  });
  const register = useQuery({
    queryKey: ["tender-register", records, account],
    queryFn: async () => {
      const results = await Promise.allSettled(
        records.map((record) => loadTender(record.address, account)),
      );
      return results.map((result, index) => ({
        record: records[index],
        tender: result.status === "fulfilled" ? result.value : undefined,
      }));
    },
    enabled: view === "register" && records.length > 0,
    ...poll,
  });

  useEffect(() => {
    setRecords(readRegister());
    function restoreLocation() {
      const hash = location.hash.slice(1);
      if (hash === "create") {
        setView("create");
      } else if (isAddress(hash)) {
        const address = getAddress(hash);
        setActive(
          readRegister().find((item) =>
            isAddressEqual(item.address, address),
          ) ?? {
            address,
            title: shortAddress(address),
          },
        );
        setView("tender");
      } else {
        setView("register");
      }
    }
    restoreLocation();
    window.addEventListener("hashchange", restoreLocation);
    return () => window.removeEventListener("hashchange", restoreLocation);
  }, []);

  useEffect(() => {
    if (review && !dialog.current?.open) dialog.current?.showModal();
  }, [review]);

  function move(next: View) {
    setError("");
    setStatus("");
    location.hash = next === "create" ? "create" : "tenders";
  }

  function open(record: Record) {
    setActive(record);
    setError("");
    setStatus("");
    location.hash = record.address;
  }

  function remember(record: Record) {
    const next = [
      ...readRegister().filter(
        (item) => !isAddressEqual(item.address, record.address),
      ),
      record,
    ];
    setRecords(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      setError(
        "This browser could not save the tender to the local register. Copy its contract address to reopen it.",
      );
    }
  }

  function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = inspectAddress.trim();
    if (!isAddress(value)) {
      setError("Enter a valid tender contract address.");
      return;
    }
    const address = getAddress(value);
    open(
      records.find((record) => isAddressEqual(record.address, address)) ?? {
        address,
        title: shortAddress(address),
      },
    );
  }

  async function getSigner() {
    if (!walletReady || !wallet || !account)
      throw new Error("Connect a wallet on the local test network.");
    const [network, addresses] = await Promise.all([
      wallet.getChainId(),
      wallet.getAddresses(),
    ]);
    if (
      network !== localChain.id ||
      !addresses[0] ||
      !isAddressEqual(addresses[0], account)
    ) {
      throw new Error(
        "The wallet or network changed. Review the transaction again.",
      );
    }
    return { wallet, account };
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (!review || inFlight.current) return;
    inFlight.current = true;
    dialog.current?.close();
    setReview(undefined);
    setBusy(true);
    setError("");
    setStatus("Checking the latest chain state…");
    try {
      await review.execute();
      await queries.invalidateQueries({ queryKey: ["tender"] });
      await queries.invalidateQueries({ queryKey: ["tender-register"] });
      setStatus("Transaction confirmed.");
    } catch (failure) {
      setError(
        failure instanceof BaseError
          ? failure.shortMessage
          : failure instanceof Error
            ? failure.message
            : "The transaction could not be completed.",
      );
      setStatus("");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function deploy(deployment: Deployment) {
    setReview({
      title: "Review deployment",
      copy: `Publish “${deployment.title}” for ${deployment.suppliers.length} supplier wallets. Bidding closes ${dateTime(deployment.terms.commitDeadline)} Sri Lanka time. Your wallet will show the network fee.`,
      execute: async () => {
        const signer = await getSigner();
        const block = await rpc.getBlock();
        if (block.timestamp >= deployment.terms.commitDeadline) {
          throw new Error(
            "The bidding deadline has passed on the local chain. Choose new deadlines.",
          );
        }
        const args = [
          deployment.specificationHash,
          deployment.arbiter,
          deployment.suppliers,
          deployment.terms,
        ] as const;
        const request = {
          abi: tenderAbi,
          bytecode: tenderBytecode,
          args,
          account: signer.account,
        } as const;
        await rpc.estimateGas({
          account: signer.account,
          data: encodeDeployData(request),
        });
        setStatus("Awaiting wallet signature…");
        const hash = await signer.wallet.deployContract(request);
        setStatus(`Deployment pending • ${shortAddress(hash)}`);
        const receipt = await rpc.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success" || !receipt.contractAddress)
          throw new Error("The deployment reverted.");
        const record = {
          address: receipt.contractAddress,
          title: deployment.title,
          quantity: deployment.quantity,
        };
        open(record);
        remember(record);
      },
    });
  }

  const rows = register.data ?? [];
  const activeCount = rows.filter(
    (row) => row.tender && row.tender.stage !== 7,
  ).length;
  const held = rows.reduce(
    (sum, row) => sum + (row.tender?.escrowHeld ?? 0n),
    0n,
  );
  const changedWallet = connect.error?.message || switchChain.error?.message;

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
            {account && chainId !== localChain.id
              ? "Wrong network"
              : "Local test network"}
          </span>
          {account ? (
            <>
              {chainId !== localChain.id && (
                <button
                  className="btn primary"
                  type="button"
                  onClick={() => switchChain.mutate({ chainId: localChain.id })}
                >
                  Switch network
                </button>
              )}
              <button
                className="wallet"
                type="button"
                title="Disconnect wallet"
                onClick={() => disconnect.mutate()}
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
                  : setError(
                      "Install an injected Ethereum wallet such as MetaMask.",
                    )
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
                aria-current={view === "register" ? "page" : undefined}
              >
                <i className="nav-dot" />
                Tender register
              </a>
              <a
                href="#create"
                aria-current={view === "create" ? "page" : undefined}
              >
                <i className="nav-dot" />
                Create tender
              </a>
              {view === "tender" && active && (
                <a href={`#${active.address}`} aria-current="page">
                  <i className="nav-dot" />
                  Tender workspace
                </a>
              )}
            </div>
          </nav>
          <div className="rail-footer">
            <strong>Procurement workspace</strong>Hardhat · chain{" "}
            {localChain.id}
          </div>
        </aside>
        <main>
          {(error || changedWallet) && (
            <p className="notice warning" role="alert">
              {error || changedWallet}
            </p>
          )}
          {status && (
            <p className="notice" role="status">
              {status}
            </p>
          )}
          {view === "register" && (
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
                  <small>Saved tenders</small>
                  <strong>{records.length}</strong>
                </div>
                <div className="panel">
                  <small>Active tenders</small>
                  <strong>{register.isLoading ? "…" : activeCount}</strong>
                </div>
                <div className="panel">
                  <small>Escrow held</small>
                  <strong>{formatEther(held)} ETH</strong>
                </div>
              </div>
              <section className="panel register">
                <div className="register-head">
                  <h2>Local tenders</h2>
                </div>
                {register.isLoading ? (
                  <p className="empty">Reading tenders from the local chain…</p>
                ) : rows.length === 0 ? (
                  <p className="empty">
                    Create a tender or open an existing contract by address.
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
                        {rows.map(({ record, tender }) => (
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
                                {tender
                                  ? outcomes[tender.outcome] ||
                                    stages[tender.stage]
                                  : "Unavailable"}
                              </span>
                            </td>
                            <td>
                              {tender?.deadline
                                ? dateTime(tender.deadline)
                                : "—"}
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
              <section className="panel pad spacer">
                <div className="section-head">
                  <h2>Inspect a tender</h2>
                </div>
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
              </section>
            </>
          )}
          {view === "create" && (
            <CreateTender
              account={account}
              walletReady={walletReady}
              busy={busy}
              onBack={() => move("register")}
              onReview={deploy}
            />
          )}
          {view === "tender" && active && (
            <>
              {tender.isLoading && (
                <p className="empty">
                  Reading the tender from the local chain…
                </p>
              )}
              {tender.error && (
                <section className="panel pad">
                  <h2>Could not read tender</h2>
                  <p className="spacer">
                    {tender.error instanceof BaseError
                      ? tender.error.shortMessage
                      : tender.error.message}
                  </p>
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
                </section>
              )}
              {tender.data && (
                <TenderView
                  key={`${active.address}:${account ?? ""}`}
                  tender={tender.data}
                  title={active.title}
                  quantity={active.quantity}
                  account={account ?? zeroAddress}
                  canWrite={walletReady && !busy}
                  onReview={setReview}
                  getSigner={getSigner}
                  onStatus={setStatus}
                  save={
                    records.some((record) =>
                      isAddressEqual(record.address, active.address),
                    )
                      ? undefined
                      : () => remember(active)
                  }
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
                  ["Network", "Local Hardhat"],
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
