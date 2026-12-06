"use client";

import { useActionState, useState, useTransition } from "react";
import { formLinkAction, importLeadsAction, type ImportState } from "../actions";

export function ImportForm() {
  const [state, action, pending] = useActionState<ImportState, FormData>(importLeadsAction, { done: false, created: 0, errors: [] });
  return (
    <form action={action} className="stack card">
      <strong>Import from a spreadsheet</strong>
      <p className="muted">Columns: <code>name</code>, <code>email</code>, <code>phone</code> (any order). Paste rows or choose a CSV file.</p>
      {state.error && <p className="notice error">{state.error}</p>}
      {state.done && (
        <div className={`notice ${state.errors.length ? "error" : "ok"}`}>
          {state.created} lead{state.created === 1 ? "" : "s"} added.
          {state.errors.length > 0 && <ul>{state.errors.map((e) => <li key={e.line}>Line {e.line}: {e.message}</li>)}</ul>}
        </div>
      )}
      <textarea name="csv" placeholder={"name,email,phone\nAli Khan,ali@example.com,0300 1234567"} />
      <input type="file" name="file" accept=".csv,text/csv" />
      <button disabled={pending}>{pending ? "Importing…" : "Import leads"}</button>
    </form>
  );
}

export function FormLinkButton({ enrollmentId }: { enrollmentId: string }) {
  const [result, setResult] = useState<{ url?: string; error?: string } | null>(null);
  const [pending, start] = useTransition();
  if (result?.url) return <code className="link">{result.url}</code>;
  return (
    <>
      <button className="secondary small" disabled={pending} onClick={() => start(async () => setResult(await formLinkAction(enrollmentId)))}>
        Get form link
      </button>
      {result?.error && <span className="muted"> {result.error}</span>}
    </>
  );
}
