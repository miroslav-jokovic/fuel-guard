import { describe, expect, it } from "vitest";
import { BROKER_MAIL_BODY_MAX } from "@silvicom/shared";
import { ownWords } from "./mailbox.js";

// D-BMW4: the page shows the sender's own words; the quoted thread below them is other people's mail.
describe("ownWords", () => {
  it("keeps the text above Outlook's Original Message separator", () => {
    expect(ownWords("ETA please?\r\n\r\n-----Original Message-----\r\nFrom: x\r\nold")).toBe("ETA please?");
  });
  it("cuts at a Gmail 'On … wrote:' line and an Outlook From: header", () => {
    expect(ownWords("Need POD\nOn Mon, Dec 8, 2026 at 9:00 AM Ann <ann@carrier.com> wrote:\n> earlier")).toBe("Need POD");
    expect(ownWords("Revised RC attached\n\nFrom: Ann <ann@carrier.com>\nSent: Monday\nold")).toBe("Revised RC attached");
  });
  it("drops quoted '>' lines and squeezes blank runs", () => {
    expect(ownWords("> old line\nNew line\n\n\n\nSecond")).toBe("New line\n\nSecond");
  });
  it("is null when nothing of the sender's own is left, and caps a long text", () => {
    expect(ownWords("> only quoted")).toBeNull();
    expect(ownWords(null)).toBeNull();
    expect(ownWords("x".repeat(BROKER_MAIL_BODY_MAX + 50))?.length).toBe(BROKER_MAIL_BODY_MAX);
  });
});
