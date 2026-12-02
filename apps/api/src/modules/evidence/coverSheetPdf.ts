import PDFDocument from "pdfkit";
import { encode, toSvgPath } from "@silvicom/qr";
import { formatCoverSheetPayload, formatDisplayDate, formatFileCoverSheetPayload } from "@silvicom/shared";
import { pdfkitText, useUnicodeFonts } from "../../lib/pdfFonts.js";

/**
 * One scan cover sheet per driver, one letter page each (DRIVER-PAPER-INTAKE-PLAN PI1, Q-PI2 (a)).
 *
 * ── WHAT THE PAGE IS FOR ─────────────────────────────────────────────────────────────────────────
 * It goes on top of a driver's paper folder; the stack goes through the office's Brother feeder
 * scanner (Q-PI1); intake (PI2) finds the QR and cuts the file there. So the page is designed for a
 * scanner first and a person second:
 * - The symbol is large (3½") and centred, ECC-H (`encode`'s default, labelPdf.ts's reasoning): a
 *   300 dpi grayscale scan of a creased, re-used sheet still reads.
 * - Nothing else on the page is a barcode, so intake never has to choose between two.
 * - The name is the largest text, so the person stacking folders checks the right sheet is on the
 *   right folder without reading anything small. The names are Unicode (`useUnicodeFonts`): Silvicom's
 *   drivers include names with č, ć, š, which WinAnsi would print as `?`.
 *
 * `printedOn` is a parameter, not a clock read, so the same input renders the same page (memory
 * `labelpdf-flake-is-an-indirect-timestamp`); pdfkit's own CreationDate is pinned for the same reason.
 */
export interface CoverSheetDriver {
  id: string;
  fullName: string;
  employeeId: string | null;
  hireDate: string | null;
}

const PAGE = { width: 612, height: 792, margin: 54 } as const;
const SYMBOL = 252; // 3.5 in

/**
 * One page, whoever it is for (UPI2). The layout is the driver sheet's, unchanged: a heading, the name
 * in large type, the facts that let the person stacking check the sheet against the papers, one symbol,
 * four steps. Only the words differ by subject.
 */
interface SheetPage {
  heading: string;
  name: string;
  facts: string | null;
  payload: string;
  steps: readonly string[];
}

async function renderSheets(pages: readonly SheetPage[], printedOn: string, title: string): Promise<Buffer> {
  const doc = new PDFDocument({
    size: [PAGE.width, PAGE.height],
    margins: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin },
    info: { Title: title, CreationDate: new Date(`${printedOn}T12:00:00Z`) },
    autoFirstPage: false,
  });
  useUnicodeFonts(doc);
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  const width = PAGE.width - PAGE.margin * 2;
  for (const p of pages) {
    doc.addPage();
    const text = (s: string) => pdfkitText(doc, s);
    doc.fillColor("#000000").font("Helvetica-Bold").fontSize(11).text(text(p.heading), PAGE.margin, PAGE.margin, { width, align: "center" });

    doc.font("Helvetica-Bold").fontSize(30).text(text(p.name), PAGE.margin, 110, { width, align: "center" });
    if (p.facts) doc.font("Helvetica").fontSize(13).text(text(p.facts), PAGE.margin, doc.y + 8, { width, align: "center" });

    const x = (PAGE.width - SYMBOL) / 2;
    const y = 230;
    doc.save().translate(x, y).fillColor("#000000").path(toSvgPath(encode(p.payload), { size: SYMBOL })).fill().restore();
    doc.font("Helvetica").fontSize(8).fillColor("#444444").text(p.payload, PAGE.margin, y + SYMBOL + 6, { width, align: "center" });

    doc.fillColor("#000000").font("Helvetica-Bold").fontSize(13).text(text("How to use this sheet"), PAGE.margin, 560, { width });
    doc.font("Helvetica").fontSize(12);
    for (const line of p.steps) doc.text(text(line), PAGE.margin, doc.y + 6, { width });

    doc.font("Helvetica").fontSize(9).fillColor("#666666")
      .text(text(`Printed ${formatDisplayDate(printedOn)} · Silvicom 360`), PAGE.margin, PAGE.height - PAGE.margin - 12, { width, align: "center", lineBreak: false });
  }

  doc.end();
  return done;
}

