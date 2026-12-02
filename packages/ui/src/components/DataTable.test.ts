import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import DataTable, { type DataTableColumn } from "./DataTable.vue";
import { ROW_TONE_CARD, ROW_TONE_ROW } from "./rowTone";
import badge from "./AppBadge.vue?raw";

/**
 * jsdom has no `matchMedia`, so `useMediaQuery` reports false and DataTable renders its NARROW card
 * branch by default. That is a sensible default for a test environment with no viewport — but the
 * alignment rules below are about a table, and a card view has no `<th>` to align. So the wide path
 * has to say so explicitly.
 *
 * Worth stating because it bit on the way in: adding the card view turned five green alignment tests
 * red without touching a line of alignment code. They were right to fail — they had silently stopped
 * testing a table.
 */
function setViewport(wide: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: wide,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

/**
 * Column alignment (D-DS1).
 *
 * These exist because the defect they pin was invisible to every other check. `alignCls` used to
 * fall through to `text-center`, and `apps/web/CLAUDE.md` instructed authors to omit `align`, so
 * 376 of 387 column definitions rendered centred — money, gallons and MPG included — while the
 * component's own docstring claimed words-left/numbers-right. Reading the file did not reveal it;
 * mounting it did. Alignment is layout, so `lint:tokens` (colour) will never catch a regression
 * here. This file is the only thing that will.
 */

beforeEach(() => setViewport(true));

const mountTable = (columns: DataTableColumn[]) =>
  mount(DataTable, {
    props: {
      columns,
      rows: [{ unit: "Unit 204", gallons: 118.4, amount: "$412.86", flag: "ok" }],
      rowKey: "unit",
    },
    global: {
      stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true },
    },
  });

const headerClasses = (wrapper: ReturnType<typeof mountTable>) =>
  wrapper.findAll("thead th").map((th) => th.attributes("class") ?? "");
const cellClasses = (wrapper: ReturnType<typeof mountTable>) =>
  wrapper.findAll("tbody td").map((td) => td.attributes("class") ?? "");

describe("DataTable column alignment", () => {
  it("left-aligns a text column that declares no alignment", () => {
    const wrapper = mountTable([{ key: "unit", label: "Unit" }]);
    expect(cellClasses(wrapper)[0]).toContain("text-left");
    expect(cellClasses(wrapper)[0]).not.toContain("text-center");
  });

  it("right-aligns a numeric column and gives it tabular figures", () => {
    const wrapper = mountTable([{ key: "gallons", label: "Gallons", numeric: true }]);
    expect(cellClasses(wrapper)[0]).toContain("text-right");
    expect(cellClasses(wrapper)[0]).toContain("tabular-nums");
    expect(cellClasses(wrapper)[0]).not.toContain("text-center");
  });

  it("lets an explicit align override the default in both directions", () => {
    const wrapper = mountTable([
      { key: "unit", label: "Unit", align: "right" },
      { key: "gallons", label: "Gallons", numeric: true, align: "left" },
    ]);
    const [text, numeric] = cellClasses(wrapper);
    expect(text).toContain("text-right");
    expect(numeric).toContain("text-left");
    // an explicit align changes position only — a numeric column keeps its figures tabular
    expect(numeric).toContain("tabular-nums");
  });

  it("centres a column only when it explicitly asks, for control columns", () => {
    const wrapper = mountTable([{ key: "flag", label: "", align: "center" }]);
    expect(cellClasses(wrapper)[0]).toContain("text-center");
  });

  it("gives a header the same alignment as its column", () => {
    const wrapper = mountTable([
      { key: "unit", label: "Unit" },
      { key: "gallons", label: "Gallons", numeric: true },
      { key: "flag", label: "Flag", align: "center" },
    ]);
    expect(headerClasses(wrapper).map((c) => c.match(/text-(left|right|center)/)?.[0])).toEqual([
      "text-left",
      "text-right",
      "text-center",
    ]);
  });

  it("never centres by default, for any combination the contract allows", () => {
    const wrapper = mountTable([
      { key: "unit", label: "Unit" },
      { key: "gallons", label: "Gallons", numeric: true },
      { key: "amount", label: "Amount", numeric: true, sortable: true },
      { key: "flag", label: "Flag", cellClass: "font-medium" },
    ]);
    for (const cls of [...headerClasses(wrapper), ...cellClasses(wrapper)]) {
      expect(cls).not.toContain("text-center");
    }
  });
});

