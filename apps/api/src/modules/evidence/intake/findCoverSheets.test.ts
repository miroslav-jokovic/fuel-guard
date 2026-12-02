import { describe, expect, it } from "vitest";
import PDFDocument from "pdfkit";
import { renderCoverSheets, renderUnitCoverSheets } from "../coverSheetPdf.js";
import { coverSheetOnImage, findCoverSheets, scanStack } from "./findCoverSheets.js";
import sharp from "sharp";
import { openPdf, paintPdfPage } from "../../../lib/pdfRaster.js";
import { pdfPageTexts } from "../../../testing/pdfText.js";

/**
 * PI1's done-when: a printed cover sheet, found again in a scanned stack, names its driver. The
 * round trip runs through the real encoder, renderer, rasteriser and decoder — nothing stubbed — so
 * a change to any of them that would stop a sheet reading turns this red.
 */
const A = "3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34";
const B = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const drivers = [
  { id: A, fullName: "Marko Petrović", employeeId: "E-104", hireDate: "2019-03-01" },
  { id: B, fullName: "Ann Driver", employeeId: null, hireDate: null },
];

/** Two lettered paper pages, standing in for a driver's application and MVR. */
async function paperPages(n: number): Promise<Buffer> {
  const doc = new PDFDocument({ size: "LETTER", autoFirstPage: false });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on("end", () => r(Buffer.concat(chunks))));
  for (let i = 0; i < n; i++) doc.addPage().fontSize(14).text(`Employment application page ${i + 1}`, 72, 72);
  doc.end();
  return done;
}

describe("driver scan cover sheets (PI1)", () => {
  it("prints one page per driver, in the order asked, with the name the stacker checks", async () => {
    const pdf = await renderCoverSheets(drivers, "2026-11-06");
    const pages = await pdfPageTexts(pdf);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("Marko Petrović");
    expect(pages[0]).toContain("Employee ID E-104");
    expect(pages[0]).toContain("Hired 03/01/2019");
    expect(pages[1]).toContain("Ann Driver");
    expect(pages[1]).not.toContain("Employee ID");
    expect(pages[0]).toContain("Printed 11/06/2026");
  });

  it("is found again in the stack, page by page, naming each driver", async () => {
    const { PDFDocument: Lib } = await import("pdf-lib");
    const sheets = await Lib.load(await renderCoverSheets(drivers, "2026-11-06"));
    const papers = await Lib.load(await paperPages(3));
    // Stack: sheet A, two papers, sheet B, one paper — how the office feeds folders through.
    const stack = await Lib.create();
    const [sa, sb] = await stack.copyPages(sheets, [0, 1]);
    const [p1, p2, p3] = await stack.copyPages(papers, [0, 1, 2]);
    for (const p of [sa!, p1!, p2!, sb!, p3!]) stack.addPage(p);
    const found = await findCoverSheets(Buffer.from(await stack.save()));
    expect(found).toEqual({ ok: true, pageCount: 5, sheets: [{ page: 1, subject: { subjectType: "driver", id: A } }, { page: 4, subject: { subjectType: "driver", id: B } }] });
  }, 60_000);

  it("finds no sheet in a file of papers alone", async () => {
    expect(await findCoverSheets(await paperPages(2))).toEqual({ ok: true, pageCount: 2, sheets: [] });
  }, 60_000);

  it("refuses bytes that are not a PDF rather than reporting no sheets", async () => {
    expect(await findCoverSheets(Buffer.from("not a pdf"))).toMatchObject({ ok: false });
  });

  it("still reads a sheet the way a feeder scanner returns it: tilted, soft, grayscale JPEG at 200 dpi", async () => {
    const opened = await openPdf(await renderCoverSheets(drivers, "2026-11-06"));
    if (!opened.ok) throw new Error("render failed");
    const page = await opened.doc.getPage(1);
    const painted = await paintPdfPage(page, 200 / 72);
    await opened.close();
    const scanned = await sharp(painted.data, { raw: { width: painted.width, height: painted.height, channels: 3 } })
      .rotate(3, { background: "#ffffff" })
      .blur(1.2)
      .grayscale()
      .jpeg({ quality: 55 })
      .toBuffer();
    expect(await coverSheetOnImage(await sharp(scanned).png().toBuffer())).toEqual({ subjectType: "driver", id: A });
  }, 60_000);

  it("drops blank duplex backs and keeps a page with a single short line or a lone signature", async () => {
    const doc = new PDFDocument({ size: "LETTER", autoFirstPage: false });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((r) => doc.on("end", () => r(Buffer.concat(chunks))));
    doc.addPage().fontSize(14).text("Employment application page 1", 72, 72); // 1 paper
    doc.addPage(); // 2 blank back
    doc.addPage().fontSize(10).text("Page 3", 300, 700); // 3 one short line only — kept
    // 4 a back with scanner specks: a few 1-pt dots
    doc.addPage();
    for (const [x, y] of [[100, 100], [400, 300], [200, 600], [500, 700]]) doc.rect(x!, y!, 1, 1).fill("#000000");
    // 5 a lone signature stroke — kept
    doc.addPage().moveTo(200, 650).bezierCurveTo(240, 610, 280, 690, 340, 640).lineWidth(1.5).stroke();
    doc.end();
    const scan = await scanStack(await done);
    expect(scan).toEqual({ ok: true, pageCount: 5, sheets: [], blankPages: [2, 4] });
  }, 60_000);

  it("refuses a stack over the page cap before painting a page", async () => {
    expect(await scanStack(await paperPages(3), 2)).toEqual({ ok: false, code: "too_many_pages" });
  });
});

