import { z } from "zod";
import { getDb } from "@/db/client";
import { badRequest, checkApiKey, unauthorized } from "@/lib/api-key";
import { NotFoundError } from "@/services/errors";
import { recordInstalmentPayment } from "@/services/payments";

const body = z.object({
  enrollmentId: z.string().uuid(),
  instalmentNumber: z.number().int().min(1),
  externalRef: z.string().min(1),
});

/** POST /api/payments/confirmed: the payment service reports a paid instalment. Safe to repeat. */
export async function POST(request: Request) {
  if (!checkApiKey(request, process.env.PAYMENTS_API_KEY)) return unauthorized();
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error.issues);
  try {
    const { enrollmentId, instalmentNumber, externalRef } = parsed.data;
    return Response.json(await recordInstalmentPayment(getDb(), "payment_service", { enrollmentId, number: instalmentNumber, externalRef }));
  } catch (e) {
    if (e instanceof NotFoundError) return Response.json({ error: "not_found" }, { status: 404 });
    throw e;
  }
}
