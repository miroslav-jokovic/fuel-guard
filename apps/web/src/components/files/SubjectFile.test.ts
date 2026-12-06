import { describe, expect, it } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import SubjectFile from "@/components/files/SubjectFile.vue";
import PaperCard from "@/components/files/PaperCard.vue";
import RequirementTable from "@/components/files/RequirementTable.vue";
import type { RequirementRow } from "@/components/files/requirementRow";
import { fileSummary, paperFolders } from "@/components/files/subjectFile";

/**
 * The one file layout a driver, a truck and a trailer share (DRIVER-PAGE-REDESIGN-PLAN §5,
 * Q-DP1 (a)). Pinned: the summary line's arithmetic, folders in catalogue order, every item drawn,
 * a missing paper's card is a drop target only for a reader who may file it, restricted evidence
 * shows its state and never its paper, and the table is one click away with the choice in the URL.
 */
const row = (over: Partial<RequirementRow> & Pick<RequirementRow, "key" | "group" | "state">): RequirementRow => ({
  label: over.key,
  evidenceDate: null,
  goodUntil: null,
  expiryUnknown: false,
  documentId: null,
  documentUrl: null,
  documentThumbUrl: null,
  documentIsImage: false,
  restricted: false,
  advisory: false,
  ...over,
});
const LABELS = { hiring: "Hiring", licence: "Licence", hazmat: "Hazmat" };
const ROWS: RequirementRow[] = [
  row({ key: "cdl", group: "licence", state: "expiring", goodUntil: "2027-01-02", documentId: "d1", documentUrl: "https://signed.test/cdl.pdf", documentThumbUrl: "https://signed.test/cdl.jpg" }),
  row({ key: "application", group: "hiring", state: "current", documentId: "d2", documentUrl: "https://signed.test/app.pdf" }),
  row({ key: "mvr", group: "hiring", state: "missing" }),
  row({ key: "drug_test", group: "hiring", state: "expired", restricted: true, documentId: "d3", documentUrl: "https://signed.test/dt.pdf" }),
  row({ key: "extra", group: "hiring", state: "current", advisory: true }),
];

describe("fileSummary", () => {
  it("counts on file as current or expiring, leaves out zero parts and advisory rows", () => {
    expect(fileSummary(ROWS)).toBe("2 of 4 on file · 1 expiring · 1 expired · 1 missing");
    expect(fileSummary([row({ key: "a", group: "g", state: "current" })])).toBe("1 of 1 on file");
    expect(fileSummary([])).toBeNull();
  });
});

describe("paperFolders", () => {
  it("stands folders in the catalogue's order, skips an empty group and keeps an unlabelled one last", () => {
    const folders = paperFolders([...ROWS, row({ key: "odd", group: "unknown", state: "missing" })], LABELS);
    expect(folders.map((f) => f.group)).toEqual(["hiring", "licence", "unknown"]);
    expect(folders[0]).toMatchObject({ label: "Hiring", onFile: 1, required: 3 });
    expect(folders[0]!.rows.map((r) => r.key)).toEqual(["application", "mvr", "drug_test", "extra"]);
    expect(folders[2]!.label).toBe("unknown");
  });
});

async function mountFile(props: Partial<InstanceType<typeof SubjectFile>["$props"]> = {}, query = "") {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/f", component: { template: "<div/>" } }] });
  await router.push(`/f${query}`);
  await router.isReady();
  const w = mount(SubjectFile, {
    props: {
      rows: ROWS, groupLabels: LABELS, loading: false, error: null, retrying: false, canManage: true,
      releasable: true, releasingKey: null, uploadingKey: null, droppable: new Set(["mvr", "cdl", "application"]), queryPrefix: "dq", emptyText: "Nothing yet.", ...props,
    },
    global: { plugins: [router] },
  });
  await flushPromises();
  return { w, router };
}

describe("SubjectFile", () => {
  it("draws every item as a card under its folder, with the summary line", async () => {
    const { w } = await mountFile();
    expect(w.find("[data-test=file-summary]").text()).toBe("2 of 4 on file · 1 expiring · 1 expired · 1 missing");
    expect(w.find("[data-test=folder-hiring]").text()).toContain("1 of 3 on file");
    expect(w.findAllComponents(PaperCard)).toHaveLength(5);
    expect(w.findComponent(RequirementTable).exists()).toBe(false);
  });

  it("makes a missing paper's card a drop target only for a reader who may file that paper", async () => {
    const { w } = await mountFile();
    const mvr = w.find("[data-test=paper-mvr]");
    expect(mvr.text()).toContain("Missing");
    expect(mvr.text()).toContain("Drop or click to upload");
    const file = new File(["x"], "mvr.pdf", { type: "application/pdf" });
    w.findAllComponents(PaperCard).find((c) => (c.props("row") as RequirementRow).key === "mvr")!.vm.$emit("drop", { key: "mvr", file });
    expect(w.emitted("drop")).toEqual([[{ key: "mvr", file }]]);

    const { w: notFileable } = await mountFile({ droppable: new Set() });
    expect(notFileable.find("[data-test=paper-mvr]").text()).toContain("No paper on file");

    const { w: reader } = await mountFile({ canManage: false });
    expect(reader.find("[data-test=paper-mvr]").text()).toContain("No paper on file");
    expect(reader.findComponent({ name: "FileDropzone" }).exists()).toBe(false);
  });

  it("shows restricted evidence's state and never its paper", async () => {
    const { w } = await mountFile();
    const dt = w.find("[data-test=paper-drug_test]");
    expect(dt.text()).toContain("Expired");
    expect(dt.text()).toContain("Restricted");
    expect(dt.find("img").exists()).toBe(false);
    expect(dt.findAll("button").some((b) => b.attributes("aria-label")?.startsWith("View"))).toBe(false);
  });

  it("draws a missing restricted item as a short card with the lock on a line, not a picture-sized box", async () => {
    const { w } = await mountFile({
      rows: [row({ key: "clearinghouse", group: "hiring", state: "missing", restricted: true })],
    });
    const card = w.find("[data-test=paper-clearinghouse]");
    expect(card.text()).toContain("Missing");
    expect(card.text()).toContain("Restricted");
    expect(card.find(".aspect-\\[3\\/4\\]").exists()).toBe(false);
    expect(card.findComponent({ name: "FileDropzone" }).exists()).toBe(false);
  });

  it("opens a paper from its thumbnail", async () => {
    const { w } = await mountFile();
    await w.find("[data-test=paper-cdl]").find('button[aria-label="View cdl"]').trigger("click");
    expect((w.emitted("preview")![0]![0] as RequirementRow).key).toBe("cdl");
  });

  it("switches to the table and keeps the choice in the URL", async () => {
    const { w, router } = await mountFile({}, "?dq.view=list");
    expect(w.findComponent(RequirementTable).exists()).toBe(true);
    expect(w.findComponent(PaperCard).exists()).toBe(false);
    expect(router.currentRoute.value.query).toMatchObject({ "dq.view": "list" });
  });

  it("prints no count before its read has answered", async () => {
    const { w } = await mountFile({ loading: true });
    expect(w.find("[data-test=file-summary]").text()).not.toContain("on file");
  });
});
