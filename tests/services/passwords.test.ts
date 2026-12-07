import { describe, expect, test } from "vitest";
import { checkNewPassword, hashPassword, verifyPassword } from "@/services/passwords";
import { ValidationError } from "@/services/errors";

describe("passwords", () => {
  test("hashes are salted scrypt strings, never the password itself", async () => {
    const a = await hashPassword("pass123");
    const b = await hashPassword("pass123");
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(a).not.toContain("pass123");
    expect(a).not.toBe(b);
  });

  test("only the right password verifies", async () => {
    const hash = await hashPassword("pass123");
    expect(await verifyPassword("pass123", hash)).toBe(true);
    expect(await verifyPassword("pass124", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
  });

  test("an account without a password, or a damaged hash, never verifies", async () => {
    expect(await verifyPassword("x", null)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
    expect(await verifyPassword("x", "scrypt$16384$8$1$$")).toBe(false);
  });

  test("new passwords need at least 8 characters", () => {
    expect(() => checkNewPassword("1234567")).toThrow(ValidationError);
    try {
      checkNewPassword("1234567");
    } catch (e) {
      expect((e as ValidationError).code).toBe("weak_password");
    }
    expect(() => checkNewPassword("12345678")).not.toThrow();
  });
});
