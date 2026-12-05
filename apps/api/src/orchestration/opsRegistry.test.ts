import { describe, expect, it } from "vitest";
import type { AnyPlaybookRuntime } from "../modules/ops/index.js";
import { briefingWorkers, OPS_SHADOW_COUNTS_FROM } from "./opsRegistry.js";

/**
 * The briefing's list of workers (ORC-R5, ORC-I2) is the runner's own list: each worker carries the comparison
 * reader registered for it and the release its Shadow days count from (D-ORC111), and nothing else.
 */
const playbook = (key: string, worker: boolean) => ({ contract: { key, label: key.toUpperCase() }, worker: worker ? {} : undefined }) as unknown as AnyPlaybookRuntime;

describe("briefingWorkers (ORC-I2)", () => {
  it("lists only playbooks with a worker, each with its declared Shadow start and its comparison reader when there is one", () => {
    const compare = async () => ({ agreed: 0, workerOnly: 0, ruleOnly: 0 });
    const out = briefingWorkers([playbook("idling", true), playbook("tires", false), playbook("fuel", true)], { fuel: compare });
    expect(out).toEqual([
      { key: "idling", label: "IDLING", shadowSince: OPS_SHADOW_COUNTS_FROM.idling },
      { key: "fuel", label: "FUEL", compare },
    ]);
  });

  it("idling's Shadow counts from the instant v2026.12.05 went live, not from the release before it", () => {
    expect(OPS_SHADOW_COUNTS_FROM.idling).toBe("2026-12-05T12:17:31.926Z");
  });
});
