import { describe, expect, it } from "vitest";
import { CsvReader } from "./csv.js";

const readAll = (chunks: string[]) => {
  const r = new CsvReader();
  const out = chunks.flatMap((c) => r.push(c));
  return [...out, ...r.end()];
};

describe("CsvReader (the Overture extract's dialect)", () => {
  it("reads plain records and an empty field as null", () => {
    expect(readAll(["a,b,c\n1,,3\n"])).toEqual([["a", "b", "c"], ["1", null, "3"]]);
  });

  it("keeps commas, doubled quotes and line breaks inside a quoted field", () => {
    expect(readAll(['id,name\nx,"Joe""s Tire, Tow\nand Repair"\n'])).toEqual([
      ["id", "name"],
      ["x", 'Joe"s Tire, Tow\nand Repair'],
    ]);
  });

  it("an empty quoted field is an empty string, not null", () => {
    expect(readAll(['a,b\n"",x\n'])).toEqual([["a", "b"], ["", "x"]]);
  });

  it("gives the same records whatever the chunk boundaries — including a split doubled quote", () => {
    const text = 'id,name,zip\nx,"A ""B"", C",62701\r\ny,plain,\n';
    const whole = readAll([text]);
    for (let cut = 1; cut < text.length; cut++) expect(readAll([text.slice(0, cut), text.slice(cut)])).toEqual(whole);
    expect(whole).toEqual([["id", "name", "zip"], ["x", 'A "B", C', "62701"], ["y", "plain", null]]);
  });

  it("reads a last record with no trailing line break", () => {
    expect(readAll(["a,b\n1,2"])).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("refuses input that ends inside a quoted field", () => {
    const r = new CsvReader();
    r.push('a\n"unterminated');
    expect(() => r.end()).toThrow(/inside a quoted field/);
  });
});