describe("truck, trailer and Company cover sheets (UNIT-PAPER-INTAKE-PLAN UPI2)", () => {
  const T = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
  const R = "6f5e4d3c-2b1a-4c9d-8e7f-6a5b4c3d2e1f";
  const ORG = "86d6b3ea-4361-4f71-877f-e8373615769b";
  const units = [
    { subjectType: "tractor" as const, id: T, unitNumber: "789", vin: "1XKYD49X0LJ123456", plate: "P123456", plateState: "IL" },
    { subjectType: "trailer" as const, id: R, unitNumber: "R537390", vin: null, plate: null, plateState: null },
    { subjectType: "organization" as const, id: ORG, name: "Silvicom Inc." },
  ];

  it("prints the unit number large, with the VIN's last six and the plate the papers print", async () => {
    const pages = await pdfPageTexts(await renderUnitCoverSheets(units, "2026-12-01"));
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain("Truck 789");
    expect(pages[0]).toContain("VIN ending 123456");
    expect(pages[0]).toContain("Plate P123456 IL");
    expect(pages[1]).toContain("Trailer R537390");
    expect(pages[1]).not.toContain("VIN");
    expect(pages[2]).toContain("Silvicom Inc.");
    expect(pages[2]).toContain("insurance, IFTA licence");
  });

  it("is found again in a stack that mixes a driver's folder with units and the Company, naming each subject", async () => {
    const { PDFDocument: Lib } = await import("pdf-lib");
    const driverSheet = await Lib.load(await renderCoverSheets([drivers[0]!], "2026-12-01"));
    const unitSheets = await Lib.load(await renderUnitCoverSheets(units, "2026-12-01"));
    const papers = await Lib.load(await paperPages(4));
    const stack = await Lib.create();
    const [d] = await stack.copyPages(driverSheet, [0]);
    const [t, r, c] = await stack.copyPages(unitSheets, [0, 1, 2]);
    const [p1, p2, p3, p4] = await stack.copyPages(papers, [0, 1, 2, 3]);
    for (const p of [d!, p1!, t!, p2!, r!, p3!, c!, p4!]) stack.addPage(p);
    const found = await findCoverSheets(Buffer.from(await stack.save()));
    expect(found).toEqual({
      ok: true,
      pageCount: 8,
      sheets: [
        { page: 1, subject: { subjectType: "driver", id: A } },
        { page: 3, subject: { subjectType: "tractor", id: T } },
        { page: 5, subject: { subjectType: "trailer", id: R } },
        { page: 7, subject: { subjectType: "organization", id: ORG } },
      ],
    });
  }, 90_000);
});
