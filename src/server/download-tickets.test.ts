import { describe, expect, it } from "vitest";

import { DownloadTickets } from "./download-tickets";

describe("DownloadTickets", () => {
  it("redeems a ticket once, within its lifetime", () => {
    let now = 0;
    const tickets = new DownloadTickets<string>(() => now);

    const used = tickets.issue("job-1");
    expect(tickets.redeem(used)).toBe("job-1");
    expect(tickets.redeem(used)).toBeUndefined();

    const expired = tickets.issue("job-2");
    now = 60_000;
    expect(tickets.redeem(expired)).toBeUndefined();
    expect(tickets.redeem("never-issued")).toBeUndefined();
  });
});
