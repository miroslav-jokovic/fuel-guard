import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TEXT_SIZE, DESK_QUERY, TEXT_SCALE, TEXT_SIZES, initTextSize, textScale, useTextSize } from "@/composables/useTextSize";
import { chartFont } from "@/lib/chartTheme";

/**
 * The text-size preference (TEXT-SIZE-PLAN.md D-TS1–D-TS5). The CSS sizes the page and this module
 * sizes the canvas charts, so the factors live in two places; the first case is what keeps them one
 * fact. Storage is installed by hand for the reason `useColorScheme.test.ts` gives: this repo's
 * jsdom has none.
 */
function installStorage(): Storage {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  return storage;
}

/** The stylesheet the app ships, with comments removed so prose cannot satisfy a pattern. */
const css = readFileSync(resolve(__dirname, "../style.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const percentIn = (pattern: RegExp) => {
  const value = pattern.exec(css)?.[1];
  return value === undefined ? Number.NaN : Number(value) / 100;
};

describe("useTextSize", () => {
  beforeEach(() => {
    installStorage();
    useTextSize().set(DEFAULT_TEXT_SIZE);
    delete document.documentElement.dataset.textSize;
  });

  it("states the same factors and the same desk breakpoint as style.css", () => {
    const deskBlock = new RegExp(
      `@media ${DESK_QUERY.replace(/[()]/g, "\\$&")}\\s*\\{\\s*html:not\\(\\[data-text-size="compact"\\]\\)\\s*\\{\\s*font-size:\\s*([\\d.]+)%`,
    );
    expect(percentIn(deskBlock)).toBe(TEXT_SCALE.standard);
    expect(percentIn(/html\[data-text-size="large"\]\s*\{\s*font-size:\s*([\d.]+)%/)).toBe(TEXT_SCALE.large);
    // Compact is the browser's own size: nothing in the stylesheet sets the root anywhere else.
    expect(css.match(/^\s*font-size:\s*[\d.]+%/gm)).toHaveLength(2);
    expect(TEXT_SCALE.compact).toBe(1);
    expect(TEXT_SIZES).toEqual(["compact", "standard", "large"]);
  });

  it("defaults to Standard at 112.5 %, and Compact is the old 100 % look", () => {
    expect(useTextSize().size.value).toBe("standard");
    expect(TEXT_SCALE.standard).toBe(1.125);
    expect(TEXT_SCALE.compact).toBe(1);
  });

  it("writes the choice onto <html> and remembers anything but the default", () => {
    const { set, size } = useTextSize();
    set("large");
    expect(document.documentElement.dataset.textSize).toBe("large");
    expect(localStorage.getItem("fg.text-size")).toBe("large");
    expect(size.value).toBe("large");

    set("standard");
    expect(document.documentElement.dataset.textSize).toBe("standard");
    expect(localStorage.getItem("fg.text-size")).toBeNull();
  });

  it("replays the stored choice before mount", () => {
    useTextSize().set("compact");
    delete document.documentElement.dataset.textSize;
    initTextSize();
    expect(document.documentElement.dataset.textSize).toBe("compact");
  });

  it("still applies the choice for the session when storage throws", () => {
    const failing = installStorage();
    vi.spyOn(failing, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    useTextSize().set("large");
    expect(document.documentElement.dataset.textSize).toBe("large");
    expect(textScale.value).toBe(1.25);
  });

  it("grows chart text with the choice, read at draw time rather than when the options were built", () => {
    const font = chartFont(11, 600);
    useTextSize().set("compact");
    expect(font.size).toBe(11);
    useTextSize().set("large");
    expect(font.size).toBe(13.75);
    expect(font.weight).toBe(600);
  });

  it("keeps Standard at the browser's size below a desk, as the stylesheet does, but honours Large there", async () => {
    vi.resetModules();
    const listeners: ((e: { matches: boolean }) => void)[] = [];
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.push(fn),
    }));
    const narrow = await import("@/composables/useTextSize");
    expect(narrow.textScale.value).toBe(1);
    narrow.useTextSize().set("large");
    expect(narrow.textScale.value).toBe(1.25);
    narrow.useTextSize().set("standard");
    listeners.forEach((fn) => fn({ matches: true }));
    expect(narrow.textScale.value).toBe(1.125);
    vi.unstubAllGlobals();
  });
});
