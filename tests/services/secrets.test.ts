import { beforeEach, describe, expect, test, vi } from "vitest";
import { openSecret, sealSecret } from "@/services/secrets";

beforeEach(() => vi.stubEnv("SECRETS_KEY", Buffer.alloc(32, 7).toString("base64")));

describe("stored secrets", () => {
  test("open again only for the academy they were sealed for", () => {
    const sealed = sealSecret("k", "academy-a");
    expect(openSecret(sealed, "academy-a")).toBe("k");
    expect(() => openSecret(sealed, "academy-b")).toThrow();
  });
  test("never look the same twice, and don't open once changed", () => {
    const sealed = sealSecret("the-secret", "a");
    expect(sealed).not.toContain("the-secret");
    expect(sealSecret("the-secret", "a")).not.toBe(sealed);
    for (let i = 0; i < sealed.length; i++) {
      const changed = sealed.slice(0, i) + (sealed[i] === "A" ? "B" : "A") + sealed.slice(i + 1);
      let opened: string | null = null;
      try {
        opened = openSecret(changed, "a");
      } catch {
        // refused, as it should be
      }
      // The last base64 character of a part can hold unused bits: a change there alters nothing.
      if (opened !== null) expect(opened).toBe("the-secret");
    }
    expect(() => openSecret("rubbish", "a")).toThrow();
  });
  test("need this site's key", () => {
    const sealed = sealSecret("k", "a");
    vi.stubEnv("SECRETS_KEY", Buffer.alloc(32, 8).toString("base64"));
    expect(() => openSecret(sealed, "a")).toThrow();
    for (const wrong of ["", "short", undefined]) {
      vi.stubEnv("SECRETS_KEY", wrong);
      expect(() => sealSecret("k", "a")).toThrow(/SECRETS_KEY/);
    }
  });
});
