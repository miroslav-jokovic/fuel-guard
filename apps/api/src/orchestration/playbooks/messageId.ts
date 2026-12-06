// One message id per playbook decision, chosen before the call (D-ORC14) and the same on every replay. Formatted as
// an RFC 9562 version-5-shaped uuid so the driver thread can store it as `messages.id` (`messaging.message_driver`,
// M2). Written once for every playbook here (ORC-P3) rather than once per playbook: idling's ids are unchanged —
// `idlingMessageId` hands this the same seed it always hashed.
import { createHash } from "node:crypto";

export function playbookMessageId(seed: string): string {
  const h = createHash("sha256").update(seed).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