/**
 * Narrow-screen card view (phase 6).
 *
 * jsdom reports no media query matches by default, so `useMediaQuery("(min-width: 768px)")` is
 * false here and the component renders its CARD branch. That makes the narrow path the one this
 * suite exercises for free — which is the right way round, since the wide path is the one a person
 * looks at every day and the narrow one is the path nobody opens on a desktop.
 */
describe("DataTable narrow-screen card view", () => {
  beforeEach(() => setViewport(false));

  const columns: DataTableColumn[] = [
    { key: "unit", label: "Unit" },
    { key: "driver", label: "Driver" },
    { key: "gallons", label: "Gallons", numeric: true, sortable: true },
  ];
  const rows = [
    { unit: "Unit 204", driver: "Maya Chen", gallons: 118.4 },
    { unit: "Unit 118", driver: "", gallons: 96.2 },
  ];
  const mountNarrow = (props = {}) =>
    mount(DataTable, {
      props: { columns, rows, rowKey: "unit", ...props },
      global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } },
    });

  it("renders no table at all, which is the entire point", () => {
    const wrapper = mountNarrow();
    expect(wrapper.find("table").exists()).toBe(false);
    expect(wrapper.findAll("li")).toHaveLength(rows.length);
  });

  it("makes the first column the card heading, and the next three its figures, in the page's order", () => {
    const card = mountNarrow().findAll("li")[0]!;
    expect(card.get(".font-semibold").text()).toBe("Unit 204");
    // SMALL-SCREENS-PLAN.md D-SM3: column order is the one statement of importance a page has made.
    // Until 2026-11-14 the numbers were pulled out into a wrapping row and the words into a grid.
    expect(card.findAll("[data-card-figures] dt").map((dt) => dt.text())).toEqual(["Driver", "Gallons"]);
    expect(card.text()).toContain("118.4");
    // Two columns past the heading is nothing to fold away, so there is no disclosure.
    expect(card.find("[data-card-details-toggle]").exists()).toBe(false);
  });

  it("promotes a status column to the heading row, where a scan looks for it", () => {
    const withStatus: DataTableColumn[] = [...columns, { key: "status", label: "Status" }];
    const wrapper = mount(DataTable, {
      props: { columns: withStatus, rows: [{ ...rows[0], status: "Alert" }], rowKey: "unit" },
      global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } },
    });
    const card = wrapper.findAll("li")[0]!;
    // present on the card, but NOT as one of the labelled rows
    expect(card.text()).toContain("Alert");
    expect(card.findAll("dt").map((dt) => dt.text())).not.toContain("Status");
  });

  // F25 (US6b): the qualification table's first column is its expand chevron, label "". It became the
  // card's heading, so every phone card opened with an empty row holding only the chevron.
  it("puts a label-less control column on the top line and heads the card with the first named column", () => {
    const withControl: DataTableColumn[] = [{ key: "expand", label: "" }, ...columns];
    const wrapper = mount(DataTable, {
      props: { columns: withControl, rows: [rows[0]!], rowKey: "unit" },
      slots: { "cell-expand": "<button>›</button>" },
      global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } },
    });
    const card = wrapper.findAll("li")[0]!;
    const heading = card.get(".font-semibold");
    expect(heading.text()).toBe("Unit 204");
    // The chevron shares the heading's line, and is not a labelled row with an empty label.
    expect(heading.element.parentElement!.querySelector("button")?.textContent).toBe("›");
    expect(card.findAll("dt").map((dt) => dt.text())).toEqual(["Driver", "Gallons"]);
    expect(card.findAll("button")).toHaveLength(1);
  });

  it("shows an em-dash for a blank value rather than an empty row", () => {
    const card = mountNarrow().findAll("li")[1]!;
    expect(card.findAll("dd")[0]!.text()).toBe("—");
  });

  it("keeps sorting reachable, because a header is not available to carry it", () => {
    const wrapper = mountNarrow();
    const select = wrapper.find("select");
    expect(select.exists()).toBe(true);
    // one option per sortable column, plus the default
    expect(select.findAll("option")).toHaveLength(2);
    select.setValue("gallons");
    expect(wrapper.emitted("sort")?.[0]).toEqual(["gallons"]);
  });

  // 2026-10-15: Fuel Cards' default order is `assignment`, which is no column. The select was bound
  // to it, matched no option, and opened blank on a phone, with a direction arrow for an order no
  // header could show either.
  it("reads a default order that is no column as Default order, with no direction arrow", () => {
    const wrapper = mountNarrow({ sort: { key: "assignment", dir: "asc" } });
    const select = wrapper.get("select").element as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.selectedOptions[0]?.textContent).toBe("Default order");
    expect(wrapper.find('button[aria-label^="Sorted"]').exists()).toBe(false);
  });

  it("shows the chosen column and its direction once a column orders the cards", () => {
    const wrapper = mountNarrow({ sort: { key: "gallons", dir: "desc" } });
    expect((wrapper.get("select").element as HTMLSelectElement).value).toBe("gallons");
    expect(wrapper.get('button[aria-label^="Sorted"]').text()).toBe("↓");
  });

  it("keeps selection reachable", () => {
    const wrapper = mountNarrow({ selectable: true, selected: new Set<string>() });
    const box = wrapper.find('input[type="checkbox"]');
    expect(box.exists()).toBe(true);
    box.trigger("change");
    expect(wrapper.emitted("update:selected")).toBeTruthy();
  });

  it("still renders empty, error and loading states", () => {
    expect(mountNarrow({ rows: [], emptyText: "No fills yet." }).text()).toContain("No fills yet.");
    expect(mountNarrow({ error: "Could not load" }).findComponent({ name: "ErrorState" }).exists()).toBe(true);
  });
});

