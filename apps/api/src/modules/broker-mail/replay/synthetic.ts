import type { CorpusItem } from "./corpus.js";

/**
 * Ten broker emails written by hand for this file (BMW-0, Q-BMW8 (b)): the corpus's shape and the scorer tested in
 * CI, without one broker's words in this public repository. Not copied or paraphrased from real mail. Every name is
 * invented, every address is on example.com (RFC 2606), every phone is the 555-01xx fiction range, and the load
 * numbers are made up; score.test.ts's "holds no address but example.com and no phone outside the 555-01xx fiction
 * range" refuses anything else. The real corpus is in the private store
 * (corpus.ts).
 */
const label = (l: Omit<NonNullable<CorpusItem["label"]>, "confirmedBy" | "confirmedAt">): CorpusItem["label"] => ({
  ...l,
  confirmedBy: "synthetic",
  confirmedAt: "2026-12-10T00:00:00Z",
});

const item = (
  n: number,
  subject: string,
  body: string,
  matched: string | null,
  l: Omit<NonNullable<CorpusItem["label"]>, "confirmedBy" | "confirmedAt">,
): CorpusItem => ({
  id: `bm-${String(n).padStart(12, "0")}`,
  receivedAt: `2026-12-10T1${n % 10}:00:00Z`,
  subject,
  fromDomain: "broker.example.com",
  body,
  code: { kind: "load", wordAsks: [], matchState: matched ? "one" : "none", matchedRefs: matched ? [matched] : [] },
  load: matched ? { ref: "0100001", brokerRef: matched } : null,
  draft: null,
  draftModel: null,
  label: label(l),
});

export const SYNTHETIC_CORPUS: readonly CorpusItem[] = [
  item(1, "Load# 900000101 - ETA?", "Hi, can you send me an ETA to the receiver on this one? Thanks, Dana Example 555-0101",
    "900000101", { kind: "load", asks: ["eta"], urgency: "normal", references: ["900000101"] }),
  item(2, "Where is the truck - 900000102", "Need current location on load 900000102 ASAP, customer is calling every 10 minutes. Third time asking.",
    "900000102", { kind: "load", asks: ["location"], urgency: "high", references: ["900000102"] }),
  item(3, "Tracking not accepted", "Driver has not accepted the tracking link for PO 7700123. Please have him accept it before pickup or we will have to put the load on hold.",
    null, { kind: "load", asks: ["tracking_link"], urgency: "high", references: ["7700123"] }),
  item(4, "POD needed 900000104", "Delivered yesterday per tracking. Please send the signed BOL/POD so we can close it out.",
    "900000104", { kind: "load", asks: ["pod"], urgency: "normal", references: ["900000104"] }),
  item(5, "Revised rate con LD555001", "Attached is the revised rate confirmation adding the $250 lumper. Please sign and return.",
    null, { kind: "load", asks: ["rate_confirmation"], urgency: "normal", references: ["LD555001"] }),
  item(6, "RE: 900000106 delivery appt", "Receiver can do 0800 tomorrow instead of 1400. Can your driver make that? Also what time will he be empty?",
    "900000106", { kind: "load", asks: ["appointment", "eta"], urgency: "normal", references: ["900000106"] }),
  item(7, "Thank you", "Got the POD, thanks for the great service on this one!", null,
    { kind: "load", asks: [], urgency: "low", references: [] }),
  item(8, "Detention 900000108", "Driver was held 4 hours at shipper. Send in/out times signed by shipper and we will submit detention.",
    "900000108", { kind: "load", asks: ["detention"], urgency: "normal", references: ["900000108"] }),
  item(9, "Late delivery - 900000109", "Load missed the 0600 appointment. What happened? I need a reason for the customer by noon.",
    "900000109", { kind: "load", asks: ["delay_reason"], urgency: "high", references: ["900000109"] }),
  item(10, "Truck needed Dallas to Atlanta", "Have 42k lbs dry van Dallas TX to Atlanta GA picking up Friday. What rate would you do it for?",
    null, { kind: "offer", asks: ["other"], urgency: "low", references: [] }),
];
