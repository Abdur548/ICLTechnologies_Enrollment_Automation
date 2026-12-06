export function Notice({ error, ok }: { error?: string | string[]; ok?: string | string[] }) {
  const first = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);
  return (
    <>
      {first(error) && <p className="notice error" role="alert">{first(error)}</p>}
      {first(ok) && <p className="notice ok" role="status">{first(ok)}</p>}
    </>
  );
}

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
