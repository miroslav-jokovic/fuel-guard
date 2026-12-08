/**
 * WORKAROUND (owner ruling 2026-12-08, plan D-BMR16): whether this gateway signs in with the EFS
 * registration's client secret instead of badge 2's AWS federation — and the narrow conditions under which
 * it may. It works around Exchange not scoping badge 2 to the dispatch group (nobody with an Exchange-admin
 * role is available until about 2026-12-28). What removes it: IT scopes badge 2, the owner deletes
 * CLIENT_SECRET_PARAM and SECRET_CLIENT_ID from the gateway's parameters, and the next cold start is back on
 * federation with nothing else to change.
 *
 * Pure, so every refusal is a test (`secretSignIn.test.ts`). The conditions:
 *  · PRODUCTION ONLY. Staging deploys every merge within minutes and no release approval stands in front of
 *    it, so a staging gateway holding a tenant-wide secret would let one merged change read any mailbox.
 *    Decided by the gateway's own parameter path, which setup.sh fixes per environment.
 *  · ONE PARAMETER NAME. CLIENT_SECRET_PARAM must name the app server's own EFS_GRAPH_CLIENT_SECRET, so
 *    the secret has one copy in AWS (a rotation reaches the gateway) and a typo cannot point it elsewhere.
 *    The role is also allowed to read only that one parameter outside its own path (setup.sh).
 *  · ITS OWN CLIENT ID. SECRET_CLIENT_ID is the EFS registration's id; CLIENT_ID stays badge 2's, so
 *    undoing the workaround is deleting two parameters, not remembering an old value.
 * Half a configuration is refused, never guessed: one of the two parameters without the other throws.
 * The date window and the approved list are enforced in the database (0741) and by `runCycle`.
 */
import { isRecordId } from "@silvicom/shared";

export const SECRET_PARAM_PATH = "/silvicom-mailgw/production";
export const EFS_SECRET_PARAMETER = "/silvicom/production/api/EFS_GRAPH_CLIENT_SECRET";

export class SecretSignInRefused extends Error {
  constructor(reason: string) {
    super(`secret sign-in refused: ${reason}`);
    this.name = "SecretSignInRefused";
  }
}

export interface SecretSignIn { parameter: string; clientId: string }

export function secretSignInFrom(
  paramPath: string,
  settings: { CLIENT_SECRET_PARAM?: string; SECRET_CLIENT_ID?: string },
): SecretSignIn | null {
  const param = settings.CLIENT_SECRET_PARAM;
  const clientId = settings.SECRET_CLIENT_ID;
  if (!param && !clientId) return null;
  if (!param || !clientId) throw new SecretSignInRefused("CLIENT_SECRET_PARAM and SECRET_CLIENT_ID come together");
  if (paramPath !== SECRET_PARAM_PATH) throw new SecretSignInRefused("only the production gateway may use it");
  if (param !== EFS_SECRET_PARAMETER) throw new SecretSignInRefused("CLIENT_SECRET_PARAM names another parameter");
  // An Entra application id is a GUID — the platform's one id rule (D-US13), not a copy of it.
  if (!isRecordId(clientId)) throw new SecretSignInRefused("SECRET_CLIENT_ID is not an application id");
  return { parameter: param, clientId };
}