/**
 * The extraction net for R3b (DRIVER-ROSTER-PLAN.md §5): the narrow-screen card branch moves out of
 * `DataTable.vue` into `DataTableCards.vue`, because the component stood at 454 lines against a
 * 500-line budget and column management does not fit in the 46 that were left.
 *
 * The behavioural tests above already cover what a card SHOWS. These pin what it RENDERS — including
 * the slot forwarding, which is the part an extraction across a component boundary can quietly
 * change. Taken before the move; they must survive it unchanged.
 *
 * Two things are normalised out first, and neither is structure:
 *  - the card sort control's `listId`, which is `Math.random()` per mount. Left raw, this snapshot
 *    would have failed on its SECOND run for a reason that has nothing to do with the extraction —
 *    an intermittent CI failure built into the net meant to catch one.
 *  - whitespace inside authored HTML comments, which moves when a block changes nesting depth.
 *    Vue strips comments from production builds entirely, so their indentation is not something a
 *    reader can ever see. `<!--v-if-->` markers survive intact, because a branch that stopped
 *    rendering IS structure.
 */
const stable = (html: string): string =>
  html
    .replace(/dt-[a-z0-9]{6}-sort/g, "dt-test-sort")
    .replace(/<!--([\s\S]*?)-->/g, (_m, body: string) => `<!--${body.replace(/\s+/g, " ").trim()}-->`);
const SNAPSHOT_COLUMNS: DataTableColumn[] = [
  { key: "unit", label: "Unit", sortable: true, width: "md", cellClass: "font-medium text-ink" },
  { key: "driver", label: "Driver", width: "lg" },
  { key: "gallons", label: "Gallons", numeric: true, sortable: true },
  { key: "status", label: "Status", width: "sm" },
];

const mountSnapshot = (wide: boolean) => {
  setViewport(wide);
  return mount(DataTable, {
    props: {
      columns: SNAPSHOT_COLUMNS,
      rows: [
        { unit: "Unit 204", driver: "Marcus Reyes", gallons: 118.4, status: "ok" },
        // Every blank branch on one row: heading keeps its value, the rest fall back to the dash.
        { unit: "Unit 991", driver: "", gallons: null, status: null },
      ],
      rowKey: "unit",
      selectable: true,
      selected: new Set(["Unit 204"]),
      sort: { key: "unit", dir: "asc" },
      expanded: new Set(["Unit 204"]),
    },
    slots: {
      // A custom cell slot, so the snapshot pins that slots reach the cards and not just the table.
      "cell-status": '<span data-testid="status-slot">{{ params.row.status ?? "none" }}</span>',
      actions: '<button type="button" data-testid="row-actions">Actions</button>',
      expanded: '<div data-testid="expanded">detail</div>',
      footer: '<div data-testid="footer">pagination</div>',
    },
    global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } },
  });
};

