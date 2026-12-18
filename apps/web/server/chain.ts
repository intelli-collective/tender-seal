import { createPublicClient, http, type Address } from "viem";
import { tenderChain, publicRpcUrl } from "../lib/network";
import { tenderAbi } from "../generated/tender-escrow";
import type { DraftTerms } from "./schema";

export const chainId = tenderChain.id;
export const chain = createPublicClient({
  chain: tenderChain,
  transport: http(process.env.RPC_URL ?? publicRpcUrl),
});

export async function checkChain() {
  if ((await chain.getChainId()) !== chainId)
    throw new Error("RPC is connected to a different chain.");
}

export function contractTerms(terms: DraftTerms) {
  return {
    commitDeadline: BigInt(terms.commitDeadline),
    revealDeadline: BigInt(terms.revealDeadline),
    fundingDeadline: BigInt(terms.fundingDeadline),
    deliveryDuration: BigInt(terms.deliveryDuration),
    reviewDuration: BigInt(terms.reviewDuration),
    arbitrationDuration: BigInt(terms.arbitrationDuration),
  };
}

export async function roles(address: Address) {
  const blockNumber = (await chain.getBlock({ blockTag: "latest" })).number;
  const call = { abi: tenderAbi, address, blockNumber } as const;
  const [
    buyer,
    arbiter,
    suppliers,
    winner,
    specification,
    delivery,
    dispute,
    stage,
  ] = await Promise.all([
    chain.readContract({ ...call, functionName: "buyer" }),
    chain.readContract({ ...call, functionName: "arbiter" }),
    chain.readContract({ ...call, functionName: "getSuppliers" }),
    chain.readContract({ ...call, functionName: "winner" }),
    chain.readContract({ ...call, functionName: "specificationHash" }),
    chain.readContract({ ...call, functionName: "deliveryEvidence" }),
    chain.readContract({ ...call, functionName: "disputeEvidence" }),
    chain.readContract({ ...call, functionName: "stage" }),
  ]);
  const normalize = (wallet: Address) => wallet.toLowerCase() as Address;
  return {
    buyer: normalize(buyer),
    arbiter: normalize(arbiter),
    suppliers: suppliers.map(normalize),
    winner: normalize(winner),
    specification,
    delivery,
    dispute,
    stage,
  };
}
