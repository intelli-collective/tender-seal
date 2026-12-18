import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { requireEnv } from "./db";
import { HttpError } from "./http";

export const maximumDocumentSize = 10 * 1024 * 1024;
export const allowedMime = [
  "application/pdf",
  "text/plain",
  "text/markdown",
  "image/png",
  "image/jpeg",
] as const;
const expiration = 180;

let client: S3Client | undefined;
function storage() {
  const endpoint = process.env.S3_ENDPOINT;
  return (client ??= new S3Client({
    endpoint,
    region: requireEnv("S3_REGION"),
    forcePathStyle: Boolean(endpoint),
    credentials: process.env.S3_ACCESS_KEY_ID
      ? {
          accessKeyId: requireEnv("S3_ACCESS_KEY_ID"),
          secretAccessKey: requireEnv("S3_SECRET_ACCESS_KEY"),
        }
      : undefined,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  }));
}

const bucket = () => requireEnv("S3_BUCKET");
const staging = (id: string) => `staging/${id}`;
const verified = (id: string) => `verified/${id}`;

export async function initializeBucket() {
  try {
    await storage().send(new HeadBucketCommand({ Bucket: bucket() }));
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } })
      .$metadata?.httpStatusCode;
    if (status !== 404) throw error;
    const region = requireEnv("S3_REGION");
    await storage().send(
      new CreateBucketCommand({
        Bucket: bucket(),
        CreateBucketConfiguration:
          region === "us-east-1"
            ? undefined
            : {
                LocationConstraint: region as NonNullable<
                  ConstructorParameters<
                    typeof CreateBucketCommand
                  >[0]["CreateBucketConfiguration"]
                >["LocationConstraint"],
              },
      }),
    );
  }
}

export function uploadUrl(id: string, mime: string, size: number) {
  const command = new PutObjectCommand({
    Bucket: bucket(),
    Key: staging(id),
    ContentType: mime,
    ContentLength: size,
  });
  return getSignedUrl(storage(), command, {
    expiresIn: expiration,
    signableHeaders: new Set(["content-type", "content-length"]),
  });
}

export async function readUpload(id: string, mime: string, size: number) {
  const result = await storage()
    .send(new GetObjectCommand({ Bucket: bucket(), Key: staging(id) }))
    .catch((error) => {
      if (error.name === "NoSuchKey")
        throw new HttpError(409, "Upload the document before completing it.");
      throw error;
    });
  if (
    !result.Body ||
    result.ContentLength !== size ||
    result.ContentType !== mime
  ) {
    if (result.Body && "destroy" in result.Body) result.Body.destroy();
    throw new HttpError(
      422,
      "Stored document does not match its declared size or type.",
    );
  }

  const bytes = await result.Body.transformToByteArray();
  if (bytes.length !== size || !matchesMime(bytes, mime)) {
    throw new HttpError(
      422,
      "The document contents do not match the declared file type.",
    );
  }
  return bytes;
}

function matchesMime(bytes: Uint8Array, mime: string) {
  const data = Buffer.from(bytes);
  if (mime === "application/pdf")
    return data.subarray(0, 5).toString() === "%PDF-";
  if (mime === "image/png")
    return data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  if (mime === "image/jpeg")
    return data.subarray(0, 3).toString("hex") === "ffd8ff";
  if (data.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

export async function storeVerified(id: string, bytes: Uint8Array) {
  await storage().send(
    new PutObjectCommand({
      Bucket: bucket(),
      Key: verified(id),
      Body: bytes,
      ContentLength: bytes.length,
      ContentType: "application/octet-stream",
    }),
  );
}

export async function removeStaging(id: string) {
  await storage().send(
    new DeleteObjectCommand({ Bucket: bucket(), Key: staging(id) }),
  );
}

export function downloadUrl(id: string, filename: string) {
  const attachment = `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/[!'()*]/g, (value) => `%${value.charCodeAt(0).toString(16)}`)}`;
  return getSignedUrl(
    storage(),
    new GetObjectCommand({
      Bucket: bucket(),
      Key: verified(id),
      ResponseContentDisposition: attachment,
      ResponseContentType: "application/octet-stream",
      ResponseCacheControl: "private, no-store",
    }),
    { expiresIn: expiration },
  );
}
