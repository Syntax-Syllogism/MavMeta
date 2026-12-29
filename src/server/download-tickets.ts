import { randomBytes } from "node:crypto";

const DOWNLOAD_TICKET_TTL_MS = 60_000;

/**
 * Single-use permits for downloads the browser makes by navigation, which cannot
 * send the session header.
 */
export class DownloadTickets<TRequest> {
  private readonly tickets = new Map<string, { request: TRequest; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(request: TRequest): string {
    for (const [ticket, entry] of this.tickets) {
      if (entry.expiresAt <= this.now()) this.tickets.delete(ticket);
    }
    const ticket = randomBytes(32).toString("hex");
    this.tickets.set(ticket, { request, expiresAt: this.now() + DOWNLOAD_TICKET_TTL_MS });
    return ticket;
  }

  redeem(ticket: string): TRequest | undefined {
    const entry = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return entry && entry.expiresAt > this.now() ? entry.request : undefined;
  }
}
