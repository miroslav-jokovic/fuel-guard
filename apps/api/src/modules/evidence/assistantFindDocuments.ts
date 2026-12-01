import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assistantUnitKey,
  DQ_ITEMS,
  DQ_KIND_LABELS,
  EQUIPMENT_ITEMS,
  documentDownloadRefusal,
  type AssistantAnswerDocument,
  type PermissionGrants,
  type SectionClaim,
  type UserRole,
} from "@silvicom/shared";

/**
 * Ask 360's `find_documents` (owner 2026-12-01: "AI will find and in chat add asked documents that user can
 * download from chat"): the papers on file for named trucks, trailers, drivers or the company, each offered
 * as a Download button under the answer.
 *
 * ── WHAT THE MODEL SEES, AND WHAT IT NEVER DOES ──────────────────────────────────────────────────
 * The model is told what was found in words — "748: Vehicle registration, 03/01/2026" — and nothing else.
 * The paper's id rides `attach`, which `askData` lifts off BEFORE the model sees the result (D-AI8, as a
 * page link is), and the bytes never leave Storage: the button calls the existing download route in the
 * person's OWN session, which re-checks the paper (`documentDownloadRefusal`), writes the audit line
 * (`compliance.document_downloaded`) and signs a five-minute URL. So the chat is one more door to the
 * route every Files cell already uses, not a second way out (Q-AI6: reports and downloads only).
 *
 * ── WHICH PAPERS ─────────────────────────────────────────────────────────────────────────────────
 * Only the papers that route would hand this caller: `documentDownloadRefusal` over each one, the same
 * four checks — so a dispatcher is never told a drug-test scan exists, and a paper listed is a button that
 * works. Originals only (a thumbnail or straightened copy is a derivative, not a paper). By default the
 * newest paper of each kind per subject — "748's registration" means the current one; `all` lists every
 * paper of the kinds asked, newest first. A name that matches no subject is named back, never answered.
 *
 * ORG-SCOPED: every read filters `org_id` (the service role bypasses RLS).
 */

export const DOCUMENT_SUBJECTS = ["truck", "trailer", "driver", "company"] as const;
export type DocumentSubject = (typeof DOCUMENT_SUBJECTS)[number];
const SUBJECT_TYPE: Record<DocumentSubject, string> = { truck: "tractor", trailer: "trailer", driver: "driver", company: "organization" };
export const MAX_DOCUMENT_SUBJECTS = 10;
export const MAX_DOCUMENTS = 25;

export interface DocumentCaller {
  role: UserRole | null | undefined;
  claim: SectionClaim | null | undefined;
  grants: PermissionGrants;
}

interface Subject {
  id: string;
  name: string;
}

async function subjectsFor(admin: SupabaseClient, orgId: string, subject: DocumentSubject, names: readonly string[]) {
  if (subject === "company") return { found: [{ id: orgId, name: "Company" }], notFound: [] as string[] };
  // Literal tables, one per subject: a `.from(<expr>)` is invisible to every table gate (`check-table-access`).
  const col = subject === "driver" ? "full_name" : "unit_number";
  const { data, error } =
    subject === "truck"
      ? await admin.from("vehicles").select("id, unit_number").eq("org_id", orgId)
      : subject === "trailer"
        ? await admin.from("trailers").select("id, unit_number").eq("org_id", orgId)
        : await admin.from("drivers").select("id, full_name").eq("org_id", orgId);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as Array<Record<string, string | null>>).filter((r) => r[col]);
  const found: Subject[] = [];
  const notFound: string[] = [];
  for (const n of names) {
    const hits =
      subject === "driver"
        ? rows.filter((r) => r[col]!.toLowerCase().includes(n.trim().toLowerCase()))
        : rows.filter((r) => assistantUnitKey(r[col]!) === assistantUnitKey(n));
    if (hits.length === 0) notFound.push(n);
    // A driver name that matches several people lists each; the answer says whose papers they are.
    for (const h of hits) if (!found.some((f) => f.id === h.id!)) found.push({ id: h.id!, name: subject === "driver" ? h[col]! : `${subject === "truck" ? "Truck" : "Trailer"} ${h[col]}` });
  }
  return { found, notFound };
}

/**
 * A kind asked for, widened to every kind that proves the same requirement in the file catalogues
 * (`EQUIPMENT_ITEMS`, `DQ_ITEMS` — their `evidenceKinds`). "Registration" is one line on a truck's file,
 * proved by a `registration` OR an `irp` paper; asking the documents for the literal kind told an admin
 * truck 789 had no registration when its IRP cab card was on file (eval, production, 2026-12-01).
 */
export function kindsProvingTheSame(kinds: readonly string[]): string[] {
  const groups = [...EQUIPMENT_ITEMS, ...DQ_ITEMS].map((i) => i.evidenceKinds as readonly string[]);
  return [...new Set(kinds.flatMap((k) => [k, ...groups.filter((g) => g.includes(k)).flat()]))];
}

const labelOf = (kind: string) => DQ_KIND_LABELS[kind] ?? (kind === "other" ? "Other paper" : kind.replace(/_/g, " "));

