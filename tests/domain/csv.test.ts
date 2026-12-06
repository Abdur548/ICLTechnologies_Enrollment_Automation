import { describe, expect, test } from "vitest";
import { parseLeadsCsv } from "@/domain/csv";

describe("parseLeadsCsv", () => {
  test("reads quoted names, mixed-case headers and reports bad lines by number", () => {
    const text = 'Name,EMAIL,Phone\n"Khan, Ali",ali@example.com,\nNoContact,,\nSara,,0300 1234567\n';
    expect(parseLeadsCsv(text, "PK")).toEqual({
      rows: [
        { name: "Khan, Ali", email: "ali@example.com", phone: null },
        { name: "Sara", email: null, phone: "+923001234567" },
      ],
      errors: [{ line: 3, message: "Needs an email or a valid phone number" }],
    });
  });
  test("columns can come in any order", () => {
    expect(parseLeadsCsv("phone,name\n07911 123456,Bob\n", "GB").rows).toEqual([{ name: "Bob", email: null, phone: "+447911123456" }]);
  });
  test("a missing name column is an error on line 1", () => {
    expect(parseLeadsCsv("email,phone\na@b.com,\n", "GB")).toEqual({ rows: [], errors: [{ line: 1, message: "The first row must have a name column" }] });
  });
  test("a row without a name is reported", () => {
    expect(parseLeadsCsv("name,email\n,a@b.com\n", "GB").errors).toEqual([{ line: 2, message: "Missing name" }]);
  });
});
