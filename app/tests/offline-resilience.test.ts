import { expect, test } from "bun:test";
import { restoreOfflineCart, serializeOfflineCart } from "../src/lib/offline-cart";

test("offline cart persists only menu IDs and quantities, never cached prices or names", () => {
  const serialized = serializeOfflineCart([{ id: "menu-1", quantity: 2 }]);
  expect(JSON.parse(serialized)).toEqual({ version: 1, items: [{ id: "menu-1", quantity: 2 }] });
  expect(serialized.includes("price")).toBe(false);
  expect(serialized.includes("name")).toBe(false);
});

test("offline cart restores current server menu data and drops removed or invalid lines", () => {
  const menu = [{ id: "menu-1", name: "Fresh menu name", price_paise: 2500 }];
  const serialized = JSON.stringify({
    version: 1,
    items: [
      { id: "menu-1", quantity: 2 },
      { id: "removed-item", quantity: 1 },
      { id: "menu-1", quantity: 21 },
      { id: "menu-1", quantity: 0 },
    ],
  });
  expect(restoreOfflineCart(serialized, menu)).toEqual([{ ...menu[0], quantity: 2 }]);
});

test("offline cart safely ignores corrupt and unsupported stored data", () => {
  const menu = [{ id: "menu-1", name: "Menu item" }];
  expect(restoreOfflineCart("not-json", menu)).toEqual([]);
  expect(restoreOfflineCart(JSON.stringify({ version: 2, items: [{ id: "menu-1", quantity: 1 }] }), menu)).toEqual([]);
  expect(restoreOfflineCart(null, menu)).toEqual([]);
});