describe("DataTable rendering, pinned across the R3b extraction", () => {
  it("renders the narrow card list unchanged", () => {
    expect(stable(mountSnapshot(false).html())).toMatchSnapshot();
  });

  it("renders the wide table unchanged", () => {
    expect(stable(mountSnapshot(true).html())).toMatchSnapshot();
  });
});

/**
 * The pinned lead column (R3b).
 *
 * These assert the EXACT class strings, which is unusual and is the point: the behaviour already
 * existed on `FuelLogPage`, `TransactionsPage` and `RejectionsPage` as byte-identical copies, and
 * the promotion is only safe if what the component emits is what those pages emitted. The literals
 * below are the ones deleted from all three, so a diff between them and this file is the proof.
 *
 * `group` on the row is the part that was easiest to lose: each page spelled its `row-class`
 * differently, and without `group` the pinned cell stops following its own row on hover — visible
 * only when a mouse is over a scrolled table, which is to say never, in review.
 */
describe("DataTable pinned lead column", () => {
  const PIN_HEADER = "sticky left-0 z-sticky-lead bg-surface-subtle border-r border-edge";
  const PIN_CELL =
    "sticky left-0 z-raised border-r border-edge bg-surface font-medium text-ink group-hover:bg-surface-subtle";

  const mountPinned = (pin: boolean) =>
    mount(DataTable, {
      props: {
        columns: [
          { key: "unit", label: "Unit", width: "sm" },
          { key: "driver", label: "Driver" },
        ] as DataTableColumn[],
        rows: [{ unit: "Unit 204", driver: "Marcus Reyes" }],
        rowKey: "unit",
        pinFirstColumn: pin,
        rowClass: () => "cursor-pointer",
      },
      global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } },
    });

  it("pins only the first column, with the classes the three pages hand-wrote", () => {
    const w = mountPinned(true);
    expect(headerClasses(w)[0]).toContain(PIN_HEADER);
    expect(cellClasses(w)[0]).toContain(PIN_CELL);
    // …and nothing else is pinned, or the whole table would stop scrolling.
    expect(headerClasses(w)[1]).not.toContain("sticky left-0");
    expect(cellClasses(w)[1]).not.toContain("sticky left-0");
  });

  it("puts `group` on every row, so the pinned cell follows its row on hover", () => {
    const rowCls = mountPinned(true).find("tbody tr").attributes("class") ?? "";
    expect(rowCls).toContain("group");
    // The page's own row class survives alongside it rather than being replaced by it.
    expect(rowCls).toContain("cursor-pointer");
  });

  it("changes nothing at all when it is not asked for", () => {
    const w = mountPinned(false);
    expect(headerClasses(w)[0]).not.toContain("sticky left-0");
    expect(cellClasses(w)[0]).not.toContain("sticky left-0");
    expect(w.find("tbody tr").attributes("class") ?? "").not.toContain("group");
  });
});

/**
 * `fill` — the table takes its parent's height instead of the viewport's (DR5, D-DR5).
 *
 * The default scroll ceiling is `max-h-[70vh]`, which is a VIEWPORT measurement: 630px on a 900px
 * screen. DR5's live-map fleet dock is a fixed 18rem band, so the default puts a 630px scroll area
 * inside a 288px box, and every row past the first 288px is clipped and unreachable — sticky header
 * and all. Nothing throws and nothing warns, which is exactly why it is pinned here.
 */
