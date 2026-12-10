import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { ref } from "vue";
import type { MailReadingAdded } from "@silvicom/shared";
import MailReadingAddedList from "./MailReadingAddedList.vue";
import { NOT_APPROVED_STATUS, addedMailboxStatus } from "./brokerMailRows";

/**
 * Settings › Mail reading's "Other mailboxes" (RW-M2, audit M#7, 2026-12-09: nothing in apps/web covered it). What
 * would mislead an admin: a mailbox nobody reads shown as read, the reason missing, or the owner's approved list
 * worded one way here and another way on the dispatchers' list above (M#11). Mailboxes are invented.
 */

vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./useBrokerMail", () => ({ useRemoveListedMailbox: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }) }));
vi.mock("./MailReadingAddDrawer.vue", () => ({ default: { name: "MailReadingAddDrawer", render: () => null } }));

const row = (o: Partial<MailReadingAdded> = {}): MailReadingAdded => ({
  mailbox: "bills@carrier-a.example",
  purposes: ["repair_bills"],
  readFor: ["repair_bills"],
  notApproved: false,
  ownerUserId: null,
  ownerName: null,
  state: "connected",
  lastReadAt: "2026-12-09T15:00:00Z",
  ...o,
});

describe("MailReadingAddedList's status (M#7)", () => {
  it("says why a mailbox is not read: off the owner's list, owner gone, not connected, full, never tried", () => {
    expect(addedMailboxStatus(row({ notApproved: true }))).toEqual(NOT_APPROVED_STATUS);
    expect(addedMailboxStatus(row({ readFor: [] }))).toMatchObject({ tone: "caution", text: "Not read" });
    expect(addedMailboxStatus(row({ state: "not_connected" }))).toMatchObject({ tone: "caution", text: "Not connected", hint: "Ask IT to add bills@carrier-a.example to the mail group." });
    expect(addedMailboxStatus(row({ state: "over_quota" }))).toMatchObject({ tone: "warning", text: "Mailbox full" });
    expect(addedMailboxStatus(row({ state: null, lastReadAt: null }))).toMatchObject({ tone: "neutral", text: "Not read yet" });
    expect(addedMailboxStatus(row())).toMatchObject({ tone: "success", text: "Read" });
  });

  it("a mailbox off the owner's list is never 'Read', even when Outlook last said connected", () => {
    expect(addedMailboxStatus(row({ notApproved: true, state: "connected" })).text).toBe("Not approved");
  });

  it("renders each row's word and reason, with one wording for 'not approved' (M#11)", () => {
    const w = mount(MailReadingAddedList, {
      props: {
        added: [row(), row({ mailbox: "shop@carrier-a.example", notApproved: true })],
        members: [],
        mailDomains: ["carrier-a.example"],
        configured: true,
      },
    });
    const text = w.text();
    expect(text).toContain("bills@carrier-a.example");
    expect(text).toContain("Read");
    expect(text).toContain("Not approved");
    expect(text).toContain("Only the owner can approve it.");
    expect(text).not.toContain("Not read ·");
  });

  it("an empty list says nothing is read besides the dispatchers", () => {
    const w = mount(MailReadingAddedList, { props: { added: [], members: [], mailDomains: [], configured: false } });
    expect(w.text()).toContain("No other mailbox is read.");
  });
});
