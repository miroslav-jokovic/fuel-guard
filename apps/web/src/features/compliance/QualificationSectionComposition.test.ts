import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (name: string, dir = "features/compliance") =>
  readFileSync(path.join(process.cwd(), `src/${dir}/${name}.vue`), "utf8");

/**
 * The driver's file is drawn by the ONE layout a truck's and a trailer's share
 * (DRIVER-PAGE-REDESIGN-PLAN §5, Q-DP1 (a)). A second table or toolbar here would be the two-copies
 * drift (F7) coming back, so the section's template is held to the shared component.
 */
describe("QualificationSection list composition", () => {
  it("draws the file through the shared SubjectFile, once, with no table or toolbar of its own", () => {
    const template = source("QualificationSection").split("<template>")[1] ?? "";
    expect(template.match(/<SubjectFile\b/g)).toHaveLength(1);
    expect(template).not.toMatch(/<RequirementTable\b|<DataWorkspace\b|<FilterBar\b/);
    expect(source("UnitFileSection", "components/files")).toMatch(/<SubjectFile\b/);
  });

  it("forwards RequirementTable's embedded mode to its DataTable", () => {
    const component = source("RequirementTable", "components/files");

    expect(component).toContain("embedded?: boolean;");
    expect(component).toMatch(/<DataTable[\s\S]*:embedded="embedded"/);
  });
});
