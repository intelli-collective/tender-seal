import { z } from "zod";
import { isAddress, type Address } from "viem";
import { requireEnv } from "./db";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const walletAddress = z
  .string()
  .refine((value) => isAddress(value))
  .transform((value) => value.toLowerCase() as Address);
export const idSchema = z.uuid();
export const hashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value) => value.toLowerCase() as `0x${string}`);

export function appOrigin() {
  return new URL(requireEnv("APP_ORIGIN"));
}

export function verifyOrigin(request: Request) {
  if (request.headers.get("origin") !== appOrigin().origin)
    throw new HttpError(403, "Request origin is not allowed.");
}

export async function json<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<z.infer<T>> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw new HttpError(415, "Use application/json.");
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 32_768) {
        await reader.cancel();
        throw new HttpError(413, "Request body is too large.");
      }
      chunks.push(value);
    }
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
  return schema.parse(value);
}

export function respond(data: unknown, status = 200) {
  return new Response(
    JSON.stringify(data, (_, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
    {
      status,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
      },
    },
  );
}
