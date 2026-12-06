import { timingSafeEqual } from "node:crypto";

/** Constant-time check of the x-icl-key header against the expected secret. */
export function checkApiKey(request: Request, expected: string | undefined): boolean {
  const given = request.headers.get("x-icl-key");
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });
export const badRequest = (detail: unknown) => Response.json({ error: "bad_request", detail }, { status: 400 });
