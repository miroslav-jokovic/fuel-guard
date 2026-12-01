import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { assistantFindDocuments, kindsProvingTheSame } from "./assistantFindDocuments.js";

/**
 * Ask 360's `find_documents`. Its header promises: the units by the assistant's one unit rule, originals
 * only, the newest of each kind unless `all`, each paper kept only when the download route would serve this
 * caller, ids on `attach` (lifted before the model), and "not yours" never read as "nothing on file".
 */
const ORG = "org-1";
type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const doc = (id: string, subject_id: string, kind: string, created_at: string) => ({ id, subject_id, kind, captured_at: null, created_at, subject_type: "driver", variant: "original", org_id: ORG });
const rec = () =>
  createSupabaseRecorder({
    tables: {
      vehicles: [{ id: "v748", unit_number: "748" }, { id: "v751", unit_number: "751" }],
      drivers: [{ id: "d1", full_name: "Ana Diaz" }],
      documents: [
        { ...doc("r-new", "v748", "registration", "2026-03-01T10:00:00Z"), subject_type: "tractor" },
        { ...doc("r-old", "v748", "registration", "2025-03-01T10:00:00Z"), subject_type: "tractor" },
        { ...doc("a1", "v748", "annual_inspection", "2026-06-01T10:00:00Z"), subject_type: "tractor" },
      ],
    },
  });

describe("assistantFindDocuments", () => {
  it("the newest paper of each kind for the named truck, as download buttons; an unknown unit named back", async () => {
    const r = rec();
    const out = (await assistantFindDocuments(r.client, ORG, { subject: "truck", names: ["#748", "999"] }, { role: "dispatcher", claim: null, grants: {} })) as Out;
    expect(out.attach.map((a: Out) => [a.id, a.label, a.subject])).toEqual([
      ["r-new", "Vehicle registration", "Truck 748"],
      ["a1", "Annual inspection", "Truck 748"],
    ]);
    expect(out.not_found).toEqual(["999"]);
    // What the model may read carries no id.
    const { attach: _ids, ...forModel } = out;
    expect(JSON.stringify(forModel)).not.toMatch(/r-new|a1/);
    const docsQuery = r.forTable("documents")[0]!.ops.map((o) => `${o.method} ${JSON.stringify(o.args)}`);
    expect(docsQuery).toEqual(expect.arrayContaining(['eq ["subject_type","tractor"]', 'eq ["variant","original"]']));
    expectOrgScoped(r, ORG);
  });

  it("all=true keeps every paper, not only the newest of each kind; asked kinds narrow the read", async () => {
    const r = rec();
    const out = (await assistantFindDocuments(r.client, ORG, { subject: "truck", names: ["748"], kinds: ["registration"], all: true }, { role: "admin", claim: null, grants: {} })) as Out;
    // The recorded fake returns its rows unfiltered; the kind filter is pinned as asked of the database.
    // "registration" is widened to the IRP cab card, which proves the same line of a truck's file.
    expect(r.forTable("documents")[0]!.ops.map((o) => `${o.method} ${JSON.stringify(o.args)}`)).toContain('in ["kind",["registration","irp"]]');
    expect(out.attach.map((a: Out) => a.id)).toEqual(["r-new", "r-old", "a1"]);
  });

  it("a caller the download route would refuse gets no button, told 'not available with your access', not 'nothing on file'", async () => {
    const out = (await assistantFindDocuments(rec().client, ORG, { subject: "truck", names: ["748", "751"] }, { role: "recruiter", claim: null, grants: {} })) as Out;
    expect(out.attach).toBeUndefined();
    expect(out.not_available_with_your_access).toEqual(["Truck 748"]);
    expect(out.nothing_on_file_for).toEqual(["Truck 751"]);
  });

  it("a kind asked is widened to every kind the file catalogues accept for the same requirement", () => {
    expect(kindsProvingTheSame(["registration"])).toEqual(["registration", "irp"]);
    expect(kindsProvingTheSame(["irp"])).toEqual(["irp", "registration"]);
    expect(kindsProvingTheSame(["annual_inspection"])).toEqual(["annual_inspection"]);
    expect(kindsProvingTheSame(["made_up"])).toEqual(["made_up"]);
  });

  it("refuses a bad subject and a request with no names, before reading", async () => {
    const r = rec();
    expect(await assistantFindDocuments(r.client, ORG, { subject: "planet", names: ["x"] }, { role: "admin", claim: null, grants: {} })).toMatchObject({ error: expect.any(String) });
    expect(await assistantFindDocuments(r.client, ORG, { subject: "truck" }, { role: "admin", claim: null, grants: {} })).toMatchObject({ error: expect.any(String) });
    expect(r.forTable("documents")).toEqual([]);
  });
});
