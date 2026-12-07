"use client";

import { useEffect, useState } from "react";
import { countdownText } from "@/domain/countdown";

/** A live "Starts in …" for a class, ticking every second once the page is in the browser. */
export function Countdown({ startsAt }: { startsAt: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="countdown" role="timer">
      {now === null ? "" : countdownText(new Date(startsAt).getTime() - now)}
    </span>
  );
}
