import { ZodError } from "zod";
import { listActivity } from "../../../server/activity";
import {
  getSession,
  issueNonce,
  logout,
  verifySignIn,
} from "../../../server/auth";
import {
  completeUpload,
  getDownload,
  listDocuments,
  requestUpload,
} from "../../../server/documents";
import {
  HttpError,
  idSchema,
  respond,
  verifyOrigin,
  walletAddress,
} from "../../../server/http";
import {
  createDraft,
  discardDraft,
  getDraft,
  getTender,
  getTenders,
  listDrafts,
  prepareDraft,
  recordDeployment,
  registerTender,
  releaseDeployment,
  updateDraft,
} from "../../../server/tenders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: Request, context: Context) {
  try {
    const { path } = await context.params;
    const [resource, id, action] = path;
    if (path.length > 3) throw new HttpError(404, "API route not found.");
    const method = request.method;
    if (method !== "GET") verifyOrigin(request);
    if (resource === "auth" && path.length === 2) {
      if (id === "session" && method === "GET") {
        const session = await getSession();
        return respond({ wallet: session?.wallet ?? null });
      }
      if (id === "nonce" && method === "POST") return await issueNonce(request);
      if (id === "verify" && method === "POST")
        return await verifySignIn(request);
      if (id === "logout" && method === "POST") return await logout();
    }
    if (resource === "tender-drafts") {
      if (!id && method === "GET") return await listDrafts();
      if (!id && method === "POST") return await createDraft(request);
      if (id && !action && method === "GET")
        return await getDraft(idSchema.parse(id));
      if (id && !action && method === "DELETE")
        return await discardDraft(idSchema.parse(id));
      if (id && !action && method === "PATCH")
        return await updateDraft(request, idSchema.parse(id));
      if (id && method === "POST") {
        if (action === "prepare")
          return await prepareDraft(request, idSchema.parse(id));
        if (action === "deployment")
          return await recordDeployment(request, idSchema.parse(id));
        if (action === "release")
          return await releaseDeployment(request, idSchema.parse(id));
      }
    }
    if (resource === "tenders") {
      if (!id && method === "GET") return await getTenders();
      if (id === "register" && !action && method === "POST")
        return await registerTender(request);
      if (id && method === "GET") {
        const address = walletAddress.parse(id);
        if (!action) return await getTender(address);
        if (action === "activity") return await listActivity(address);
        if (action === "documents") return await listDocuments(address);
      }
    }
    if (resource === "documents") {
      if (id === "upload" && !action && method === "POST")
        return await requestUpload(request);
      if (id && action === "complete" && method === "POST")
        return await completeUpload(idSchema.parse(id));
      if (id && action === "download" && method === "GET")
        return await getDownload(idSchema.parse(id));
    }
    throw new HttpError(404, "API route not found.");
  } catch (error) {
    if (error instanceof HttpError)
      return respond({ error: error.message }, error.status);
    if (error instanceof ZodError)
      return respond(
        { error: error.issues[0]?.message ?? "Invalid input." },
        422,
      );
    console.error(
      "TenderSeal API request failed",
      error instanceof Error ? error.name : typeof error,
    );
    return respond(
      { error: "The workspace service could not complete this request." },
      503,
    );
  }
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;

export const DELETE = handle;
