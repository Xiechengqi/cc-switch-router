import assert from "node:assert/strict";
import test from "node:test";
import { clientRentalMode } from "./client-rental-mode";
import type { DashboardClient } from "./types";

const OWNER = "owner@example.com";
const TENANT = "tenant@example.com";

function client(rental?: Partial<NonNullable<DashboardClient["rental"]>>, marketListed = true) {
  return {
    installation: { id: "i-1", platform: "linux", appVersion: "1", createdAt: "", lastSeenAt: "", ownerEmail: OWNER, marketListed },
    rental: rental ? { state: "active", selfRental: false, exclusiveManagement: true, ...rental } : undefined,
  } as Pick<DashboardClient, "rental" | "installation">;
}

test("a listed, free Client: the owner manages it, other signed-in users rent it, guests see nothing", () => {
  assert.equal(clientRentalMode(client(), OWNER), "manage");
  assert.equal(clientRentalMode(client(), "OWNER@example.com "), "manage");
  assert.equal(clientRentalMode(client(), "someone@example.com"), "rent");
  assert.equal(clientRentalMode(client(), null), null);
  assert.equal(clientRentalMode(client(undefined, false), "someone@example.com"), null);
  assert.equal(clientRentalMode(client(undefined, false), OWNER), null);
});

test("a rented Client: the owner still manages it, the tenant sees their rental, nobody else gets a button", () => {
  assert.equal(clientRentalMode(client({ tenantEmail: TENANT }), OWNER), "manage");
  assert.equal(clientRentalMode(client({ controlId: "lease-1", tenantEmail: TENANT }), TENANT), "mine");
  // Starting, or without exclusive management: no control id, the email still matches.
  assert.equal(clientRentalMode(client({ state: "starting", tenantEmail: TENANT }), TENANT), "mine");
  assert.equal(clientRentalMode(client({}), "someone@example.com"), null);
  // Unlisted while rented: the owner keeps the way in.
  assert.equal(clientRentalMode(client({ tenantEmail: TENANT }, false), OWNER), "manage");
});