const SCAN_STEP = "3. Scan the stack as one PDF: 300 dpi, grayscale, both sides.";

export async function renderCoverSheets(drivers: readonly CoverSheetDriver[], printedOn: string): Promise<Buffer> {
  return renderSheets(
    drivers.map((d) => ({
      heading: "DRIVER QUALIFICATION FILE · SCAN COVER SHEET",
      name: d.fullName,
      facts: [d.employeeId ? `Employee ID ${d.employeeId}` : null, d.hireDate ? `Hired ${formatDisplayDate(d.hireDate)}` : null].filter(Boolean).join("   ·   ") || null,
      payload: formatCoverSheetPayload(d.id),
      steps: [
        "1. Put this sheet on top of this driver's papers, face up.",
        "2. Remove staples and clips. Every page after this sheet, up to the next cover sheet, is filed to this driver.",
        SCAN_STEP,
        "4. Upload it on Drivers › Upload scanned files. Nothing is filed until somebody checks it.",
      ],
    })),
    printedOn,
    "Driver file scan cover sheets",
  );
}

/**
 * A truck's, a trailer's or the Company's sheet (UNIT-PAPER-INTAKE-PLAN UPI2, Q-UPI1 (a)). The facts are
 * what the papers themselves print — the VIN's last six and the plate — so the person stacking can check
 * a cab card against its sheet without looking anything up. The Company's sheet is for the fleet papers
 * that cover every unit (insurance, IFTA — D-UF6).
 */
export type CoverSheetUnit =
  | { subjectType: "tractor" | "trailer"; id: string; unitNumber: string; vin: string | null; plate: string | null; plateState: string | null }
  | { subjectType: "organization"; id: string; name: string };

const UNIT_WORD = { tractor: "Truck", trailer: "Trailer" } as const;

export async function renderUnitCoverSheets(units: readonly CoverSheetUnit[], printedOn: string): Promise<Buffer> {
  return renderSheets(
    units.map((u) => {
      if (u.subjectType === "organization") {
        return {
          heading: "COMPANY FILE · SCAN COVER SHEET",
          name: u.name,
          facts: "Fleet papers that cover every unit: insurance, IFTA licence",
          payload: formatFileCoverSheetPayload("organization", u.id),
          steps: [
            "1. Put this sheet on top of the fleet insurance policy and the IFTA licence, face up.",
            "2. Remove staples and clips. Every page after this sheet, up to the next cover sheet, is filed to the Company.",
            SCAN_STEP,
            "4. Upload it on the Unit papers page (from Vehicles or Trailers). Nothing is filed until somebody checks it.",
          ],
        };
      }
      const word = UNIT_WORD[u.subjectType];
      const plate = u.plate ? `Plate ${u.plate}${u.plateState ? ` ${u.plateState}` : ""}` : null;
      return {
        heading: `${word.toUpperCase()} FILE · SCAN COVER SHEET`,
        name: `${word} ${u.unitNumber}`,
        facts: [u.vin ? `VIN ending ${u.vin.slice(-6)}` : null, plate].filter(Boolean).join("   ·   ") || null,
        payload: formatFileCoverSheetPayload(u.subjectType, u.id),
        steps: [
          `1. Put this sheet on top of this ${word.toLowerCase()}'s papers, face up.`,
          `2. Remove staples and clips. Every page after this sheet, up to the next cover sheet, is filed to this ${word.toLowerCase()}.`,
          SCAN_STEP,
          "4. Upload it on the Unit papers page (from Vehicles or Trailers). Nothing is filed until somebody checks it.",
        ],
      };
    }),
    printedOn,
    "Truck and trailer file scan cover sheets",
  );
}