describe("DataTable fill (DR5)", () => {
  beforeEach(() => setViewport(true));

  const mountFill = (fill: boolean) =>
    mount(DataTable, {
      props: {
        columns: [{ key: "unit", label: "Unit" }] as DataTableColumn[],
        rows: [{ unit: "Unit 204" }],
        rowKey: "unit",
        fill,
      },
      global: {
        stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true },
      },
    });

  const scrollArea = (wrapper: ReturnType<typeof mountFill>) =>
    wrapper.find("table").element.parentElement?.className ?? "";

  it("defaults to the viewport ceiling, which is what every page table wants", () => {
    expect(scrollArea(mountFill(false))).toContain("max-h-[70vh]");
    expect(scrollArea(mountFill(false))).not.toContain("h-full");
  });

  it("swaps that ceiling for the parent's height when asked", () => {
    const area = scrollArea(mountFill(true));
    expect(area).toContain("h-full");
    expect(area).not.toContain("max-h-[70vh]");
    // …and it still scrolls. A box that filled its parent without scrolling would clip in silence,
    // which is the defect this prop exists to prevent rather than a different shape of it.
    expect(area).toContain("overflow-y-auto");
  });

  it("gives the card a height too, because `h-full` inside a box with none is nothing", () => {
    expect(mountFill(true).attributes("class")).toContain("h-full");
    expect(mountFill(false).attributes("class") ?? "").not.toContain("h-full");
  });
});

/**
 * A row checkbox is named by what the reader sees on the row, not by its key (DQ-INTO-DRIVERS-PLAN
 * DD2). The Drivers roster keys rows by database id, so "Select row 3f1c…" was every row's name.
 */
describe("DataTable row checkbox names", () => {
  const mountSelectable = (rows: Record<string, unknown>[], columns: DataTableColumn[]) =>
    mount(DataTable, {
      props: { columns, rows, rowKey: "id", selectable: true, selected: new Set<string>() },
      global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } },
    });

  it("names the checkbox by the first column, not by the row key", () => {
    const w = mountSelectable([{ id: "3f1c-uuid", name: "Marcus Reyes" }], [{ key: "name", label: "Name" }]);
    expect(w.find("tbody input[type=checkbox]").attributes("aria-label")).toBe("Select Marcus Reyes");
  });

  it("falls back to the key when the first column has no plain value", () => {
    const w = mountSelectable([{ id: "3f1c-uuid", name: "" }], [{ key: "name", label: "Name" }]);
    expect(w.find("tbody input[type=checkbox]").attributes("aria-label")).toBe("Select row 3f1c-uuid");
  });
});

/**
 * A list beside an open row (WARNING-DESK-V2-PLAN D-WD31, a docked side column): `cards` draws cards on a
 * wide screen, where the list beside the column is too narrow for its columns and they would scroll sideways;
 * `currentKey` marks the open row in either form, so the list says which row the detail shows.
 */
describe("DataTable beside an open row", () => {
  const columns: DataTableColumn[] = [{ key: "unit", label: "Unit" }, { key: "driver", label: "Driver" }];
  const rows = [{ unit: "Unit 204", driver: "Maya Chen" }, { unit: "Unit 118", driver: "Ana" }];
  const mountWide = (props = {}) =>
    mount(DataTable, { props: { columns, rows, rowKey: "unit", ...props }, global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } } });

  it("draws cards on a wide screen when asked, and a table when not", () => {
    setViewport(true);
    expect(mountWide().find("table").exists()).toBe(true);
    expect(mountWide({ cards: true }).find("table").exists()).toBe(false);
  });

  it("marks the open row as current, in the table and in the cards, and no other", () => {
    setViewport(true);
    const table = mountWide({ currentKey: "Unit 118" }).findAll("[aria-current='true']");
    expect(table.map((r) => r.text())).toEqual([expect.stringContaining("Unit 118")]);
    const cards = mountWide({ currentKey: "Unit 118", cards: true }).findAll("[aria-current='true']");
    expect(cards.map((r) => r.text())).toEqual([expect.stringContaining("Unit 118")]);
  });
});

