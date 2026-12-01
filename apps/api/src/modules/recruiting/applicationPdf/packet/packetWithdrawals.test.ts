import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PACKET_WITHDRAWALS, formatDisplayDate, packetPlacementById, type DriverApplication } from "@silvicom/shared";
import { renderPacketDocument } from "../packetDocument.js";
import { pageText, readPacketTemplate } from "./packetTemplate.js";
import { NOT_AN_OWNER_OPERATOR_NOTICE } from "./packetWithdrawals.js";

/**
 * Page 4 prints unsigned, and says why (L-1, owner 2026-09-24; memorandum Q1).
 *
 * Rendered through `renderPacketDocument` — the path filing and the office preview both take —
 * because the withdrawal has three halves there and each alone leaves page 4 half-signed: the mark
 * (overlay), the date beside it (`markedAt`), and the name in the block (`packetSigningFields`).
 * ⚠ The fixture carries a p04 mark, which is production's shape: a walk from before the withdrawal.
 */

const ADOPTED = "Susan Godfrey";
const P04_AT = "2026-09-17T15:00:00Z";
const APPLICATION = { first_name: "Susan", last_name: "Godfrey" } as unknown as DriverApplication;

async function pages(marks: Array<{ placement_id: string; signed_name: string; signed_at: string }>) {
  const pdf = await renderPacketDocument({ marks, application: APPLICATION, certifiedAt: "", signedName: ADOPTED });
  const dir = await mkdtemp(join(tmpdir(), "packet-withdrawn-"));
  const path = join(dir, "packet.pdf");
  await writeFile(path, pdf);
  return readPacketTemplate(path);
}

describe("a line withdrawn from signing", () => {
  it("prints page 4 without the mark, the date or the name — even when a mark was recorded there", async () => {
    const read = await pages([
      { placement_id: "p03", signed_name: ADOPTED, signed_at: "2026-09-17T14:00:00Z" },
      { placement_id: "p04", signed_name: ADOPTED, signed_at: P04_AT },
    ]);
    const page4 = pageText(read[3]!);
    expect(page4).not.toContain(ADOPTED);
    expect(page4).not.toContain("SUSAN GODFREY");
    expect(page4).not.toContain(formatDisplayDate(P04_AT, ""));
    // Guards the guard: the same fixture DOES sign page 3, so an empty page 4 means something.
    expect(pageText(read[2]!)).toContain(ADOPTED);
  });

  it("says on the blank line why it is blank, on every render", async () => {
    const read = await pages([]);
    // The notice may be set smaller to fit, never cut: every word of it is on page 4.
    expect(pageText(read[3]!).replace(/\s+/g, " ")).toContain(PACKET_WITHDRAWALS.p04!.notice);
    expect(pageText(read[2]!)).not.toContain("Withdrawn from signing");
  });

  /**
   * ⚠ D-PKT19 (2026-09-25): page 15's line is the first cell of a six-field grid, 103pt wide, and
   * fitted on one line the notice printed `Not signed here. Signed electronically…` — cut at the
   * half that says where the signature went. It found no test because the one above reads page 4
   * only, whose line is 254pt. Every withdrawn line, and no ellipsis anywhere on its page.
   */
  it("prints every withdrawn line's notice whole, however narrow the line", async () => {
    const read = await pages([]);
    for (const [id, withdrawal] of Object.entries(PACKET_WITHDRAWALS)) {
      const page = packetPlacementById(id)!.page;
      const text = pageText(read[page - 1]!).replace(/\s+/g, " ");
      expect(text, id).toContain(withdrawal.notice);
      expect(text, id).not.toContain(`${withdrawal.notice.split(" ")[0]}\u2026`);
    }
  });
});

/**
 * Page 31's owner-operator line, for a company driver (Q-HM14; phone audit 2026-12-01): not asked of them,
 * and said so on the line — it printed blank under a blank `Owner Operator Name:` on the page they sign.
 */
describe("the owner-operator line for a company driver", () => {
  async function page31(applyingAs: string | null) {
    const application = { ...APPLICATION, ...(applyingAs ? { questionnaire_answers: { applying_as: applyingAs } } : {}) } as unknown as DriverApplication;
    const pdf = await renderPacketDocument({ marks: [], application, certifiedAt: "", signedName: ADOPTED });
    const dir = await mkdtemp(join(tmpdir(), "packet-p31-"));
    const path = join(dir, "packet.pdf");
    await writeFile(path, pdf);
    return pageText((await readPacketTemplate(path))[30]!).replace(/\s+/g, " ");
  }

  it("says why it is blank for a company driver, whole", async () => {
    expect(await page31("company_driver")).toContain(NOT_AN_OWNER_OPERATOR_NOTICE);
  });

  it("asks nothing of an owner-operator, and an application filed before the question prints the paper as it was", async () => {
    expect(await page31("owner_operator")).not.toContain(NOT_AN_OWNER_OPERATOR_NOTICE);
    expect(await page31(null)).not.toContain(NOT_AN_OWNER_OPERATOR_NOTICE);
  });
});
