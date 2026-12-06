import Papa from "papaparse";
import { normalizePhone, type Country } from "./people";

export type LeadRow = { name: string; email: string | null; phone: string | null };
export type LineError = { line: number; message: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lines are numbered as a spreadsheet shows them: the header is line 1. */
export function parseLeadsCsv(text: string, defaultCountry: Country): { rows: LeadRow[]; errors: LineError[] } {
  const parsed = Papa.parse<string[]>(text.trim(), { skipEmptyLines: false });
  const [header = [], ...lines] = parsed.data;
  const col = (name: string) => header.findIndex((h) => h.trim().toLowerCase() === name);
  const [iName, iEmail, iPhone] = [col("name"), col("email"), col("phone")];
  if (iName < 0) return { rows: [], errors: [{ line: 1, message: "The first row must have a name column" }] };

  const rows: LeadRow[] = [];
  const errors: LineError[] = [];
  lines.forEach((cells, i) => {
    const line = i + 2;
    if (cells.every((c) => c.trim() === "")) return;
    const get = (idx: number) => (idx >= 0 ? (cells[idx] ?? "").trim() : "");
    const name = get(iName);
    const rawEmail = get(iEmail).toLowerCase();
    const rawPhone = get(iPhone);
    if (!name) return errors.push({ line, message: "Missing name" });
    const email = EMAIL.test(rawEmail) ? rawEmail : null;
    const phone = rawPhone ? normalizePhone(rawPhone, defaultCountry) : null;
    if (!email && !phone) return errors.push({ line, message: "Needs an email or a valid phone number" });
    rows.push({ name, email, phone });
  });
  return { rows, errors };
}
