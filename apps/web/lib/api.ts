import type { Address, Hash, Hex } from "viem";
import type { DraftTerms } from "../server/schema";

export type TenderRecord = {
  address: Address;
  title: string;
  quantity?: number;
};
export type DraftRecord = {
  id: string;
  terms: DraftTerms;
  revision: number;
  specificationId: string | null;
  specificationHash: Hash | null;
  deploymentHash: Hash | null;
  prepared: boolean;
};
export type TenderDocument = {
  id: string;
  filename: string;
  purpose: "specification" | "delivery" | "dispute";
};
export type Activity = {
  indexedThrough: string | null;
  events: {
    name: string;
    blockNumber: string;
    transactionHash: Hash;
    logIndex: number;
  }[];
};

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  options?: { method: "POST" | "PATCH" | "DELETE"; data?: unknown },
): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method: options?.method,
    headers:
      options?.data !== undefined
        ? { "Content-Type": "application/json" }
        : undefined,
    body:
      options?.data !== undefined ? JSON.stringify(options.data) : undefined,
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new ApiError(
      response.status,
      data.error ?? "The workspace service is unavailable.",
    );
  return data as T;
}

export async function uploadDocument(
  file: File,
  target:
    | { purpose: "specification"; draftId: string }
    | { purpose: "delivery" | "dispute"; tenderAddress: Address },
) {
  const mime =
    file.type ||
    (file.name.toLowerCase().endsWith(".md") ? "text/markdown" : "text/plain");
  const { id, url } = await api<{ id: string; url: string }>(
    "documents/upload",
    {
      method: "POST",
      data: { ...target, filename: file.name, mime, size: file.size },
    },
  );
  const response = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": mime },
    body: file,
    credentials: "omit",
  });
  if (!response.ok)
    throw new Error("The document could not be uploaded to private storage.");
  const verified = await api<{ digest: Hex; revision?: number }>(
    `documents/${id}/complete`,
    { method: "POST" },
  );
  return { ...verified, id };
}

const key = (id: string) => `tender-seal:deployment:${id}`;

export function savePendingHash(id: string, hash: Hash) {
  try {
    localStorage.setItem(key(id), hash);
  } catch {
    /* Server registration can still proceed. */
  }
}

export function pendingHash(id: string) {
  try {
    return localStorage.getItem(key(id)) ?? "";
  } catch {
    return "";
  }
}

export function clearPendingHash(id: string) {
  try {
    localStorage.removeItem(key(id));
  } catch {
    /* The server remains authoritative. */
  }
}
