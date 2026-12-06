import { driverDocumentSubmitSchema, type DriverDocumentSubmit } from '@silvicom/shared';

/**
 * The pure half of the "My papers" send (DF-14, `handlers.ts` `sendDriverDocument`), so it is tested without the
 * native modules the handler needs.
 */

/**
 * The submit body: the record id is the review row's id (DOC1), so a replay is the same row. Parsed by the shared
 * schema, so a record queued with a kind this build no longer offers fails as malformed, not as a 422 retried forever.
 */
export function driverDocumentSubmitBody(
  record: { id: string; payload: unknown },
  sourceId: string,
  sha256: string,
): DriverDocumentSubmit | null {
  const kind = (record.payload as { kind?: unknown } | null)?.kind;
  const parsed = driverDocumentSubmitSchema.safeParse({ action_id: record.id, kind, source_id: sourceId, sha256 });
  return parsed.success ? parsed.data : null;
}

/**
 * Whether a refused PUT is the object already being there — an earlier attempt that uploaded and then lost the
 * submit — which is success on a replay, as for stop photos. Storage answers that as 400 or 409 with "already exists"
 * or "Duplicate" in the body.
 */
export const uploadAlreadyThere = (status: number, body: string): boolean =>
  (status === 400 || status === 409) && /already exists|duplicate/i.test(body);
