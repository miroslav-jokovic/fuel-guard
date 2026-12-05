import type { BriefingRecord, BriefingView } from "./briefingsContract.js";
import { BRIEFING_PAGES } from "./briefings.js";
import { briefingTables, type BriefingTable } from "./briefingDetail.js";
import { SURFACES } from "./surfaceCatalogue.js";

/**
 * The operations briefing as an email (D-ORC25): subject, plain text and HTML from one stored record, so
 * the Briefings page and the inbox read the same thing. Pure — `appUrl` is passed in (`WEB_APP_URL`).
 *
 * Layout, in reading order: the prose (or the plain text when there is no model), then "The figures" —
 * the fact lines verbatim — then the lists (which trucks idled and who drove them, which trucks and trailers
 * had a tire warning; briefingDetail.ts) — then one link per page a figure came from, then the Briefings page. Inline
 * styles only and no images: Outlook strips `<style>` blocks, and the carrier's mail gateway strips
 * pixels anyway (`lib/mailer.ts`).
 */

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const pathOf = (key: string): string => SURFACES.find((s) => s.key === key)?.path ?? "/";

export interface BriefingEmail {
  subject: string;
  text: string;
  html: string;
}

/** The pages this reader was shown figures from — a link to each, and only to those. */
export function briefingLinks(view: BriefingView, appUrl: string, briefingsPath: string): { label: string; url: string }[] {
  const base = appUrl.replace(/\/+$/, "");
  const out: { label: string; url: string }[] = [];
  if (view.idle) out.push({ label: "Idling", url: base + pathOf(BRIEFING_PAGES.idle) });
  if (view.fuelProblems) out.push({ label: "Fuel problems", url: base + pathOf(BRIEFING_PAGES.fuelProblems) });
  if (view.followUps) out.push({ label: "Follow-ups", url: base + pathOf(BRIEFING_PAGES.followUps) });
  if (view.automations) out.push({ label: "Automations", url: base + pathOf(BRIEFING_PAGES.automations) });
  out.push({ label: "Past briefings", url: base + briefingsPath });
  return out;
}

export const briefingTitle = (record: Pick<BriefingRecord, "kind">): string =>
  record.kind === "daily" ? "Daily operations briefing" : "Weekly operations briefing";

/** A list as plain text: one line per row, cells joined by " · ", the header first. */
const tableText = (t: BriefingTable): string[] => [t.title, t.note, `  ${t.head.join(" · ")}`, ...t.rows.map((r) => `  ${r.join(" · ")}`), ""];

const cell = "padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:top";
const tableHtml = (t: BriefingTable): string =>
  [
    `<h3 style="font-size:15px;margin:20px 0 4px 0">${escapeHtml(t.title)}</h3>`,
    `<div style="color:#6b7280;margin:0 0 8px 0">${escapeHtml(t.note)}</div>`,
    `<table style="border-collapse:collapse;font-size:13px;margin:0 0 16px 0;width:100%">`,
    `<tr>${t.head.map((h) => `<th style="${cell};font-weight:600;color:#374151">${escapeHtml(h)}</th>`).join("")}</tr>`,
    ...t.rows.map((r) => `<tr>${r.map((c) => `<td style="${cell}">${escapeHtml(c)}</td>`).join("")}</tr>`),
    `</table>`,
  ].join("\n");

export function renderBriefingEmail(record: BriefingRecord, appUrl: string, briefingsPath: string): BriefingEmail {
  const title = briefingTitle(record);
  const links = briefingLinks(record.view, appUrl, briefingsPath);
  const subject = `${title} — ${record.period.label}`.slice(0, 200);
  const tables = briefingTables(record.view.idleTrucks, record.view.tires);
  const text = [
    `${title} — ${record.period.label}`,
    "",
    ...record.paragraphs.flatMap((p) => [p, ""]),
    "The figures",
    ...record.facts.map((f) => `  • ${f}`),
    "",
    ...tables.flatMap(tableText),
    ...links.map((l) => `${l.label}: ${l.url}`),
  ].join("\n");
  const p = (s: string) => `<p style="margin:0 0 12px 0;line-height:1.5">${escapeHtml(s)}</p>`;
  const html = [
    `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2937;max-width:640px">`,
    `<h2 style="font-size:18px;margin:0 0 4px 0">${escapeHtml(title)}</h2>`,
    `<div style="color:#6b7280;margin:0 0 16px 0">${escapeHtml(record.period.label)}</div>`,
    ...record.paragraphs.map(p),
    `<h3 style="font-size:15px;margin:20px 0 8px 0">The figures</h3>`,
    `<ul style="margin:0 0 16px 0;padding-left:20px">`,
    ...record.facts.map((f) => `<li style="margin:0 0 4px 0">${escapeHtml(f)}</li>`),
    `</ul>`,
    ...tables.map(tableHtml),
    `<p style="margin:0">${links.map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`).join(" · ")}</p>`,
    `</div>`,
  ].join("\n");
  return { subject, text, html };
}
