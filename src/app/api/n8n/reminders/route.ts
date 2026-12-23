import { getDb } from "@/db/client";
import { checkApiKey, unauthorized } from "@/lib/api-key";
import { dueReminderJobs } from "@/services/reminders";
import { checkDuePayments } from "@/services/safepay/sync";

/** Checking payments may take 20 seconds, and the last check it started a little longer. */
export const maxDuration = 60;

/**
 * GET /api/n8n/reminders: reminders due now that haven't been recorded as sent. It first asks
 * Safepay about card payments, so that nobody who has just paid is chased. Whatever goes wrong
 * there, the reminders still go out.
 */
export async function GET(request: Request) {
  if (!checkApiKey(request, process.env.N8N_API_KEY)) return unauthorized();
  const db = getDb();
  await checkDuePayments(db, new Date()).catch((e: unknown) => console.error("Card payments could not be checked", e));
  return Response.json({ jobs: await dueReminderJobs(db, new Date()) });
}