describe("DataTable row tint in the badge colours (rowTone, 2026-12-01)", () => {
  const columns: DataTableColumn[] = [{ key: "unit", label: "Unit" }, { key: "driver", label: "Driver" }];
  const rows = [{ unit: "Unit 204", driver: "Maya Chen" }, { unit: "Unit 118", driver: "Ana" }, { unit: "Unit 7", driver: "Bo" }];
  const rowTone = (r: Record<string, unknown>) => (r.unit === "Unit 204" ? "danger" : r.unit === "Unit 118" ? "warning" : null);
  const mountWide = (props = {}) =>
    mount(DataTable, { props: { columns, rows, rowKey: "unit", rowTone, ...props }, global: { stubs: { RouterLink: true, AppIcon: true, TableSkeleton: true, ErrorState: true } } });
  const classesOf = (els: { text(): string; classes(): string[] }[], unit: string) => els.find((e) => e.text().includes(unit))!.classes();

  it("tints the whole table row, and leaves an untoned row on the plain hover", () => {
    setViewport(true);
    const trs = mountWide().findAll("tbody tr");
    expect(classesOf(trs, "Unit 204")).toEqual(expect.arrayContaining(["bg-danger-50/60", "hover:bg-danger-50"]));
    expect(classesOf(trs, "Unit 118")).toContain("bg-warning-50/60");
    expect(classesOf(trs, "Unit 7")).toContain("hover:bg-surface-subtle");
    expect(classesOf(trs, "Unit 7").some((c) => c.startsWith("bg-danger") || c.startsWith("bg-warning"))).toBe(false);
  });

  it("gives a phone's card the same colour as the desk's row, boxed or flat", () => {
    setViewport(false);
    const boxed = mountWide().findAll("[data-card]");
    expect(classesOf(boxed, "Unit 204")).toEqual(expect.arrayContaining(["bg-danger-50/60", "ring-danger-600/20"]));
    expect(classesOf(boxed, "Unit 204")).not.toContain("bg-surface");
    expect(classesOf(boxed, "Unit 7")).toContain("bg-surface");
    const flat = mountWide({ embedded: true }).findAll("[data-card]");
    expect(classesOf(flat, "Unit 118")).toContain("bg-warning-50/60");
  });

  it("has exactly the badge's tones, less neutral, each in the badge's own fill and edge", () => {
    const tones = [...badge.match(/tone\?:\s*([^;]+);/)![1]!.matchAll(/"([a-z]+)"/g)].map((m) => m[1]!).filter((t) => t !== "neutral");
    expect(Object.keys(ROW_TONE_CARD).sort()).toEqual([...tones].sort());
    for (const t of tones) {
      expect(badge).toContain(`bg-${t}-50 `);
      expect(ROW_TONE_CARD[t as keyof typeof ROW_TONE_CARD]).toContain(`bg-${t}-50/60`);
      expect(ROW_TONE_CARD[t as keyof typeof ROW_TONE_CARD]).toContain(`ring-${t}-600/20`);
      expect(ROW_TONE_ROW[t as keyof typeof ROW_TONE_ROW]).toContain(`bg-${t}-50/60`);
    }
  });

  it("lets the selected row's tint win over a row tone", () => {
    setViewport(true);
    const trs = mountWide({ currentKey: "Unit 204" }).findAll("tbody tr");
    expect(classesOf(trs, "Unit 204")).toContain("bg-brand-50/40");
    expect(classesOf(trs, "Unit 204")).not.toContain("bg-danger-50/60");
  });
});

/** Applicants audit 2026-12-01: the window's width cannot see the sidebar, so a table can name the width it needs. */
describe("cards while the table itself is narrower than its columns need", () => {
  it("draws cards under `cardsBelow`, and a table once it is wide enough", async () => {
    const { mount } = await import("@vue/test-utils");
    const { nextTick } = await import("vue");
    const DataTable = (await import("./DataTable.vue")).default;
    let width = 646;
    const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => DOMRect };
    const original = proto.getBoundingClientRect;
    const observers: Array<() => void> = [];
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(private cb: (e: unknown[]) => void) {}
      observe(el: Element) {
        const fire = () => this.cb([{ target: el, contentRect: { width, height: 10 }, contentBoxSize: [{ inlineSize: width, blockSize: 10 }] }]);
        observers.push(fire);
        fire();
      }
      unobserve() {}
      disconnect() {}
    };
    try {
      const w = mount(DataTable, {
        props: { columns: [{ key: "a", label: "A", card: "title" }], rows: [{ id: "1", a: "x" }], rowKey: "id", cardsBelow: 880 },
      });
      await nextTick();
      expect(w.find("table").exists()).toBe(false);
      width = 1000;
      observers.forEach((f) => f());
      await nextTick();
      expect(w.find("table").exists()).toBe(true);
    } finally {
      proto.getBoundingClientRect = original;
      delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
    }
  });
});
