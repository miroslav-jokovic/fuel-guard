/**
 * DSW-R0's measurement (DISPATCH-WORKERS-PLAN D-DSW93, D-DSW60): what one document read holds in memory, and what
 * drawing a PDF in a child process costs — measured in a container before the `dispatch` lane is given its limit.
 *
 *   node --conditions=silvicom-server apps/api/dist-server/scripts/measureDispatchReader.js <case>
 *
 * Cases (each in a fresh container, so the cgroup's `memory.peak` is that case's alone):
 *   typical   — a planted three-page born-digital rate confirmation (text only, made here; no real document)
 *   worst     — the most the intake allows: ten pages of full-page 300-DPI noise just under 25 MB (D-DSW60's limits)
 *   bounded   — the dispatch lane's own cap (D-DSW122, DISPATCH_READ_LIMITS): noise pages at its page and byte cap
 *   child     — `worst`'s drawing done in a child process: start-up time, its own peak, and the whole call
 *
 * What a read does, in this process, as `executeRead` and intake do it: draw every page (`normaliseSource`, pdf.js
 * at 300 DPI), size each page for the model at the high tier (`sentCopyOf`), base64 them as a request body would
 * carry them, and run the OCR engine (a worker thread in this process, `ocrEngine`) over every page. The two model
 * calls themselves are not made: they leave the process as an HTTPS body, which the base64 copies stand for. The
 * OCR models are downloaded on `warm`, once per container, as production does at boot.
 *
 * `DSW_MEASURE_OCR=off` leaves the OCR engine out — the read as it would be for a born-digital document whose own text
 * layer is its witness — so the engine's share of the peak is a difference of two measurements, not a guess.
 *
 * Prints one JSON line. Nothing here is read by the API; it is a measuring tool for the plan's log.
 */
import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { PDFDocument as LibPdf } from "pdf-lib";
import sharp from "sharp";
import { normaliseSource } from "../modules/document-reading/pages/index.js";
import { sentCopyOf } from "../modules/document-reading/pages/canonical.js";
import { DISPATCH_READ_LIMITS } from "../modules/loads/dispatchWorkers/flow/dispatchReadBound.js";
import { TIER_LIMITS } from "../modules/document-reading/model/visionTier.js";
import { ocrEngine, ocrPages } from "../modules/document-reading/ocr/pageOcr.js";

const MB = 1024 * 1024;
const SELF = fileURLToPath(import.meta.url);

/** The container's own peak (cgroup v2): every thread and child of this container, which is what a limit caps. */
function cgroupPeakMb(): number | null {
  try {
    return Math.round(Number(readFileSync("/sys/fs/cgroup/memory.peak", "utf8").trim()) / MB);
  } catch {
    return null;
  }
}

/** Resident memory sampled every 20 ms — the shape between the stages, beside the kernel's own maximum. */
function sampler() {
  let max = 0;
  const t = setInterval(() => (max = Math.max(max, process.memoryUsage().rss)), 20);
  return { stop: () => (clearInterval(t), Math.round(max / MB)) };
}

async function timed<T>(stages: Record<string, number>, name: string, f: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await f();
  } finally {
    stages[name] = Math.round(performance.now() - t0);
  }
}

/** A planted rate confirmation: three letter pages of made-up text, born digital. No real broker, load or rate. */
async function typicalPdf(): Promise<Buffer> {
  const doc = new PDFDocument({ size: "LETTER", margin: 54 });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on("end", () => r(Buffer.concat(chunks))));
  for (let p = 1; p <= 3; p++) {
    if (p > 1) doc.addPage();
    doc.fontSize(16).text(`PLANTED RATE CONFIRMATION — page ${p} of 3`);
    doc.moveDown().fontSize(9);
    for (let i = 0; i < 60; i++) doc.text(`Line ${i + 1}: Example Broker LLC · Load EX-${1000 + i} · Stop ${i % 4} · 0000 Example Rd, Exampleville`);
  }
  doc.end();
  return done;
}

/**
 * Ten full-page 300-DPI noise scans, as heavy as a byte cap lets through: the intake's (just under 25 MB) for
 * `worst`, the dispatch lane's own (DISPATCH_READ_LIMITS, D-DSW122) for `bounded`.
 */
async function worstPdf(capBytes = 25 * MB, pages = 10): Promise<Buffer> {
  const page = async (quality: number) =>
    sharp({ create: { width: 2550, height: 3300, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } } })
      .jpeg({ quality })
      .toBuffer();
  let quality = 60;
  for (;;) {
    const img = await page(quality);
    // 4 % under the cap for the PDF's own structure, as the 24-in-25 MB margin did.
    if (img.byteLength * pages < capBytes * 0.96 || quality <= 5) break;
    // One step at a time below the intake's cap: at 5 MB a five-point step lands far under it (2.7 MB at first).
    quality -= capBytes < 10 * MB ? 1 : 5;
  }
  const doc = await LibPdf.create();
  for (let i = 0; i < pages; i++) {
    const jpg = await doc.embedJpg(await page(quality));
    doc.addPage([612, 792]).drawImage(jpg, { x: 0, y: 0, width: 612, height: 792 });
  }
  return Buffer.from(await doc.save());
}

