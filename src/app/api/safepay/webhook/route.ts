import { getDb } from "@/db/client";
import { handleNotification } from "@/services/safepay/webhook";

/** POST /api/safepay/webhook: Safepay's notifications, for every academy. The signature covers the body exactly as it was sent. */
export async function POST(request: Request) {
  const status = await handleNotification(getDb(), await request.text(), request.headers.get("x-sfpy-signature"));
  return new Response(null, { status });
}
