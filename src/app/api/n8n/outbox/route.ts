import { getDb } from "@/db/client";
import { checkApiKey, unauthorized } from "@/lib/api-key";
import { readOutbox } from "@/services/outbox";

/** GET /api/n8n/outbox?after=<id>&limit=<1-500>: message jobs queued after a cursor. */
export async function GET(request: Request) {
  if (!checkApiKey(request, process.env.N8N_API_KEY)) return unauthorized();
  const url = new URL(request.url);
  const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? 100) || 100));
  return Response.json({ jobs: await readOutbox(getDb(), after, limit) });
}
