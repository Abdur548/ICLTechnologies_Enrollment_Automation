"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

/** Loads the page again until Safepay has confirmed the payment: often at first, and for two minutes at most. */
export function KeepChecking() {
  const router = useRouter();
  const since = useRef<number | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  const [checking, startChecking] = useTransition();
  useEffect(() => {
    if (checking || gaveUp) return; // one at a time, however slowly Safepay answers
    since.current ??= Date.now();
    const waited = Date.now() - since.current;
    const timer = setTimeout(
      () => (waited < 120_000 ? startChecking(() => router.refresh()) : setGaveUp(true)),
      waited < 30_000 ? 3_000 : waited < 120_000 ? 10_000 : 0,
    );
    return () => clearTimeout(timer);
  }, [checking, gaveUp, router]);
  return (
    <p role="status">
      {gaveUp
        ? "Safepay hasn't confirmed your payment yet. You can close this page: your dashboard updates as soon as it does."
        : "This usually takes a few seconds. Keep this page open."}
    </p>
  );
}
