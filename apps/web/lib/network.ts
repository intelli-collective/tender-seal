import { hardhat, sepolia } from "viem/chains";

export const tenderChain =
  process.env.NEXT_PUBLIC_TENDER_CHAIN === "sepolia" ? sepolia : hardhat;
export const publicRpcUrl =
  process.env.NEXT_PUBLIC_RPC_URL ??
  (tenderChain.id === hardhat.id ? "http://127.0.0.1:8545" : undefined);
