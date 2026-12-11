/**
 * The email says "training videos", not "safety videos": the platform carries more than one course since
 * the Samsara Driver app course (SAMSARA-DRIVER-APP-TRAINING-PLAN §10.1, "the same platform"), and the
 * course's own title says which. The TEXT (`trainingLinkText`) still says "safety videos" on purpose: it
 * is quoted word for word in the driver number's toll-free filing (927fc6df…, refiled 2026-12-01), and a
 * message that differs from the filing while it is under review risks the approval. It changes after the
 * number reads Verified, in its own PR.
 */
export function trainingEmail(carrier: string, firstName: string, courseTitle: string, link: string, dueOn: string | null) {
  const due = dueOn ? ` Please finish by ${dueOn}.` : "";
  const text =
    `Hi ${firstName},\n\n${carrier} has sent you training videos: ${courseTitle}. Each one is a few minutes, with a short quiz after it.${due}\n\n` +
    `Watch them only when you are parked:\n${link}\n\nThe link is yours; please do not share it.\n`;
  const html =
    `<p>Hi ${esc(firstName)},</p><p>${esc(carrier)} has sent you training videos: <b>${esc(courseTitle)}</b>. Each one is a few minutes, with a short quiz after it.${esc(due)}</p>` +
    `<p><a href="${esc(link)}" style="display:inline-block;padding:12px 18px;background:#1f4e8c;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Open my training videos</a></p>` +
    `<p>Watch them only when you are parked. The link is yours; please do not share it.</p>`;
  return { subject: `${carrier}: your training videos`, text, html };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
