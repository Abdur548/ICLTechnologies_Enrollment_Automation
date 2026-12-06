import { z } from "zod";
import { getDb } from "@/db/client";
import { badRequest, checkApiKey, unauthorized } from "@/lib/api-key";
import { recordSent } from "@/services/reminders";

const body = z.object({
  key: z.string().min(1),
  channel: z.enum(["email", "whatsapp"]),
  status: z.enum(["sent", "failed"]),
});

/** POST /api/n8n/sent: n8n reports what it sent, so reminders are not repeated. */
export async function POST(request: Request) {
  if (!checkApiKey(request, process.env.N8N_API_KEY)) return unauthorized();
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error.issues);
  await recordSent(getDb(), parsed.data);
  return new Response(null, { status: 204 });
}
