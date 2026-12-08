import { describe, expect, it } from "vitest";
import { EFS_SECRET_PARAMETER, SECRET_PARAM_PATH, secretSignInFrom, SecretSignInRefused } from "./secretSignIn.js";

const APP = "3f3395d0-0000-4000-8000-000000000000";

describe("secretSignInFrom (D-BMR16 workaround)", () => {
  it("neither parameter: federation, exactly as before", () => {
    expect(secretSignInFrom(SECRET_PARAM_PATH, {})).toBeNull();
    expect(secretSignInFrom("/silvicom-mailgw/staging", {})).toBeNull();
  });

  it("production with the EFS parameter's name and the EFS app id: signs in with the secret", () => {
    expect(secretSignInFrom(SECRET_PARAM_PATH, { CLIENT_SECRET_PARAM: EFS_SECRET_PARAMETER, SECRET_CLIENT_ID: APP }))
      .toEqual({ parameter: EFS_SECRET_PARAMETER, clientId: APP });
  });

  it("is refused on staging, where every merge deploys without a release approval", () => {
    expect(() => secretSignInFrom("/silvicom-mailgw/staging", { CLIENT_SECRET_PARAM: EFS_SECRET_PARAMETER, SECRET_CLIENT_ID: APP }))
      .toThrow(SecretSignInRefused);
  });

  it("is refused for any other parameter name, so a typo cannot point the gateway at another secret", () => {
    for (const name of ["/silvicom/production/api/SUPABASE_SERVICE_ROLE_KEY", "/silvicom/staging/api/EFS_GRAPH_CLIENT_SECRET", `${EFS_SECRET_PARAMETER} `]) {
      expect(() => secretSignInFrom(SECRET_PARAM_PATH, { CLIENT_SECRET_PARAM: name, SECRET_CLIENT_ID: APP })).toThrow(/another parameter/);
    }
  });

  it("half a configuration is refused, never guessed", () => {
    expect(() => secretSignInFrom(SECRET_PARAM_PATH, { CLIENT_SECRET_PARAM: EFS_SECRET_PARAMETER })).toThrow(/come together/);
    expect(() => secretSignInFrom(SECRET_PARAM_PATH, { SECRET_CLIENT_ID: APP })).toThrow(/come together/);
    expect(() => secretSignInFrom(SECRET_PARAM_PATH, { CLIENT_SECRET_PARAM: EFS_SECRET_PARAMETER, SECRET_CLIENT_ID: "efs app" })).toThrow(/application id/);
  });
});
