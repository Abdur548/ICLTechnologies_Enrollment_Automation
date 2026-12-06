import { getDb } from "@/db/client";
import { checkApiKey, unauthorized } from "@/lib/api-key";
import { dueReminderJobs } from "@/services/reminders";

/** GET /api/n8n/reminders: reminders due now that haven't been recorded as sent. */
export async function GET(request: Request) {
  if (!checkApiKey(request, process.env.N8N_API_KEY)) return unauthorized();
  return Response.json({ jobs: await dueReminderJobs(getDb(), new Date()) });
}
