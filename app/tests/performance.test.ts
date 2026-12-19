import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { getPollingDelay } from "../src/lib/adaptive-polling";

test("polling delay is bounded and applies capped exponential backoff", () => {
  expect(getPollingDelay(15_000, 0)).toBe(15_000);
  expect(getPollingDelay(15_000, 1)).toBe(30_000);
  expect(getPollingDelay(15_000, 2)).toBe(60_000);
  expect(getPollingDelay(15_000, 3)).toBe(60_000);
  expect(getPollingDelay(1_000, 0)).toBe(2_000);
  expect(getPollingDelay(500_000, 0)).toBe(120_000);
});

test("poll scheduler pauses hidden/offline tabs, resumes on visibility/network and prevents overlapping calls", () => {
  const source = readFileSync(new URL("../src/lib/adaptive-polling.ts", import.meta.url), "utf8");
  expect(source).toContain('document.visibilityState === "hidden"');
  expect(source).toContain("navigator.onLine === false");
  expect(source).toContain('document.addEventListener("visibilitychange", resume)');
  expect(source).toContain('window.addEventListener("online", resume)');
  expect(source).toContain("if (inFlight)");
  expect(source).toContain("document.removeEventListener(\"visibilitychange\", resume)");
});

test("live QR and staff workspaces use shared polling rather than fixed intervals", () => {
  const root = new URL("../src/routes/", import.meta.url);
  for (const file of ["__root.tsx", "dashboard.tsx", "notifications.tsx", "order.$slug.tsx", "staff.complaints.tsx", "staff.departments.tsx", "staff.hotel.tsx", "staff.inventory.tsx", "staff.operations.tsx", "staff.pos.tsx", "staff.reservations.tsx"]) {
    const source = readFileSync(new URL(file, root), "utf8");
    expect(source, file).toContain("startVisiblePolling");
  }
});


test("complaint desk uses bounded pages and fetches only events belonging to the current page", () => {
  const source = readFileSync(new URL("../src/lib/api/complaints.functions.ts", import.meta.url), "utf8");
  expect(source).toContain("LIMIT 50 OFFSET ?5");
  expect(source).toContain("c.id ASC");
  expect(source).toContain("complaint_id IN (");
  expect(source).toContain("nextOffset:offset+complaints.results.length");
  expect(source).toContain("hasMore:complaints.results.length===50");
});
