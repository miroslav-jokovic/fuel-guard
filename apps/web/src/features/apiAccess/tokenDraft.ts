import { createTokenSchema, tokenRequestSchema, type CreateTokenRequest, type OrgMember, type TokenRequestBody } from "@silvicom/shared";
import { PRESET_ROLE, ceilingOf, type Levels, type Preset, type Reach } from "./scopeGrid";

/**
 * What the create / approve / request forms hold while an admin (or a member asking) fills them in, and
 * the one step that turns it into the request body. Validation is the CONTRACT's (`createTokenSchema`,
 * `tokenRequestSchema`) — the form never restates a limit like "≤ 365 days" or the IP pattern.
 */
export interface TokenDraft {
  forKind: "system" | "personal";
  userId: string | null;
  partnerName: string;
  preset: Preset;
  /** The role a Custom token acts as; Full and Read-only name their own (D-API18). */
  customRole: string;
  /** Null until the role's reach has arrived. */
  levels: Levels | null;
  name: string;
  purpose: string;
  expiresInDays: number;
  ipText: string;
  rateLimitPerMinute: number;
  mayStepUp: boolean;
}

export const newDraft = (): TokenDraft => ({
  forKind: "system",
  userId: null,
  partnerName: "",
  preset: "full",
  customRole: "dispatcher",
  levels: null,
  name: "",
  purpose: "",
  expiresInDays: 365,
  ipText: "",
  rateLimitPerMinute: 300,
  mayStepUp: false,
});

/** The role the token will act as: a person's own (a personal token is that person, D-API18), or the preset's. */
export function draftRole(d: TokenDraft, members: readonly OrgMember[]): string | null {
  if (d.forKind === "personal") return members.find((m) => m.userId === d.userId)?.role ?? null;
  return d.preset === "custom" ? d.customRole : PRESET_ROLE[d.preset];
}

const ips = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

type Built<T> = { ok: true; body: T } | { ok: false; error: string };

const firstIssue = (e: { issues: Array<{ message: string }> }) => e.issues[0]?.message ?? "Check the form";

export function toCreateBody(d: TokenDraft, members: readonly OrgMember[], max: Reach | null): Built<CreateTokenRequest> {
  const role = draftRole(d, members);
  if (!role) return { ok: false, error: d.forKind === "personal" ? "Choose a member" : "Choose a role" };
  if (!max || !d.levels) return { ok: false, error: "Loading what this role can reach…" };
  const parsed = createTokenSchema.safeParse({
    for: d.forKind === "personal" ? { kind: "personal", userId: d.userId ?? "" } : { kind: "system", partnerName: d.partnerName, role },
    settings: {
      name: d.name,
      ceiling: ceilingOf(max, d.levels),
      ipAllowlist: ips(d.ipText),
      rateLimitPerMinute: d.rateLimitPerMinute,
      mayStepUp: d.mayStepUp,
      expiresInDays: d.expiresInDays,
    },
  });
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false, error: firstIssue(parsed.error) };
}

/** A member's ask (D-API19): a role and the sections it needs, never a person — personal tokens are the admin's call. */
export function toRequestBody(d: TokenDraft, max: Reach | null): Built<TokenRequestBody> {
  const role = d.preset === "custom" ? d.customRole : PRESET_ROLE[d.preset];
  if (!max || !d.levels) return { ok: false, error: "Loading what this role can reach…" };
  const parsed = tokenRequestSchema.safeParse({
    integrationName: d.name,
    forCompany: d.partnerName.trim() || null,
    purpose: d.purpose,
    role,
    ceiling: ceilingOf(max, d.levels),
  });
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false, error: firstIssue(parsed.error) };
}