export async function assistantFindDocuments(
  admin: SupabaseClient,
  orgId: string,
  input: Record<string, unknown>,
  caller: DocumentCaller,
): Promise<unknown> {
  const subject = String(input.subject ?? "") as DocumentSubject;
  if (!(DOCUMENT_SUBJECTS as readonly string[]).includes(subject)) return { error: `subject must be one of ${DOCUMENT_SUBJECTS.join(", ")}.` };
  const names = (Array.isArray(input.names) ? input.names : []).map(String).filter((s) => s.trim());
  if (subject !== "company" && names.length === 0) return { error: "Name the trucks, trailers or drivers (names)." };
  if (names.length > MAX_DOCUMENT_SUBJECTS) return { error: `At most ${MAX_DOCUMENT_SUBJECTS} names per answer.` };
  const kinds = kindsProvingTheSame((Array.isArray(input.kinds) ? input.kinds : []).map(String).filter(Boolean));
  const all = input.all === true;

  const { found, notFound } = await subjectsFor(admin, orgId, subject, names);
  if (found.length === 0) return { error: `Not on file: ${notFound.join(", ")}.`, not_found: notFound };

  const subjectType = SUBJECT_TYPE[subject];
  let q = admin
    .from("documents")
    .select("id, subject_id, kind, captured_at, created_at")
    .eq("org_id", orgId)
    .eq("subject_type", subjectType)
    .eq("variant", "original")
    .in("subject_id", found.map((f) => f.id));
  if (kinds.length) q = q.in("kind", kinds);
  const { data, error } = await q.order("created_at", { ascending: false });
  if (error) throw new Error(error.message);
  const nameOf = new Map(found.map((f) => [f.id, f.name]));

  const onFile = (data ?? []) as Array<{ id: string; subject_id: string; kind: string; captured_at: string | null; created_at: string }>;
  // Exactly what the download route would serve this caller, and nothing it would refuse.
  const docs = onFile.filter((d) => documentDownloadRefusal(caller, { subjectType, kind: d.kind }) === null);
  const seen = new Set<string>();
  const kept = all ? docs : docs.filter((d) => !seen.has(`${d.subject_id}:${d.kind}`) && seen.add(`${d.subject_id}:${d.kind}`));
  const attach: AssistantAnswerDocument[] = kept.slice(0, MAX_DOCUMENTS).map((d) => ({
    id: d.id,
    label: labelOf(d.kind),
    subject: nameOf.get(d.subject_id) ?? "",
    date: (d.captured_at ?? d.created_at).slice(0, 10),
  }));

  const result: Record<string, unknown> = {
    found: attach.map((a) => ({ for: a.subject, paper: a.label, dated: a.date })),
    papers_found: kept.length,
    shown_as: "Download buttons under your answer. Say what was found; never write a link.",
  };
  if (kept.length > MAX_DOCUMENTS) result.note = `${MAX_DOCUMENTS} of ${kept.length} papers offered; ask for fewer subjects or kinds.`;
  if (notFound.length) result.not_found = notFound;
  // "Nothing on file" and "not yours to see" never read alike: a subject whose papers were all refused is
  // named as such — without saying what they are, which is the route's own refusal in words.
  const without = found.filter((f) => !kept.some((d) => d.subject_id === f.id));
  const withheld = without.filter((f) => onFile.some((d) => d.subject_id === f.id)).map((f) => f.name);
  const none = without.filter((f) => !onFile.some((d) => d.subject_id === f.id)).map((f) => f.name);
  if (none.length) result.nothing_on_file_for = none;
  if (withheld.length) result.not_available_with_your_access = withheld;
  if (attach.length) result.attach = attach;
  return result;
}

/** The definition the model is shown. Static: who may see which paper is decided per paper at the run. */
export const findDocumentsTool: Anthropic.Tool = {
  name: "find_documents",
  description:
    "Find papers on file — a truck's or trailer's registration, IRP cab card, annual inspection, title, lease, " +
    "permit; a driver's CDL, medical card and file papers; the company's insurance, IFTA licence, permits — and " +
    "offer them as Download buttons under the answer. Use when the person asks for, to send, print or download a " +
    "document. Default is the newest paper of each kind; all=true lists every paper of the kinds asked. Say in one " +
    "or two sentences what was found and for whom, name anything not on file, and never write a URL.",
  input_schema: {
    type: "object",
    properties: {
      subject: { type: "string", enum: [...DOCUMENT_SUBJECTS], description: "Whose papers: truck, trailer, driver, or company (carrier-wide papers)." },
      names: { type: "array", items: { type: "string" }, description: `Unit numbers or driver names as the person wrote them (at most ${MAX_DOCUMENT_SUBJECTS}). Not used for company.` },
      kinds: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional paper kinds: registration, irp, annual_inspection, title, lease, permit, insurance, ifta, cdl, medical_card. Omit for every kind.",
      },
      all: { type: "boolean", description: "Every paper of each kind, not only the newest." },
    },
    required: ["subject"],
  },
};
