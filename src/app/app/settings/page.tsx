import { redirect } from "next/navigation";
import { Notice, one, type SearchParams } from "@/components/Notice";
import { requireStaff } from "@/lib/staff";
import { safepayConnection } from "@/services/safepay/connection";
import { connectSafepayAction, disconnectSafepayAction, saveSettingsAction } from "../actions";

type Connection = Awaited<ReturnType<typeof safepayConnection>>;

/** `lost`: Safepay no longer lets us into the account they want to leave, so ask whether it is over. */
function CardPayments({ connection: { state, env, publicKeyEnd, notificationUrl }, lost }: { connection: Connection; lost: boolean }) {
  if (state === "off") return <p className="muted">Card payments aren&apos;t switched on for this site yet. Contact ICL.</p>;
  const live = env === "production";
  const address = (
    <>
      <code className="link">{notificationUrl}</code>{" "}
      (Developers &gt; Endpoints, version 2.0.0, every payment and subscription event)
    </>
  );
  if (state === "connected") {
    return (
      <>
        <p>
          <span className={`badge ${live ? "ok" : "warn"}`}>{live ? "Connected (live)" : "Connected (test)"}</span>{" "}
          Public key ending <strong>{publicKeyEnd}</strong>.
        </p>
        <p className="muted">
          {live ? "Students pay by card, and the money goes straight to your Safepay account." : "Only Safepay's test cards work, and no real money moves."}
        </p>
        <p className="muted">Safepay tells us about payments at {address}.</p>
        <details open={lost}>
          <summary>Enter new keys</summary>
          <form action={connectSafepayAction} className="stack">
            <Keys />
            <label>Shared secret (leave empty to keep the one we have)
              <input type="password" name="webhookSecret" autoComplete="off" />
            </label>
            {lost && <CancelledThere />}
            <button>Save new keys</button>
          </form>
        </details>
        <form action={disconnectSafepayAction} className="stack">
          {lost && <CancelledThere />}
          <button className="secondary">Disconnect Safepay</button>
        </form>
      </>
    );
  }
  return (
    <form action={connectSafepayAction} className="stack">
      <p>
        Connect your academy&apos;s own Safepay account, and students pay by card when they enroll. The money goes straight to
        you: ICL never holds it.
      </p>
      <Keys />
      <label>Shared secret{live ? "" : " (not needed while testing)"}
        <input type="password" name="webhookSecret" required={live} autoComplete="off" />
      </label>
      <p className="muted">To get it, add this address in Safepay: {address}. Then open Details beside it.</p>
      <button>Connect Safepay</button>
    </form>
  );
}

function CancelledThere() {
  return (
    <label className="check">
      <input type="checkbox" name="cancelledThere" /> The old Safepay account is closed, or I&apos;ve cancelled its automatic payments there
    </label>
  );
}

function Keys() {
  return (
    <>
      <label>Public key <input name="publicKey" required autoComplete="off" spellCheck={false} /></label>
      <label>Secret key <input type="password" name="secretKey" required autoComplete="off" /></label>
      <p className="muted">Both are under Developers in your Safepay dashboard. We check them with Safepay, then store them encrypted.</p>
    </>
  );
}

export default async function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const { actor, academy, db } = await requireStaff();
  if (actor.role !== "owner") redirect("/app");
  const sp = await searchParams;
  const connection = academy.country === "PK" && academy.currency === "PKR" ? await safepayConnection(db, actor) : null;
  return (
    <>
      <h1>Settings</h1>
      <Notice error={sp.error} ok={sp.ok} />
      <form action={saveSettingsAction} className="stack card">
        <p>
          WhatsApp class reminders: <strong>{academy.whatsappEnabled ? "on" : "off"}</strong>.{" "}
          <span className="muted">A paid add-on that ICL sets up with your WhatsApp Business number. Contact ICL to change it.</span>
        </p>
        <label>Link to your terms and privacy notice (shown when students enroll)
          <input type="url" name="termsUrl" defaultValue={academy.termsUrl ?? ""} />
        </label>
        <p className="muted">Public sign-up link: <code>/join/{academy.slug}</code></p>
        <button>Save settings</button>
      </form>
      {connection && (
        <>
          <h2>Card payments (Safepay)</h2>
          <div className="card"><CardPayments connection={connection} lost={one(sp.lost) === "1"} /></div>
        </>
      )}
    </>
  );
}
