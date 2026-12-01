import { clientTunnelDisplayUrl } from "@/components/dashboard/share-dashboard-utils";
import type { DashboardClient } from "@/lib/types";

/**
 * Which Client operations the viewer may use, decided from the Router's
 * per-viewer flags. The board shows them only behind the card's "Ops" button,
 * and shows that button only when at least one is allowed:
 *
 * - owner, not rented: console, terminal, upgrade, restart, subdomain change, shutdown
 * - tenant: console, upgrade and restart (never the terminal on the seller's machine)
 * - the Router owner, not rented: shutdown (a fixed platform rule)
 * - owner while the Client is rented out, and everyone else: nothing
 *
 * Nobody shuts down a rented Client.
 *
 * Logs and chat are not operations; they stay public on the card.
 */
export type ClientOpsAccess = {
  console: boolean;
  terminal: boolean;
  /** May inspect and start upgrades; the upgrade item may still hide while nothing is to do. */
  upgrade: boolean;
  /** Same rule as upgrade. */
  restart: boolean;
  /** "Change subdomain" (修改子域). */
  changeSubdomain: boolean;
  /** Graceful exit; the Client stays stopped until `tokenswitch-client resume`. */
  shutdown: boolean;
};

const NO_OPS: ClientOpsAccess = {
  console: false, terminal: false, upgrade: false, restart: false, changeSubdomain: false, shutdown: false,
};

export function clientOpsAccess(client: DashboardClient, canChangeSubdomain: boolean): ClientOpsAccess {
  const tunnel = !!clientTunnelDisplayUrl(client.clientTunnel?.tunnelUrl);
  const rented = !!client.rental;
  // The owner of a rented-out Client hands operations to the tenant, who is
  // the only viewer with the lease's control id.
  const tenant = rented && !!client.rental?.controlId;
  if (rented && !tenant) return NO_OPS;
  return {
    console: tunnel && client.canOpenClientConsole === true,
    terminal: tunnel && !rented && client.canOpenClientTerminal === true,
    upgrade: client.canUpgrade === true,
    restart: client.canRestart === true,
    // The board offers the change from emails and route state; the Router's
    // owner check (the console flag of an unrented Client) has the last word.
    changeSubdomain: !rented && canChangeSubdomain && client.canOpenClientConsole === true,
    shutdown: !rented && client.canShutdown === true,
  };
}
