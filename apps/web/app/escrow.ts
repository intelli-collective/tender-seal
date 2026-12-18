import {
  createPublicClient,
  encodeAbiParameters,
  getAddress,
  http,
  isAddress,
  isAddressEqual,
  keccak256,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { publicRpcUrl, tenderChain } from "../lib/network";
import { tenderAbi } from "../generated/tender-escrow";

export const rpc = createPublicClient({
  chain: tenderChain,
  transport: http(publicRpcUrl),
});

export const stages = [
  "Bidding open",
  "Reveal open",
  "Awaiting award",
  "Awaiting funding",
  "Awaiting delivery",
  "Delivery review",
  "Dispute open",
  "Settled",
] as const;

export const outcomes = [
  "",
  "No valid bids",
  "Funding expired",
  "Supplier credited",
  "Buyer refunded",
];

export async function loadTender(address: Address, account?: Address) {
  const block = await rpc.getBlock();
  const call = { address, abi: tenderAbi, blockNumber: block.number } as const;
  const bytecode = await rpc.getCode({ address, blockNumber: block.number });
  if (!bytecode || bytecode === "0x")
    throw new Error("No tender contract was found at that address.");
  const [
    stage,
    buyer,
    arbiter,
    suppliers,
    specificationHash,
    terms,
    winner,
    winningAmount,
    escrowHeld,
    deliveryDeadline,
    reviewDeadline,
    arbitrationDeadline,
    deliveryEvidence,
    disputeEvidence,
    outcome,
    credit,
  ] = await Promise.all([
    rpc.readContract({ ...call, functionName: "stage" }),
    rpc.readContract({ ...call, functionName: "buyer" }),
    rpc.readContract({ ...call, functionName: "arbiter" }),
    rpc.readContract({ ...call, functionName: "getSuppliers" }),
    rpc.readContract({ ...call, functionName: "specificationHash" }),
    rpc.readContract({ ...call, functionName: "terms" }),
    rpc.readContract({ ...call, functionName: "winner" }),
    rpc.readContract({ ...call, functionName: "winningAmount" }),
    rpc.readContract({ ...call, functionName: "escrowHeld" }),
    rpc.readContract({ ...call, functionName: "deliveryDeadline" }),
    rpc.readContract({ ...call, functionName: "reviewDeadline" }),
    rpc.readContract({ ...call, functionName: "arbitrationDeadline" }),
    rpc.readContract({ ...call, functionName: "deliveryEvidence" }),
    rpc.readContract({ ...call, functionName: "disputeEvidence" }),
    rpc.readContract({ ...call, functionName: "outcome" }),
    rpc.readContract({
      ...call,
      functionName: "credits",
      args: [account ?? zeroAddress],
    }),
  ]);

  const bids = await Promise.all(
    suppliers.map(async (supplier) => {
      const [commitment, order, amount] = await rpc.readContract({
        ...call,
        functionName: "bids",
        args: [supplier],
      });
      return { supplier, commitment, order, amount };
    }),
  );

  const [commitDeadline, revealDeadline, fundingDeadline] = terms;
  const deadlines = [
    commitDeadline,
    revealDeadline,
    fundingDeadline,
    fundingDeadline,
    deliveryDeadline,
    reviewDeadline,
    arbitrationDeadline,
  ];
  return {
    address,
    stage,
    buyer,
    arbiter,
    bids,
    specificationHash,
    winner,
    winningAmount,
    escrowHeld,
    outcome,
    credit,
    deliveryEvidence,
    disputeEvidence,
    commitDeadline,
    revealDeadline,
    fundingDeadline,
    deadline: deadlines[stage],
    timestamp: block.timestamp,
    blockNumber: block.number,
  };
}

export type Tender = Awaited<ReturnType<typeof loadTender>>;

export type BidBackup = {
  version: 1;
  chainId: number;
  tender: Address;
  supplier: Address;
  amountWei: string;
  salt: Hex;
};

export function commitmentFor(backup: BidBackup) {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "bytes32" },
      ],
      [
        BigInt(backup.chainId),
        backup.tender,
        backup.supplier,
        BigInt(backup.amountWei),
        backup.salt,
      ],
    ),
  );
}

export function prepareBackup(
  tender: Address,
  supplier: Address,
  amount: bigint,
): BidBackup {
  return {
    version: 1,
    chainId: tenderChain.id,
    tender,
    supplier,
    amountWei: amount.toString(),
    salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
  };
}

export function restoreBackup(
  source: string,
  tender: Address,
  supplier: Address,
  commitment: Hex,
) {
  const data = JSON.parse(source);
  if (
    data?.version !== 1 ||
    data.chainId !== tenderChain.id ||
    typeof data.tender !== "string" ||
    !isAddress(data.tender) ||
    !isAddressEqual(getAddress(data.tender), tender) ||
    typeof data.supplier !== "string" ||
    !isAddress(data.supplier) ||
    !isAddressEqual(getAddress(data.supplier), supplier) ||
    typeof data.amountWei !== "string" ||
    !/^[1-9][0-9]{0,77}$/.test(data.amountWei) ||
    typeof data.salt !== "string" ||
    !/^0x[0-9a-f]{64}$/i.test(data.salt)
  )
    throw new Error(
      "This backup is for a different wallet, tender, or network, or is invalid.",
    );
  if (commitmentFor(data) !== commitment)
    throw new Error("This backup does not match your on-chain commitment.");
  return data as BidBackup;
}

export function dateTime(timestamp: bigint) {
  return new Intl.DateTimeFormat("en-LK", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Colombo",
  }).format(new Date(Number(timestamp) * 1000));
}

export function shortAddress(address: Address) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
