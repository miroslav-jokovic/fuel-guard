import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileStyle, parse } from "@vue/compiler-sfc";
import { describe, expect, it } from "vitest";

/**
 * The mark's spark turns when a parent `.group` is hovered. Written once as `:global(.group:hover) …`,
 * Vue compiled it to a bare `.group:hover` that rotated every hovered `.group` in the product — a
 * dispatch board row turned under the pointer and swallowed the click (CI tutorial check, 2026-11-30).
 * So every compiled rule that names `.group:hover` must also name the spark.
 */
describe("AssistantMark styles", () => {
  it("never compiles a rule that transforms a hovered .group itself", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "AssistantMark.vue"), "utf8");
    const { descriptor } = parse(source);
    const css = descriptor.styles
      .map((s) => compileStyle({ source: s.content, id: "data-v-test", scoped: s.scoped, filename: "AssistantMark.vue" }).code)
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));
    const hovered = selectors.filter((s) => s.includes(".group:hover"));
    expect(hovered.length).toBeGreaterThan(0);
    for (const s of hovered) expect(s).toContain("assistant-mark__spark");
  });
});
