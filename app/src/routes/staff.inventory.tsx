import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ArrowLeft, Boxes, ClipboardList, Package, Plus, RefreshCw, Save, ShieldCheck, Truck, Trash2 } from "lucide-react";
import {
  adjustInventoryStock, createInventoryIngredient, createInventoryPurchase, createInventorySupplier, createInventoryUnit,
  deleteInventoryRecipe, getInventoryWorkspace, recordInventoryOpeningStock, recordInventoryWastage, saveInventoryRecipe,
  setInventoryDeductionStage, setInventoryThreshold,
} from "../lib/api/inventory.functions";
import { startVisiblePolling } from "../lib/adaptive-polling";
import { getOwnerProfile } from "../lib/api/owner-auth.functions";
import { listTenantBranches } from "../lib/api/tenant-admin.functions";
import { getStaffProfile } from "../lib/api/staff.functions";

export const Route = createFileRoute("/staff/inventory")({ component: InventoryWorkspace });
type Board = Awaited<ReturnType<typeof getInventoryWorkspace>>;
type Tab = "stock" | "purchases" | "recipes" | "suppliers";
const money = (paise: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(paise / 100);

function InventoryWorkspace() {
  const navigate = useNavigate();
  const [board, setBoard] = useState<Board | null>(null);
  const [branchId, setBranchId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<Tab>("stock");
  const [ingredientName, setIngredientName] = useState("");
  const [ingredientSku, setIngredientSku] = useState("");
  const [baseUnitId, setBaseUnitId] = useState("unit.g");
  const [lowThreshold, setLowThreshold] = useState("0");
  const [movementIngredient, setMovementIngredient] = useState("");
  const [movementUnit, setMovementUnit] = useState("unit.g");
  const [movementQuantity, setMovementQuantity] = useState("");
  const [movementReason, setMovementReason] = useState("");
  const [purchaseIngredient, setPurchaseIngredient] = useState("");
  const [purchaseUnit, setPurchaseUnit] = useState("unit.kg");
  const [purchaseQuantity, setPurchaseQuantity] = useState("");
  const [purchaseCost, setPurchaseCost] = useState("");
  const [purchaseSupplier, setPurchaseSupplier] = useState("");
  const [purchaseInvoice, setPurchaseInvoice] = useState("");
  const [recipeMenu, setRecipeMenu] = useState("");
  const [recipeIngredient, setRecipeIngredient] = useState("");
  const [recipeUnit, setRecipeUnit] = useState("unit.g");
  const [recipeQuantity, setRecipeQuantity] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [supplierPhone, setSupplierPhone] = useState("");
  const [supplierEmail, setSupplierEmail] = useState("");
  const [unitCode, setUnitCode] = useState("");
  const [unitName, setUnitName] = useState("");
  const [unitDimension, setUnitDimension] = useState<"mass" | "volume" | "count">("mass");
  const [unitFactor, setUnitFactor] = useState("1");
  const [stage, setStage] = useState<"accepted" | "prepared" | "completed">("accepted");
  const [thresholds, setThresholds] = useState<Record<string, string>>({});
  const [purchaseKey, setPurchaseKey] = useState<string | null>(null);
  const [movementKey, setMovementKey] = useState<string | null>(null);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const owner = await getOwnerProfile();
      if (owner.authenticated) {
        const locations = await listTenantBranches();
        const active = locations.branches.filter((item) => item.active === 1);
        const selected = branchId && active.some((item) => item.id === branchId) ? branchId : active[0]?.id;
        if (!selected) { setError("Create an active branch before setting up inventory."); setBoard(null); return; }
        if (selected !== branchId) setBranchId(selected);
        const next = await getInventoryWorkspace({ data: { branchId: selected } });
        setBoard(next); setStage(next.deductionStage as typeof stage);
      } else {
        const staff = await getStaffProfile();
        if (!staff.authenticated) { await navigate({ to: "/staff-login" }); return; }
        const next = await getInventoryWorkspace({ data: {} });
        setBranchId(next.branch.id); setBoard(next);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load inventory.");
    } finally { setLoading(false); }
  }, [branchId, navigate]);

  useEffect(() => {
    const stopPolling = startVisiblePolling(() => refresh(true), 30000);
    window.setTimeout(() => void refresh(), 0);
    return stopPolling;
  }, [refresh]);

  async function run(action: () => Promise<unknown>, success: string): Promise<boolean> {
    setBusy(true); setError(""); setMessage("");
    try { await action(); await refresh(true); setMessage(success); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The inventory update failed."); return false; }
    finally { setBusy(false); }
  }

  async function addIngredient(event: FormEvent) {
    event.preventDefault();
    if (await run(() => createInventoryIngredient({ data: { name: ingredientName, sku: ingredientSku, baseUnitId: baseUnitId as "unit.g" | "unit.ml" | "unit.pcs", lowStockThreshold: Number(lowThreshold) } }), "Ingredient added.")) { setIngredientName(""); setIngredientSku(""); }
  }
  async function addOpening(event: FormEvent) {
    event.preventDefault(); if (!board || !movementIngredient) return;
    const key = movementKey ?? crypto.randomUUID(); setMovementKey(key);
    if (await run(() => recordInventoryOpeningStock({ data: { branchId, ingredientId: movementIngredient, unitId: movementUnit, quantity: Number(movementQuantity), idempotencyKey: key, note: "Opening stock" } }), "Opening stock recorded.")) { setMovementKey(null); setMovementQuantity(""); }
  }
  async function addWastage(event: FormEvent) {
    event.preventDefault(); if (!movementIngredient) return;
    const key = movementKey ?? crypto.randomUUID(); setMovementKey(key);
    if (await run(() => recordInventoryWastage({ data: { branchId, ingredientId: movementIngredient, unitId: movementUnit, quantity: Number(movementQuantity), idempotencyKey: key, reason: movementReason } }), "Wastage recorded.")) { setMovementKey(null); setMovementQuantity(""); setMovementReason(""); }
  }
  async function submitAdjustment(direction: "add" | "remove") {
    if (!movementIngredient) return;
    const key = movementKey ?? crypto.randomUUID(); setMovementKey(key);
    if (await run(() => adjustInventoryStock({ data: { branchId, ingredientId: movementIngredient, unitId: movementUnit, quantity: Number(movementQuantity), idempotencyKey: key, direction, reason: movementReason } }), "Stock adjustment saved.")) { setMovementKey(null); setMovementQuantity(""); setMovementReason(""); }
  }
  async function addPurchase(event: FormEvent) {
    event.preventDefault(); if (!purchaseIngredient) return;
    const key = purchaseKey ?? crypto.randomUUID(); setPurchaseKey(key);
    if (await run(() => createInventoryPurchase({ data: { branchId, supplierId: purchaseSupplier || null, invoiceNumber: purchaseInvoice, idempotencyKey: key, items: [{ ingredientId: purchaseIngredient, unitId: purchaseUnit, quantity: Number(purchaseQuantity), unitCostPaise: Math.round(Number(purchaseCost) * 100) }] } }), "Purchase received and stock updated.")) { setPurchaseKey(null); setPurchaseQuantity(""); setPurchaseCost(""); setPurchaseInvoice(""); }
  }
  async function addRecipe(event: FormEvent) {
    event.preventDefault(); if (!recipeMenu || !recipeIngredient) return;
    if (await run(() => saveInventoryRecipe({ data: { menuItemId: recipeMenu, ingredientId: recipeIngredient, unitId: recipeUnit, quantity: Number(recipeQuantity) } }), "Recipe mapping saved.")) setRecipeQuantity("");
  }
  async function addSupplier(event: FormEvent) {
    event.preventDefault();
    if (await run(() => createInventorySupplier({ data: { name: supplierName, phone: supplierPhone, email: supplierEmail } }), "Supplier saved.")) { setSupplierName(""); setSupplierPhone(""); setSupplierEmail(""); }
  }
  async function addUnit(event: FormEvent) {
    event.preventDefault();
    if (await run(() => createInventoryUnit({ data: { code: unitCode, name: unitName, dimension: unitDimension, conversionFactor: Number(unitFactor) } }), "Custom unit added.")) { setUnitCode(""); setUnitName(""); setUnitFactor("1"); }
  }

  const selectedIngredient = board?.ingredients.find((item) => item.id === movementIngredient);
  const unitsFor = (dimension?: string) => board?.units.filter((unit) => !dimension || unit.dimension === dimension) ?? [];
  const baseUnits = board?.units.filter((unit) => ["unit.g", "unit.ml", "unit.pcs"].includes(unit.id)) ?? [];

  return <main className="ss-owner-page">
    <header className="ss-owner-header"><Link to={board?.isOwner ? "/dashboard" : "/staff"} className="ss-auth-brand"><span className="ss-brand-mark"><Package size={20}/></span><span>suvidha<span className="ss-brand-light">sathi</span><small>INVENTORY & WASTAGE</small></span></Link><div><span className="ss-owner-secure"><ShieldCheck size={14}/> Branch-scoped stock</span><button type="button" disabled={loading} onClick={() => void refresh()}><RefreshCw size={15}/> Refresh</button></div></header>
    <section className="ss-owner-main ss-staff-main">
      <div className="ss-owner-section-head"><div><span className="ss-auth-kicker">STOCK CONTROL</span><h2>Inventory & wastage</h2><p>Ingredients, supplier purchases, recipes and stock movements for this branch.</p></div><Link to={board?.isOwner ? "/dashboard" : "/staff"} className="ss-staff-back"><ArrowLeft size={14}/> Workspace</Link></div>
      {board?.isOwner && board.branches.length > 1 && <label className="ss-inventory-branch">Branch<select value={branchId} onChange={(event) => { setPurchaseKey(null); setMovementKey(null); setBranchId(event.target.value); }}>{board.branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      {error && <div className="ss-auth-alert" role="alert">{error}</div>}{message && <div className="ss-inventory-message" role="status">{message}</div>}{loading && !board && <div className="ss-owner-loading"><RefreshCw size={18}/> Loading inventory…</div>}
      {board && <>
        <div className="ss-hotel-metrics"><article><Package/><span>Ingredients</span><b>{board.ingredients.length}</b></article><article><AlertTriangle/><span>Low stock</span><b>{board.lowStockCount}</b></article><article><Truck/><span>Recent purchases</span><b>{board.purchases.length}</b></article></div>
        <nav className="ss-inventory-tabs">{(["stock", "purchases", "recipes", "suppliers"] as Tab[]).map((item) => <button type="button" key={item} className={tab === item ? "is-active" : ""} onClick={() => setTab(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</nav>
        {tab === "stock" && <>
          <div className="ss-inventory-grid">
            {board.canManage && <section className="ss-inventory-panel"><h3>Add ingredient</h3><form onSubmit={addIngredient}><label>Ingredient name<input required minLength={2} maxLength={100} value={ingredientName} onChange={(e) => setIngredientName(e.target.value)} placeholder="e.g. Basmati rice"/></label><label>SKU (optional)<input maxLength={40} value={ingredientSku} onChange={(e) => setIngredientSku(e.target.value)} placeholder="RICE-001"/></label><label>Base unit<select value={baseUnitId} onChange={(e) => setBaseUnitId(e.target.value)}>{baseUnits.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label><label>Low-stock alert threshold<input type="number" min="0" step="0.001" value={lowThreshold} onChange={(e) => setLowThreshold(e.target.value)}/></label><button disabled={busy || !ingredientName.trim()}><Plus size={14}/> Add ingredient</button></form></section>}
            {board.canAdjust && <section className="ss-inventory-panel"><h3>Opening stock / adjustment</h3><form onSubmit={addOpening}><label>Ingredient<select required value={movementIngredient} onChange={(e) => { setMovementKey(null); setMovementIngredient(e.target.value); const item = board.ingredients.find((x) => x.id === e.target.value); if (item) setMovementUnit(item.baseUnitId); }}><option value="">Choose ingredient</option>{board.ingredients.map((i) => <option key={i.id} value={i.id}>{i.name}{i.movementCount > 0 ? " · opening stock already recorded" : ""}</option>)}</select></label><label>Unit<select value={movementUnit} onChange={(e) => { setMovementKey(null); setMovementUnit(e.target.value); }}>{unitsFor(selectedIngredient?.dimension).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label><label>Quantity<input type="number" min="0.001" step="0.001" required value={movementQuantity} onChange={(e) => { setMovementKey(null); setMovementQuantity(e.target.value); }}/></label><button disabled={busy || !movementIngredient}><Plus size={14}/> Record opening stock</button></form><p className="ss-inventory-hint">Opening stock can be recorded once per ingredient and branch. Use adjustments for later corrections.</p></section>}
            {board.canWastage && <section className="ss-inventory-panel"><h3>Wastage</h3><form onSubmit={addWastage}>{!board.canAdjust && <><label>Ingredient<select required value={movementIngredient} onChange={(e) => { setMovementKey(null); setMovementIngredient(e.target.value); const item = board.ingredients.find((x) => x.id === e.target.value); if (item) setMovementUnit(item.baseUnitId); }}><option value="">Choose ingredient</option>{board.ingredients.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label><label>Unit<select value={movementUnit} onChange={(e) => { setMovementKey(null); setMovementUnit(e.target.value); }}>{unitsFor(selectedIngredient?.dimension).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label></>}<label>Reason<input required minLength={3} maxLength={300} value={movementReason} onChange={(e) => { setMovementKey(null); setMovementReason(e.target.value); }} placeholder="Spoiled, damaged, expired…"/></label><label>Quantity<input type="number" min="0.001" step="0.001" required value={movementQuantity} onChange={(e) => { setMovementKey(null); setMovementQuantity(e.target.value); }}/></label><button disabled={busy || !movementIngredient || !movementReason.trim()}><Trash2 size={14}/> Record wastage</button></form><p className="ss-inventory-hint">Wastage cannot exceed available stock. Select the ingredient and unit above.</p></section>}
            {board.canAdjust && <section className="ss-inventory-panel"><h3>Stock correction</h3><form onSubmit={(e) => e.preventDefault()}><label>Reason<input required minLength={3} maxLength={300} value={movementReason} onChange={(e) => { setMovementKey(null); setMovementReason(e.target.value); }} placeholder="Physical count correction…"/></label><label>Quantity<input type="number" min="0.001" step="0.001" required value={movementQuantity} onChange={(e) => { setMovementKey(null); setMovementQuantity(e.target.value); }}/></label><div className="ss-inventory-actions"><button type="button" disabled={busy || !movementIngredient || !movementReason.trim() || !movementQuantity} onClick={() => void submitAdjustment("add")}><Plus size={14}/> Add stock</button><button type="button" disabled={busy || !movementIngredient || !movementReason.trim() || !movementQuantity} onClick={() => void submitAdjustment("remove")} className="is-secondary">Remove stock</button></div></form></section>}
          </div>
          <section className="ss-inventory-panel"><h3>Stock on hand</h3><div className="ss-inventory-stock-list">{board.ingredients.map((item) => <article key={item.id}><div><b>{item.name}</b><small>{item.sku || "No SKU"} · Low-stock threshold {item.lowStockThreshold} {item.baseUnit}</small></div><div className="ss-inventory-stock-value"><b>{item.onHand.toLocaleString("en-IN", { maximumFractionDigits: 3 })} {item.baseUnit}</b>{item.isLowStock && <span><AlertTriangle size={12}/> Low stock</span>}</div>{board.canManage && <><label>Alert at<input type="number" min="0" step="0.001" value={thresholds[item.id] ?? String(item.lowStockThreshold)} onChange={(e) => setThresholds((current) => ({ ...current, [item.id]: e.target.value }))}/></label><button type="button" disabled={busy} onClick={() => void run(() => setInventoryThreshold({ data: { branchId, ingredientId: item.id, threshold: Number(thresholds[item.id] ?? item.lowStockThreshold) } }), "Low-stock threshold updated.")}><Save size={13}/> Save</button></>}</article>)}{board.ingredients.length === 0 && <p className="ss-inventory-hint">No ingredients yet. Add your first ingredient above.</p>}</div></section>
          <section className="ss-inventory-panel"><h3>Recent stock movement</h3><div className="ss-inventory-movements">{board.movements.slice(0, 20).map((item) => <article key={item.id}><span>{item.movementType.replaceAll("_", " ")}</span><b>{item.quantityDeltaMicros > 0 ? "+" : ""}{(item.quantityDeltaMicros / 1_000_000).toLocaleString("en-IN", { maximumFractionDigits: 3 })} {item.unitCode}</b><small>{item.ingredientName} · {item.note || item.sourceType} · {item.createdAt}</small></article>)}{board.movements.length === 0 && <p className="ss-inventory-hint">Stock movements will appear here after opening stock, purchases or recipe-based orders.</p>}</div></section>
        </>}
        {tab === "purchases" && <>
          {board.canManage && <section className="ss-inventory-panel"><h3>Receive a purchase</h3><form className="ss-inventory-form-grid" onSubmit={addPurchase}><label>Ingredient<select required value={purchaseIngredient} onChange={(e) => { setPurchaseKey(null); setPurchaseIngredient(e.target.value); const item = board.ingredients.find((x) => x.id === e.target.value); if (item) setPurchaseUnit(item.baseUnitId); }}><option value="">Choose ingredient</option>{board.ingredients.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label><label>Supplier<select value={purchaseSupplier} onChange={(e) => { setPurchaseKey(null); setPurchaseSupplier(e.target.value); }}><option value="">No supplier selected</option>{board.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label><label>Purchase unit<select value={purchaseUnit} onChange={(e) => { setPurchaseKey(null); setPurchaseUnit(e.target.value); }}>{unitsFor(board.ingredients.find((x) => x.id === purchaseIngredient)?.dimension).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label><label>Quantity<input type="number" min="0.001" step="0.001" required value={purchaseQuantity} onChange={(e) => { setPurchaseKey(null); setPurchaseQuantity(e.target.value); }}/></label><label>Cost per unit (₹)<input type="number" min="0" step="0.01" required value={purchaseCost} onChange={(e) => { setPurchaseKey(null); setPurchaseCost(e.target.value); }}/></label><label>Invoice number<input maxLength={80} value={purchaseInvoice} onChange={(e) => { setPurchaseKey(null); setPurchaseInvoice(e.target.value); }}/></label><button disabled={busy || !purchaseIngredient}><Truck size={14}/> Receive purchase</button></form></section>}
          <section className="ss-inventory-panel"><h3>Purchase history</h3>{board.purchases.map((p) => <article className="ss-inventory-row" key={p.id}><div><b>{p.supplierName || "Supplier not recorded"}</b><small>{p.invoiceNumber || "No invoice"} · {p.itemCount} line(s) · {p.receivedAt}</small></div><strong>{money(p.totalCostPaise, board.branch.currency)}</strong></article>)}{board.purchases.length === 0 && <p className="ss-inventory-hint">No purchase entries recorded for this branch.</p>}</section>
        </>}
        {tab === "recipes" && <>
          {board.canManage && <section className="ss-inventory-panel"><h3>Map ingredients to a menu item</h3><form className="ss-inventory-form-grid" onSubmit={addRecipe}><label>Menu item<select required value={recipeMenu} onChange={(e) => setRecipeMenu(e.target.value)}><option value="">Choose menu item</option>{board.menuItems.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label><label>Ingredient<select required value={recipeIngredient} onChange={(e) => { setRecipeIngredient(e.target.value); const item = board.ingredients.find((x) => x.id === e.target.value); if (item) setRecipeUnit(item.baseUnitId); }}><option value="">Choose ingredient</option>{board.ingredients.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label><label>Unit<select value={recipeUnit} onChange={(e) => setRecipeUnit(e.target.value)}>{unitsFor(board.ingredients.find((x) => x.id === recipeIngredient)?.dimension).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label><label>Quantity per menu item<input type="number" min="0.001" step="0.001" required value={recipeQuantity} onChange={(e) => setRecipeQuantity(e.target.value)}/></label><button disabled={busy || !recipeMenu || !recipeIngredient}><Plus size={14}/> Save recipe</button></form><p className="ss-inventory-hint">Recipe quantity is converted into the ingredient's base unit. Orders deduct this amount multiplied by ordered quantity.</p></section>}
          <section className="ss-inventory-panel"><h3>Current recipe mappings</h3>{board.recipes.map((recipe) => <article className="ss-inventory-row" key={recipe.id}><div><b>{recipe.menuItemName}</b><small>{recipe.quantity} {recipe.unitCode} · {recipe.ingredientName}</small></div><button type="button" className="is-secondary" disabled={busy} onClick={() => void run(() => deleteInventoryRecipe({ data: { recipeId: recipe.id } }), "Recipe mapping removed.")}><Trash2 size={13}/> Remove</button></article>)}{board.recipes.length === 0 && <p className="ss-inventory-hint">No recipes mapped yet. Orders will not deduct stock until ingredients are mapped.</p>}</section>
          {board.isOwner && <section className="ss-inventory-panel"><h3>Automatic stock deduction</h3><p className="ss-inventory-hint">Choose when a QR order consumes its recipe quantities. This setting applies to all branches.</p><div className="ss-inventory-stage"><select value={stage} onChange={(e) => setStage(e.target.value as typeof stage)}><option value="accepted">When order is accepted</option><option value="prepared">When kitchen marks it ready</option><option value="completed">When order is served</option></select><button type="button" disabled={busy || stage === board.deductionStage} onClick={() => void run(() => setInventoryDeductionStage({ data: { branchId, stage } }), "Stock deduction stage updated.")}><Save size={14}/> Save stage</button></div></section>}
        </>}
        {tab === "suppliers" && <>
          {board.canManage && <section className="ss-inventory-panel"><h3>Add supplier</h3><form className="ss-inventory-form-grid" onSubmit={addSupplier}><label>Supplier name<input required minLength={2} maxLength={120} value={supplierName} onChange={(e) => setSupplierName(e.target.value)}/></label><label>Phone<input maxLength={24} value={supplierPhone} onChange={(e) => setSupplierPhone(e.target.value)}/></label><label>Email<input type="email" maxLength={254} value={supplierEmail} onChange={(e) => setSupplierEmail(e.target.value)}/></label><button disabled={busy || !supplierName.trim()}><Plus size={14}/> Add supplier</button></form></section>}
          <section className="ss-inventory-panel"><h3>Supplier directory</h3>{board.suppliers.map((s) => <article className="ss-inventory-row" key={s.id}><div><b>{s.name}</b><small>{s.phone || "No phone"} · {s.email || "No email"}</small></div><span>{s.gstin || "GSTIN not added"}</span></article>)}{board.suppliers.length === 0 && <p className="ss-inventory-hint">No suppliers added yet.</p>}</section>
          {board.canManage && <section className="ss-inventory-panel"><h3>Custom unit</h3><form className="ss-inventory-form-grid" onSubmit={addUnit}><label>Unit code<input required maxLength={16} value={unitCode} onChange={(e) => setUnitCode(e.target.value.toLowerCase())} placeholder="bottle"/></label><label>Unit name<input required maxLength={60} value={unitName} onChange={(e) => setUnitName(e.target.value)} placeholder="Bottle"/></label><label>Dimension<select value={unitDimension} onChange={(e) => setUnitDimension(e.target.value as typeof unitDimension)}><option value="mass">Mass (g)</option><option value="volume">Volume (ml)</option><option value="count">Count (pieces)</option></select></label><label>One unit equals<input type="number" min="0.001" step="0.001" required value={unitFactor} onChange={(e) => setUnitFactor(e.target.value)}/></label><button disabled={busy || !unitCode.trim() || !unitName.trim()}><Plus size={14}/> Add unit</button></form><p className="ss-inventory-hint">Conversion is expressed in the canonical unit: grams, millilitres or pieces. Example: one bottle = 750 ml.</p></section>}
        </>}
      </>}
    </section>
  </main>;
}
