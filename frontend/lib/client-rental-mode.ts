import type { DashboardClient } from "@/lib/types";

/**
 * The face of a home-board Client card's rental button:
 *   - "manage": the owner of a listed or rented Client;
 *   - "mine": its tenant;
 *   - "rent": any other signed-in user while the Client is listed and free.
 */
export type ClientRentalMode = "manage" | "mine" | "rent";

const same = (left?: string | null, right?: string | null) =>
  !!left && !!right && left.trim().toLowerCase() === right.trim().toLowerCase();

/** Which face the viewer gets, or null for no button (guests, and bystanders of a rented Client). */
export function clientRentalMode(
  client: Pick<DashboardClient, "rental" | "installation">,
  viewerEmail?: string | null,
): ClientRentalMode | null {
  if (!viewerEmail) return null;
  const { rental, installation } = client;
  if (same(installation.ownerEmail, viewerEmail) && (installation.marketListed || rental)) return "manage";
  // Only the buyer holds the control id; the tenant email reaches the buyer,
  // the seller and admins, so it is matched against the viewer as well.
  if (rental) return rental.controlId || same(rental.tenantEmail, viewerEmail) ? "mine" : null;
  return installation.marketListed ? "rent" : null;
}
