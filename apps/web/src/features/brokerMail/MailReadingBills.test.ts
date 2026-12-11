import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import MailReadingBills from "./MailReadingBills.vue";

/**
 * Mail reading's repair-bill lines (lane M step (4)). What would mislead an admin: a bill nobody will read not shown,
 * its reason missing, or a section shown for a company with no bills at all. Mailboxes and files are invented.
 */
describe("MailReadingBills", () => {
  it("shows nothing when no bill waits and none failed", () => {
    expect(mount(MailReadingBills, { props: { bills: { waiting: 0, notRead: [] } } }).find("[data-test='mr-bills']").exists()).toBe(false);
  });

  it("counts waiting bills without a warning when every bill is still on its way", () => {
    const w = mount(MailReadingBills, { props: { bills: { waiting: 1, notRead: [] } } });
    expect(w.get("[data-test='mr-bills-waiting']").text()).toBe("1 bill is waiting to be read.");
    expect(w.find("[data-test='mr-bills-not-read']").exists()).toBe(false);
  });

  it("lists each bill that could not be read with its mailbox, file and reason in words", () => {
    const w = mount(MailReadingBills, { props: { bills: { waiting: 2, notRead: [
      { mailbox: "bills@carrier.test", receivedAt: "2026-12-09T15:00:00Z", fileName: "big.pdf", reason: "store_timed_out" },
      { mailbox: "bills@carrier.test", receivedAt: "2026-12-08T15:00:00Z", fileName: null, reason: "worker_refused" },
    ] } } });
    expect(w.get("[data-test='mr-bills-waiting']").text()).toBe("2 bills are waiting to be read.");
    expect(w.get("[data-test='mr-bills-not-read']").text()).toContain("2 bills could not be read");
    const t = w.text();
    for (const s of ["big.pdf", "Too large to store in time", "A file with no name", "The bills worker could not open it", "bills@carrier.test"]) expect(t).toContain(s);
  });
});