/** The dispatch lane's cap (D-DSW122): as heavy as it lets through, and refused by the bound if it is not. */
async function boundedPdf(): Promise<Buffer> {
  const bytes = await worstPdf(DISPATCH_READ_LIMITS.maxBytes, DISPATCH_READ_LIMITS.maxPages);
  if (bytes.byteLength > DISPATCH_READ_LIMITS.maxBytes) throw new Error(`bounded case is ${bytes.byteLength} bytes, over the cap`);
  return bytes;
}

async function read(bytes: Buffer) {
  const stages: Record<string, number> = {};
  const rss = sampler();
  const n = await timed(stages, "draw", () => normaliseSource(bytes, "application/pdf"));
  if (!n.ok) throw new Error(`refused: ${n.code}`);
  const sent = await timed(stages, "size", () => Promise.all(n.pages.map((p) => sentCopyOf(p.original.png, TIER_LIMITS.high))));
  const bodies = sent.map((s) => s.bytes.toString("base64"));
  let ocr: unknown[] | null = null;
  if (process.env.DSW_MEASURE_OCR !== "off") {
    const engine = ocrEngine({ cacheDir: process.env.DOC_OCR_CACHE_DIR ?? join(tmpdir(), "silvicom-ocr-models") });
    await timed(stages, "ocrWarm", () => engine.warm());
    ocr = await timed(stages, "ocr", () => ocrPages(n.pages.map((p) => ({ originalPng: p.original.png, rotation: 0 })), engine));
  }
  return {
    pages: n.pages.length,
    pdfMb: +(bytes.byteLength / MB).toFixed(1),
    bodyMb: +(bodies.reduce((s, b) => s + b.length, 0) / MB).toFixed(1),
    ocrPages: ocr?.length ?? 0,
    stagesMs: stages,
    rssSampledMaxMb: rss.stop(),
    maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
    cgroupPeakMb: cgroupPeakMb(),
  };
}

/** The child's side: draw, report its own peak and time, exit. */
async function paintChild() {
  const t0 = performance.now();
  const bytes = Buffer.from(await new Promise<string>((r) => process.once("message", (m) => r(m as string))), "base64");
  const n = await normaliseSource(bytes, "application/pdf");
  process.send?.({
    pages: n.ok ? n.pages.length : 0,
    drawMs: Math.round(performance.now() - t0),
    maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
  });
  process.disconnect?.();
}

async function child(bytes: Buffer) {
  const t0 = performance.now();
  const c = fork(SELF, ["paint-child"], { execArgv: process.execArgv, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  await new Promise<void>((r) => c.once("spawn", () => r()));
  const spawnMs = Math.round(performance.now() - t0);
  c.send(bytes.toString("base64"));
  const result = await new Promise<{ pages: number; drawMs: number; maxRssMb: number }>((r) => c.once("message", (m) => r(m as never)));
  await new Promise((r) => c.once("exit", r));
  const totalMs = Math.round(performance.now() - t0);
  const inProcess = performance.now();
  await normaliseSource(bytes, "application/pdf");
  return {
    spawnMs,
    childTotalMs: totalMs,
    childDrawMs: result.drawMs,
    childMaxRssMb: result.maxRssMb,
    childPages: result.pages,
    inProcessDrawMs: Math.round(performance.now() - inProcess),
    parentMaxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
    cgroupPeakMb: cgroupPeakMb(),
  };
}

const mode = process.argv[2];
if (mode === "paint-child") await paintChild();
else {
  const base = { case: mode, ocr: process.env.DSW_MEASURE_OCR !== "off", node: process.version, arch: process.arch, cgroupLimitMb: null as number | null };
  try {
    const raw = readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim();
    base.cgroupLimitMb = raw === "max" ? null : Math.round(Number(raw) / MB);
  } catch {
    /* not in a cgroup v2 container */
  }
  const result =
    mode === "typical" ? await read(await typicalPdf())
    : mode === "worst" ? await read(await worstPdf())
    : mode === "bounded" ? await read(await boundedPdf())
    : mode === "child" ? await child(await worstPdf())
    : null;
  if (!result) throw new Error("case: typical | worst | bounded | child");
  console.log(JSON.stringify({ ...base, ...result }));
  process.exit(0);
}
