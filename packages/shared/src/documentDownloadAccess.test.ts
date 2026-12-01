import { describe, expect, it } from "vitest";
import { documentDownloadRefusal } from "./documentDownloadAccess.js";
import { splitAssistantDocuments } from "./assistantContract.js";

/** The download route's four checks, once (2026-12-01), and the lift that keeps a paper's id off the model. */
const as = (role: string, grants = {}) => ({ role: role as never, claim: null, grants });

describe("documentDownloadRefusal", () => {
  it("serves a truck paper to whoever views equipment, and refuses a recruiter, who does not", () => {
    expect(documentDownloadRefusal(as("dispatcher"), { subjectType: "tractor", kind: "registration" })).toBeNull();
    expect(documentDownloadRefusal(as("recruiter"), { subjectType: "tractor", kind: "registration" })).toMatchObject({ status: 403 });
  });

  it("a roadside inspection's paper is not a file the route serves (D-IC12): not on file", () => {
    expect(documentDownloadRefusal(as("admin"), { subjectType: "roadside_inspection", kind: "officer_report" })).toMatchObject({ status: 404, code: "not_found" });
  });

  it("a drug-test record needs the restricted read; an SSN-card picture needs its named grant", () => {
    expect(documentDownloadRefusal(as("recruiter"), { subjectType: "driver", kind: "drug_test" })).toMatchObject({ status: 403, message: expect.stringMatching(/restricted/) });
    expect(documentDownloadRefusal(as("safety_manager"), { subjectType: "driver", kind: "drug_test" })).toBeNull();
    expect(documentDownloadRefusal(as("fleet_manager"), { subjectType: "driver", kind: "ssn_card" })).toMatchObject({ message: expect.stringMatching(/SSN-card/) });
    expect(documentDownloadRefusal(as("admin"), { subjectType: "driver", kind: "ssn_card" })).toBeNull();
  });
});

describe("splitAssistantDocuments", () => {
  it("lifts find_documents' papers off before the model sees them, and only that tool's", () => {
    const paper = { id: "doc-1", label: "Vehicle registration", subject: "Truck 748", date: "2026-03-01" };
    const out = splitAssistantDocuments("find_documents", { found: [{ for: "Truck 748" }], attach: [paper, { id: 5 }] });
    expect(out.documents).toEqual([paper]);
    expect(JSON.stringify(out.result)).not.toContain("doc-1");
    // Any other tool's `attach` is dropped, never turned into a button.
    expect(splitAssistantDocuments("fuel_report", { attach: [paper] })).toEqual({ documents: [], result: {} });
  });
});
