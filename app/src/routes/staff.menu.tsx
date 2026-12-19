import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check, ChefHat, Edit3, RefreshCw, ShieldCheck, Utensils } from "lucide-react";
import { createMenuItem, getMenuWorkspace, updateMenuItem } from "../lib/api/menu.functions";
import { getOwnerProfile } from "../lib/api/owner-auth.functions";
import { getStaffProfile } from "../lib/api/staff.functions";
import { startVisiblePolling } from "../lib/adaptive-polling";

export const Route = createFileRoute("/staff/menu")({ component: MenuWorkspace });
type Workspace = Awaited<ReturnType<typeof getMenuWorkspace>>;
type Item = Workspace["items"][number];
type ItemForm = {
  name: string;
  description: string;
  priceRupees: string;
  categoryId: string;
  active: boolean;
};

const emptyForm: ItemForm = {
  name: "",
  description: "",
  priceRupees: "",
  categoryId: "",
  active: true,
};

const money = (paise: number, currency: string) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(paise / 100);

function MenuWorkspace() {
  const navigate = useNavigate();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [addForm, setAddForm] = useState<ItemForm>(emptyForm);
  const [editId, setEditId] = useState("");
  const [editForm, setEditForm] = useState<ItemForm>(emptyForm);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const owner = await getOwnerProfile();
      if (owner.authenticated) {
        setIsOwner(true);
      } else {
        const staff = await getStaffProfile();
        if (!staff.authenticated) {
          await navigate({ to: "/staff-login" });
          return;
        }
        if (!staff.permissions.includes("menu.manage")) {
          setError("Your role does not have permission to manage menu items.");
          setWorkspace(null);
          return;
        }
        setIsOwner(false);
      }
      const result = await getMenuWorkspace();
      setWorkspace(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load menu management.");
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    const stopPolling = startVisiblePolling(() => refresh(true), 30000);
    window.setTimeout(() => void refresh(), 0);
    return stopPolling;
  }, [refresh]);

  async function run(action: () => Promise<unknown>, success: string): Promise<boolean> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await refresh(true);
      setNotice(success);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The menu update failed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function itemInput(field: keyof ItemForm, value: string | boolean) {
    const update = (current: ItemForm) => ({ ...current, [field]: value });
    if (editId) setEditForm(update);
    else setAddForm(update);
  }

  async function addItem(event: FormEvent) {
    event.preventDefault();
    const pricePaise = Math.round(Number(addForm.priceRupees) * 100);
    if (!Number.isFinite(pricePaise) || pricePaise < 0) {
      setError("Enter a valid item price.");
      return;
    }
    if (await run(
      () => createMenuItem({
        data: {
          name: addForm.name,
          description: addForm.description,
          pricePaise,
          categoryId: addForm.categoryId || null,
        },
      }),
      "Menu item added.",
    )) {
      setAddForm(emptyForm);
    }
  }

  function beginEdit(item: Item) {
    setEditId(item.id);
    setEditForm({
      name: item.name,
      description: item.description,
      priceRupees: (item.pricePaise / 100).toFixed(2),
      categoryId: item.categoryId ?? "",
      active: item.active === 1,
    });
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editId) return;
    const pricePaise = Math.round(Number(editForm.priceRupees) * 100);
    if (!Number.isFinite(pricePaise) || pricePaise < 0) {
      setError("Enter a valid item price.");
      return;
    }
    const saved = await run(
      () => updateMenuItem({
        data: {
          itemId: editId,
          name: editForm.name,
          description: editForm.description,
          pricePaise,
          categoryId: editForm.categoryId || null,
          active: editForm.active,
        },
      }),
      "Menu item updated.",
    );
    if (saved) {
      setEditId("");
      setEditForm(emptyForm);
    }
  }

  return (
    <main className="ss-owner-page">
      <header className="ss-owner-header">
        <Link to={isOwner ? "/dashboard" : "/staff"} className="ss-auth-brand">
          <span className="ss-brand-mark"><ChefHat size={20}/></span>
          <span>suvidha<span className="ss-brand-light">sathi</span><small>MENU MANAGEMENT</small></span>
        </Link>
        <div>
          <span className="ss-owner-secure"><ShieldCheck size={14}/> menu.manage permission</span>
          <button type="button" disabled={loading} onClick={() => void refresh()}><RefreshCw size={15}/> Refresh</button>
        </div>
      </header>
      <section className="ss-owner-main ss-staff-main">
        <div className="ss-owner-section-head">
          <div>
            <span className="ss-auth-kicker">MENU ITEMS</span>
            <h1>Add and update menu items</h1>
            <p>{workspace?.branchName ? `Assigned branch: ${workspace.branchName}` : "Manage the items shown to guests for this business."}</p>
          </div>
          <Link to={isOwner ? "/dashboard" : "/staff"} className="ss-staff-back"><ArrowLeft size={14}/> Workspace</Link>
        </div>
        {error && <div className="ss-auth-alert" role="alert">{error}</div>}
        {notice && <div className="ss-auth-notice" role="status">{notice}</div>}
        {loading && !workspace && <div className="ss-owner-loading"><RefreshCw size={18}/> Loading menu…</div>}
        {workspace && (
          <div className="ss-menu-layout">
            <section className="ss-inventory-panel">
              <h3><Utensils size={16}/> Add menu item</h3>
              <form onSubmit={addItem}>
                <label>Item name<input required minLength={2} maxLength={120} value={addForm.name} onChange={(event) => setAddForm({ ...addForm, name: event.target.value })} placeholder="e.g. Paneer tikka"/></label>
                <label>Category<select value={addForm.categoryId} onChange={(event) => setAddForm({ ...addForm, categoryId: event.target.value })}><option value="">No category</option>{workspace.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
                <label>Description<textarea maxLength={500} value={addForm.description} onChange={(event) => setAddForm({ ...addForm, description: event.target.value })} placeholder="Short guest-facing description"/></label>
                <label>Price ({workspace.business.currency})<input type="number" min="0" step="0.01" required value={addForm.priceRupees} onChange={(event) => setAddForm({ ...addForm, priceRupees: event.target.value })} placeholder="0.00"/></label>
                <button disabled={busy || !addForm.name.trim() || addForm.priceRupees === ""}><Check size={14}/> Add item</button>
              </form>
            </section>
            <section className="ss-inventory-panel">
              <h3>Current menu items</h3>
              {editId && (
                <form className="ss-menu-edit-form" onSubmit={saveEdit}>
                  <div><b>Edit menu item</b><small>Changes appear in the guest menu after saving.</small></div>
                  <label>Item name<input required minLength={2} maxLength={120} value={editForm.name} onChange={(event) => itemInput("name", event.target.value)}/></label>
                  <label>Category<select value={editForm.categoryId} onChange={(event) => itemInput("categoryId", event.target.value)}><option value="">No category</option>{workspace.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
                  <label>Description<textarea maxLength={500} value={editForm.description} onChange={(event) => itemInput("description", event.target.value)}/></label>
                  <label>Price ({workspace.business.currency})<input type="number" min="0" step="0.01" required value={editForm.priceRupees} onChange={(event) => itemInput("priceRupees", event.target.value)}/></label>
                  <label className="ss-menu-active"><input type="checkbox" checked={editForm.active} onChange={(event) => itemInput("active", event.target.checked)}/> Item is active and visible to guests</label>
                  <div className="ss-menu-edit-actions"><button disabled={busy}><Check size={14}/> Save changes</button><button type="button" className="is-secondary" disabled={busy} onClick={() => { setEditId(""); setEditForm(emptyForm); }}>Cancel</button></div>
                </form>
              )}
              <div className="ss-menu-item-list">
                {workspace.items.map((item) => (
                  <article className="ss-menu-item-row" key={item.id}>
                    <div className="ss-menu-item-main"><b>{item.name}</b><small>{item.categoryName ?? "No category"} · {item.description || "No description"}</small></div>
                    <div className="ss-menu-item-price"><b>{money(item.pricePaise, workspace.business.currency)}</b><small className={item.active === 1 ? "is-active" : "is-inactive"}>{item.active === 1 ? "ACTIVE" : "INACTIVE"}</small></div>
                    <button type="button" disabled={busy} onClick={() => beginEdit(item)}><Edit3 size={13}/> Edit</button>
                  </article>
                ))}
                {workspace.items.length === 0 && <p className="ss-inventory-hint">No menu items yet. Add your first item using the form.</p>}
              </div>
            </section>
          </div>
        )}
      </section>
    </main>
  );
}
