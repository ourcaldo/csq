// Right pane of the CRM inbox: contact card, journey, tickets, orders,
// assignment, status, labels, notes and conversation metadata.
// Wired to the real conversation/contact/ticket/order APIs; no invented
// fields from the reference layout.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import {
  Tag as TagIcon,
  Plus,
  X,
  Hand,
  ArrowUp,
  WhatsappLogo,
  PencilSimple,
  FloppyDisk,
  CaretLeft,
  CaretRight,
  CaretDown,
  CaretUp,
  ChatCircle,
  ShoppingCart,
  ArrowsLeftRight,
  Copy,
  Check,
  Robot,
  Lifebuoy,
  Trash,
} from "@phosphor-icons/react";
import { cn } from "@attcos/ui/lib/utils";
import { apiFetch, apiSend } from "@/lib/api-client";
import { readableTextColor } from "@/lib/tag-color";
import { Select } from "@attcos/ui/components/ui/select";
import type {
  ConversationListItem,
  Message,
  Stage,
  Tag,
  User,
} from "@attcos/core/types/inbox";
import type {
  ListResult,
  Order,
  Product,
  SupportTicket,
} from "@attcos/core/types/dashboard";
import { useSession } from "next-auth/react";
import { usePolledApi } from "@/hooks/use-polled-api";
import {
  hasFeature,
  useEntitlements,
} from "@/components/dashboard/entitlements-context";

type ContactDetailsProps = {
  conversation: ConversationListItem;
  onChanged: () => void;
  /** Mobile slide-over drawer open state (desktop pane is always lg:block). */
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  /** Desktop collapsible state - true hides the right panel to give chat room. */
  hidden?: boolean;
  onToggleHide?: () => void;
};

type MainTab = "info" | "tickets" | "orders";
type InfoSubTab = "general" | "extra" | "logs";

// Contact category taxonomy row, as returned by /api/dashboard/contact-categories.
type CategoryOption = {
  id: string;
  name: string;
  color: string | null;
};

// Customer lifecycle timeline entry - matches the shape returned by
// GET /api/dashboard/inbox/conversations/[id]/history.
type HistoryEvent = {
  kind: "FIRST_CHAT" | "ORDER" | "STAGE_MOVE";
  at: string;
  orderNumber?: string;
  amount?: string;
  status?: string;
  fromStage?: string;
  toStage?: string;
  actor?: string | null;
  reason?: string | null;
};

type TicketRow = SupportTicket & {
  createdByAgentName: string | null;
  resolvedByName: string | null;
};

type OrderDraftLine = { productId: string; qty: number };

const CONVERSATION_STATUS_LABEL: Record<ConversationListItem["status"], string> = {
  OPEN: "Aktif",
  PENDING: "Menunggu",
  RESOLVED: "Selesai",
};

const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING: "Menunggu",
  CONFIRMED: "Dikonfirmasi",
  CANCELLED: "Dibatalkan",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatIDR(value: string | number): string {
  const n = typeof value === "string" ? Number(value) : value;
  if (Number.isNaN(n)) return String(value);
  return "Rp " + n.toLocaleString("id-ID");
}

function ChipPill({ name, color }: { name: string; color: string | null }) {
  return (
    <span
      className="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium"
      style={
        color
          ? { backgroundColor: color, color: readableTextColor(color) ?? undefined }
          : undefined
      }
    >
      {name}
    </span>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_1fr] gap-2 text-xs">
      <span className="text-slate-500">{label}</span>
      <span className="min-w-0 break-words font-medium text-slate-700">{children}</span>
    </div>
  );
}

function TicketStatusBadge({ status }: { status: SupportTicket["status"] }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold",
        status === "OPEN"
          ? "bg-amber-50 text-amber-700"
          : "bg-green-50 text-green-700"
      )}
    >
      {status === "OPEN" ? "Terbuka" : "Selesai"}
    </span>
  );
}

function OrderStatusBadge({ status }: { status: Order["status"] }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold",
        status === "CONFIRMED"
          ? "bg-green-50 text-green-700"
          : status === "CANCELLED"
            ? "bg-slate-100 text-slate-500"
            : "bg-amber-50 text-amber-700"
      )}
    >
      {ORDER_STATUS_LABEL[status]}
    </span>
  );
}

// Checkbox list for one contact taxonomy inside the edit form.
function ContactTaxonomyEditor({
  label,
  rows,
  selectedIds,
  onToggle,
}: {
  label: string;
  rows: CategoryOption[];
  selectedIds: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </p>
      <div className="max-h-24 overflow-y-auto rounded-lg border border-slate-200 p-2">
        {rows.length === 0 && (
          <p className="px-1 py-0.5 text-xs text-slate-400">
            Belum ada - buat dulu di halaman Tag.
          </p>
        )}
        {rows.map((r) => (
          <label
            key={r.id}
            className="flex cursor-pointer items-center gap-2 px-1 py-0.5 text-xs text-slate-600"
          >
            <input
              type="checkbox"
              checked={selectedIds.includes(r.id)}
              onChange={() => onToggle(r.id)}
              className="h-3.5 w-3.5"
            />
            <ChipPill name={r.name} color={r.color} />
          </label>
        ))}
      </div>
    </div>
  );
}

function historyEventText(e: HistoryEvent): string {
  switch (e.kind) {
    case "FIRST_CHAT":
      return "Percakapan pertama";
    case "ORDER":
      return `Pesanan ${e.orderNumber} - Rp ${Number(
        e.amount ?? 0
      ).toLocaleString("id-ID")}, ${
        ORDER_STATUS_LABEL[e.status ?? ""] ?? e.status ?? ""
      }`;
    case "STAGE_MOVE": {
      const by = e.actor ? ` (oleh ${e.actor})` : "";
      return `Pindah tahap: ${e.fromStage} → ${e.toStage}${by}`;
    }
  }
}

function historyEventIcon(e: HistoryEvent) {
  switch (e.kind) {
    case "FIRST_CHAT":
      return <ChatCircle size={12} className="text-blue-500" />;
    case "ORDER":
      return <ShoppingCart size={12} className="text-green-600" />;
    case "STAGE_MOVE":
      return <ArrowsLeftRight size={12} className="text-blue-600" />;
  }
}

export function ContactDetails({
  conversation,
  onChanged,
  mobileOpen,
  onCloseMobile,
  hidden,
  onToggleHide,
}: ContactDetailsProps) {
  const { data: session } = useSession();
  const entitlements = useEntitlements();
  const me = session?.user?.id;
  const can = (permission: string) =>
    !!session?.user?.isOwner || !!session?.user?.permissions?.includes(permission);
  const canEditContact = can("kontak.kelola");
  const canViewTickets = can("tiket.lihat");
  const canManageTickets = can("tiket.kelola");
  const canViewOrders = can("pesanan.lihat");
  const canManageOrders = can("pesanan.kelola");
  const canViewProducts = can("produk.lihat");

  const [mainTab, setMainTab] = useState<MainTab>("info");
  const [infoSubTab, setInfoSubTab] = useState<InfoSubTab>("general");
  const [tags, setTags] = useState<Tag[] | null>(null);
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [savingContact, setSavingContact] = useState(false);
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [users, setUsers] = useState<User[] | null>(null);
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [categories, setCategories] = useState<CategoryOption[] | null>(null);
  const [editCategoryIds, setEditCategoryIds] = useState<string[]>([]);
  const [editTagIds, setEditTagIds] = useState<string[]>([]);
  const [showProperties, setShowProperties] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [tickets, setTickets] = useState<TicketRow[] | null>(null);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [closingTicketId, setClosingTicketId] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [productSearch, setProductSearch] = useState("");
  const [orderLines, setOrderLines] = useState<OrderDraftLine[]>([]);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [orderSuccess, setOrderSuccess] = useState<string | null>(null);

  const contact = conversation.contact;
  const orderPhone = contact?.phone ?? conversation.customerPhoneDisplay;

  async function loadHistory(conversationId: string) {
    try {
      const data = await apiFetch<{ events: HistoryEvent[] }>(
        `/api/dashboard/inbox/conversations/${conversationId}/history`
      );
      setHistory(data.events);
    } catch {
      setHistory([]);
    }
  }

  async function loadTickets() {
    if (!canViewTickets) {
      setTickets([]);
      return;
    }
    setTicketsError(null);
    try {
      const qs = new URLSearchParams({ pageSize: "50", conversationId: conversation.id });
      if (orderPhone) qs.set("contactPhone", orderPhone);
      const data = await apiFetch<{ items: TicketRow[] }>(
        `/api/dashboard/tickets?${qs.toString()}`
      );
      setTickets(data.items);
    } catch (err) {
      setTickets([]);
      setTicketsError(err instanceof Error ? err.message : "Gagal memuat tiket.");
    }
  }

  async function loadOrders() {
    if (!canViewOrders) {
      setOrders([]);
      return;
    }
    setOrdersError(null);
    try {
      const qs = new URLSearchParams({ pageSize: "50" });
      if (orderPhone) qs.set("customerPhone", orderPhone);
      const data = await apiFetch<ListResult<Order>>(
        `/api/dashboard/orders?${qs.toString()}`
      );
      setOrders(data.items);
    } catch (err) {
      setOrders([]);
      setOrdersError(err instanceof Error ? err.message : "Gagal memuat pesanan.");
    }
  }

  async function loadTags() {
    try {
      const data = await apiFetch<{ items: Tag[] }>("/api/dashboard/tags?pageSize=200");
      setTags(data.items);
    } catch {
      setTags([]);
    }
  }

  async function loadStages() {
    try {
      const data = await apiFetch<{ stages: Stage[] }>("/api/dashboard/pipeline");
      setStages(data.stages);
    } catch {
      setStages([]);
    }
  }

  async function loadCategories() {
    try {
      const data = await apiFetch<CategoryOption[]>("/api/dashboard/contact-categories");
      setCategories(data);
    } catch {
      setCategories([]);
    }
  }

  async function loadUsers() {
    try {
      const data = await apiFetch<{ items: User[] }>("/api/dashboard/team?pageSize=100");
      setUsers(data.items);
    } catch {
      setUsers([]);
    }
  }

  useEffect(() => {
    setMainTab("info");
    setInfoSubTab("general");
    setError(null);
    setNoteDraft("");
    setOrderLines([]);
    setOrderError(null);
    setOrderSuccess(null);
    setShowProperties(false);
    setShowTagPicker(false);
    setEditing(false);
    setHistory(null);
    void loadHistory(conversation.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id]);

  useEffect(() => {
    void loadTickets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, orderPhone, canViewTickets]);

  useEffect(() => {
    void loadOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, orderPhone, canViewOrders]);

  useEffect(() => {
    if (!canViewProducts || !canManageOrders) return;
    void apiFetch<ListResult<Product>>("/api/dashboard/products?page=1&pageSize=100")
      .then((data) => setProducts(data.items))
      .catch(() => setProducts([]));
  }, [canViewProducts, canManageOrders]);

  useEffect(() => {
    void loadTags();
    void loadCategories();
    void loadUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (entitlements === null) return;
    if (hasFeature(entitlements, "pipeline")) {
      void loadStages();
    } else {
      setStages([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entitlements]);

  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/dashboard/inbox/conversations/${conversation.id}`, "PATCH", body);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memperbarui.");
    } finally {
      setBusy(false);
    }
  }

  async function setStage(stageName: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/dashboard/pipeline/deals/${conversation.id}`, "PATCH", {
        stage: stageName,
      });
      onChanged();
      void loadHistory(conversation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal mengubah tahap.");
    } finally {
      setBusy(false);
    }
  }

  async function saveContact() {
    if (!contact) return;
    setSavingContact(true);
    setError(null);
    try {
      await apiSend(`/api/dashboard/contacts/${contact.id}`, "PUT", {
        name: editName.trim() || null,
        email: editEmail.trim() || null,
        notes: editNotes.trim() || null,
        categoryIds: editCategoryIds,
        tagIds: editTagIds,
      });
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan kontak.");
    } finally {
      setSavingContact(false);
    }
  }

  function startEdit() {
    setEditName(contact?.name ?? "");
    setEditEmail(contact?.email ?? "");
    setEditNotes(contact?.notes ?? "");
    setEditCategoryIds((contact?.categories ?? []).map((c) => c.categoryId));
    setEditTagIds((contact?.tags ?? []).map((t) => t.tagId));
    setEditing(true);
  }

  async function addTag(tagId: string) {
    setBusy(true);
    try {
      await apiSend(`/api/dashboard/inbox/conversations/${conversation.id}/tags`, "POST", {
        tagId,
      });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menambah label.");
    } finally {
      setBusy(false);
    }
  }

  async function removeTag(tagId: string) {
    setBusy(true);
    try {
      await apiSend(
        `/api/dashboard/inbox/conversations/${conversation.id}/tags?tagId=${encodeURIComponent(tagId)}`,
        "DELETE"
      );
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menghapus label.");
    } finally {
      setBusy(false);
    }
  }

  async function saveNote() {
    const body = noteDraft.trim();
    if (!body || savingNote) return;
    setSavingNote(true);
    setError(null);
    try {
      await apiSend<Message>(
        `/api/dashboard/inbox/conversations/${conversation.id}/notes`,
        "POST",
        { body }
      );
      setNoteDraft("");
      refreshNotes();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan catatan.");
    } finally {
      setSavingNote(false);
    }
  }

  async function closeTicket(ticketId: string) {
    if (closingTicketId) return;
    setClosingTicketId(ticketId);
    setTicketsError(null);
    try {
      await apiSend<SupportTicket>(`/api/dashboard/tickets/${ticketId}`, "POST");
      await loadTickets();
    } catch (err) {
      setTicketsError(err instanceof Error ? err.message : "Gagal menutup tiket.");
    } finally {
      setClosingTicketId(null);
    }
  }

  function addProduct(productId: string) {
    setOrderSuccess(null);
    setOrderLines((prev) => {
      const existing = prev.find((l) => l.productId === productId);
      if (existing) {
        return prev.map((l) =>
          l.productId === productId ? { ...l, qty: l.qty + 1 } : l
        );
      }
      return [...prev, { productId, qty: 1 }];
    });
  }

  function updateQty(productId: string, delta: number) {
    setOrderLines((prev) =>
      prev.map((l) =>
        l.productId === productId ? { ...l, qty: Math.max(1, l.qty + delta) } : l
      )
    );
  }

  function removeLine(productId: string) {
    setOrderLines((prev) => prev.filter((l) => l.productId !== productId));
  }

  async function submitOrder() {
    if (orderLines.length === 0 || creatingOrder) return;
    setCreatingOrder(true);
    setOrderError(null);
    setOrderSuccess(null);
    try {
      await apiSend<Order>("/api/dashboard/orders/create", "POST", {
        ...(contact?.name ? { customerName: contact.name } : {}),
        ...(orderPhone ? { customerPhone: orderPhone } : {}),
        items: orderLines.map((l) => ({ productId: l.productId, quantity: l.qty })),
      });
      setOrderLines([]);
      setOrderSuccess("Pesanan berhasil dibuat.");
      await loadOrders();
      await loadHistory(conversation.id);
      onChanged();
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : "Gagal membuat pesanan.");
    } finally {
      setCreatingOrder(false);
    }
  }

  async function setAiAccess(active: boolean) {
    if (busy) return;
    if (active) {
      await patch({ assigneeUserId: null });
      return;
    }
    if (!me) {
      setError("Masuk diperlukan.");
      return;
    }
    await patch({ assigneeUserId: me });
  }

  function copyPhone() {
    if (!orderPhone) return;
    void navigator.clipboard.writeText(orderPhone).then(() => {
      setCopiedPhone(true);
      window.setTimeout(() => setCopiedPhone(false), 1500);
    });
  }

  const notesUrl = `/api/dashboard/inbox/conversations/${conversation.id}/notes`;
  const { data: notesData, refresh: refreshNotes } = usePolledApi<{ items: Message[] }>(
    notesUrl,
    8000
  );
  const notes = notesData?.items ?? [];
  const NOTES_PREVIEW_COUNT = 3;
  const visibleNotes = notesExpanded ? notes : notes.slice(0, NOTES_PREVIEW_COUNT);
  const hiddenNoteCount = notes.length - NOTES_PREVIEW_COUNT;
  useEffect(() => {
    setNotesExpanded(false);
  }, [conversation.id]);

  const assignedToMe = !!conversation.assignee && conversation.assignee.id === me;
  const usedTagIds = new Set(conversation.tags.map((t) => t.tag.id));
  const availableTags = (tags ?? []).filter((t) => !usedTagIds.has(t.id));

  const contactInitial =
    (contact?.name ?? "Pelanggan").trim().charAt(0).toUpperCase() || "?";
  const handlerName = conversation.assignee
    ? conversation.assignee.name ?? conversation.assignee.email
    : conversation.assignedAgent
      ? conversation.assignedAgent.name
      : "Belum ditangani";
  const handlerRole = conversation.assignee
    ? "Anggota tim"
    : conversation.assignedAgent
      ? "Agent AI"
      : "Belum ada penanggung jawab";
  const handlerInitial = handlerName.trim().charAt(0).toUpperCase() || "?";

  const aiActive = !conversation.assignee;
  const channelLabel =
    conversation.channel.label ||
    (conversation.channel.provider === "CLOUD_API" ? "WhatsApp Resmi" : "WhatsApp Pribadi");
  const channelProviderLabel =
    conversation.channel.provider === "CLOUD_API" ? "WhatsApp Resmi" : "WhatsApp Pribadi";

  const visibleHistory = historyExpanded ? history ?? [] : (history ?? []).slice(0, 3);

  const productMap = new Map((products ?? []).map((p) => [p.id, p]));
  const filteredProducts = (products ?? []).filter(
    (p) =>
      !productSearch.trim() ||
      p.name.toLowerCase().includes(productSearch.trim().toLowerCase())
  );
  const totalItems = orderLines.reduce((sum, l) => sum + l.qty, 0);
  const subtotal = orderLines.reduce((sum, l) => {
    const p = productMap.get(l.productId);
    return sum + (p ? Number(p.price) * l.qty : 0);
  }, 0);

  const mainTabs: { key: MainTab; label: string }[] = [
    { key: "info", label: "Info" },
    { key: "tickets", label: "Tiket" },
    { key: "orders", label: "Pesanan" },
  ];
  const infoTabs: { key: InfoSubTab; label: string }[] = [
    { key: "general", label: "Umum" },
    { key: "extra", label: "Data Tambahan" },
    { key: "logs", label: "Log" },
  ];

  const detailsContent = (
    <div className="bg-white">
      <div className="space-y-3 p-4 pb-0">
        {/* Profile banner */}
        <div className="relative overflow-hidden rounded-xl bg-gradient-to-br from-blue-600 via-blue-500 to-green-500 px-4 py-3.5 text-white shadow-sm">
          <div className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-white/10" />
          <div className="relative flex items-center gap-3">
            {conversation.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={conversation.avatarUrl}
                alt=""
                className="h-11 w-11 shrink-0 rounded-full border-2 border-white/70 object-cover"
              />
            ) : (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-sm font-bold text-blue-600">
                {contactInitial}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">
                {contact?.name ?? "Pelanggan"}
              </p>
              <p className="truncate text-[11px] text-white/80">
                {conversation.customerPhoneDisplay}
              </p>
            </div>
            {canEditContact && !editing && (
              <button
                type="button"
                onClick={startEdit}
                className="rounded-lg bg-white/15 p-1.5 text-white transition hover:bg-white/25"
                aria-label="Edit kontak"
                title="Edit kontak"
              >
                <PencilSimple size={14} />
              </button>
            )}
          </div>
        </div>

        {error && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        )}

        {editing ? (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-left">
            <input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Nama kontak"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500/20"
            />
            <input
              value={editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
              placeholder="Email (opsional)"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500/20"
            />
            <textarea
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              placeholder="Catatan kontak (opsional)"
              rows={2}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500/20"
            />
            <ContactTaxonomyEditor
              label="Kategori"
              rows={categories ?? []}
              selectedIds={editCategoryIds}
              onToggle={(id) =>
                setEditCategoryIds((l) =>
                  l.includes(id) ? l.filter((x) => x !== id) : [...l, id]
                )
              }
            />
            <ContactTaxonomyEditor
              label="Tag Kontak"
              rows={(tags ?? []).map((t) => ({ id: t.id, name: t.name, color: t.color }))}
              selectedIds={editTagIds}
              onToggle={(id) =>
                setEditTagIds((l) =>
                  l.includes(id) ? l.filter((x) => x !== id) : [...l, id]
                )
              }
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                disabled={savingContact}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => void saveContact()}
                disabled={savingContact}
                className="flex items-center gap-1 rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                <FloppyDisk size={14} /> Simpan
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="space-y-2.5">
              <DetailRow label="Nama">{contact?.name ?? "-"}</DetailRow>
              <DetailRow label="Telepon">
                <span className="inline-flex items-center gap-1.5">
                  <span className="font-mono text-[11px]">{orderPhone}</span>
                  {orderPhone && (
                    <button
                      type="button"
                      onClick={copyPhone}
                      className="text-slate-400 transition hover:text-slate-700"
                      aria-label="Salin nomor telepon"
                      title="Salin nomor telepon"
                    >
                      {copiedPhone ? (
                        <Check size={13} className="text-green-600" />
                      ) : (
                        <Copy size={13} />
                      )}
                    </button>
                  )}
                </span>
              </DetailRow>
              <DetailRow label="Email">{contact?.email ?? "-"}</DetailRow>
              {hasFeature(entitlements, "pipeline") && (
                <div className="grid grid-cols-[96px_1fr] items-center gap-2 text-xs">
                  <span className="text-slate-500">Pipeline</span>
                  <span>
                    {stages === null ? (
                      <span className="text-slate-400">Memuat...</span>
                    ) : stages.length === 0 ? (
                      <span className="text-slate-400">-</span>
                    ) : (
                      <Select
                        className="h-8 px-2 py-1 text-[11px]"
                        value={conversation.stage?.name ?? ""}
                        onChange={(e) => void setStage(e.target.value)}
                        disabled={busy}
                        aria-label="Tahap pipeline"
                      >
                        <option value="">Pilih tahap</option>
                        {stages.map((s) => (
                          <option key={s.id} value={s.name}>
                            {s.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </span>
                </div>
              )}
            </div>

            <div className="mt-3 border-t border-slate-100 pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {conversation.tags.map(({ tag }) => (
                  <span
                    key={tag.id}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium",
                      !tag.color && "bg-blue-50 text-blue-700"
                    )}
                    style={
                      tag.color
                        ? {
                            backgroundColor: tag.color,
                            color: readableTextColor(tag.color) ?? undefined,
                          }
                        : undefined
                    }
                  >
                    <TagIcon size={10} /> {tag.name}
                    <button
                      type="button"
                      onClick={() => void removeTag(tag.id)}
                      className="hover:opacity-70"
                      aria-label="Hapus label"
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {availableTags.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowTagPicker((v) => !v)}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-md border border-dashed border-slate-300 px-2 py-0.5 text-[11px] text-slate-500 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <Plus size={11} /> Tambah label
                  </button>
                )}
                {conversation.tags.length === 0 && availableTags.length === 0 && (
                  <span className="text-[11px] text-slate-400">Belum ada label</span>
                )}
              </div>
              {showTagPicker && availableTags.length > 0 && (
                <div className="mt-2 w-full rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
                  {availableTags.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void addTag(t.id)}
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <span
                        className="h-3 w-3 shrink-0 rounded-full border border-black/5"
                        style={{ backgroundColor: t.color ?? "#cbd5e1" }}
                        aria-hidden
                      />
                      {t.name}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setShowTagPicker(false)}
                    className="mt-1 w-full rounded-md border-t border-slate-100 px-2 py-1 text-xs text-slate-400 hover:bg-slate-50"
                  >
                    Selesai
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Customer journey */}
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Perjalanan Pelanggan
            </p>
            {history && history.length > 3 && (
              <button
                type="button"
                onClick={() => setHistoryExpanded((v) => !v)}
                className="text-[11px] font-medium text-blue-600 hover:text-blue-700"
              >
                {historyExpanded ? "Ringkas" : `Semua (${history.length})`}
              </button>
            )}
          </div>
          {history === null ? (
            <p className="mt-2 text-xs text-slate-400">Memuat perjalanan...</p>
          ) : history.length === 0 ? (
            <p className="mt-2 text-xs text-slate-400">Belum ada aktivitas.</p>
          ) : (
            <ol className="mt-3 space-y-3">
              {visibleHistory.map((e, i) => (
                <li key={`${e.kind}-${e.at}-${i}`} className="relative flex gap-2.5 pl-5 text-xs">
                  <span className="absolute left-0 top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-blue-200 bg-blue-50">
                    {historyEventIcon(e)}
                  </span>
                  {i < visibleHistory.length - 1 && (
                    <span className="absolute left-[6px] top-4 h-[calc(100%-0.5rem)] w-px bg-slate-200" />
                  )}
                  <div className="min-w-0">
                    <p className="text-slate-700">{historyEventText(e)}</p>
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      {formatDateTime(e.at)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>

      {/* Main tabs */}
      <div className="mt-4 grid grid-cols-3 border-b border-slate-200 px-4">
        {mainTabs.map((item) => {
          const active = mainTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setMainTab(item.key)}
              className={cn(
                "-mb-px rounded-t-lg border border-b-0 px-2 py-2.5 text-xs transition-colors",
                active
                  ? "border-slate-200 bg-white font-semibold text-slate-900"
                  : "border-transparent font-medium text-slate-500 hover:text-slate-800"
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="space-y-4 p-4">
        {mainTab === "info" && (
          <>
            {/* Handled by */}
            <div className="rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Ditangani oleh
              </p>
              <div className="mt-2.5 flex items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">
                  {handlerInitial}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {handlerName}
                  </p>
                  <p className="text-[11px] text-slate-500">{handlerRole}</p>
                </div>
                {conversation.assignee ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void patch({ assigneeUserId: null })}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <ArrowUp size={12} /> Lepas
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || !me}
                    onClick={() => void patch({ assigneeUserId: me })}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-green-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-green-700 disabled:opacity-50"
                  >
                    <Hand size={12} /> Ambil alih
                  </button>
                )}
              </div>
              <Select
                className="mt-3 h-8 px-2 py-1 text-[11px]"
                value={conversation.assignee?.id ?? ""}
                disabled={busy || users === null}
                onChange={(e) => void patch({ assigneeUserId: e.target.value || null })}
                aria-label="Alihkan percakapan"
              >
                <option value="">Agent AI</option>
                {(users ?? []).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name ?? u.email}
                  </option>
                ))}
              </Select>
              {assignedToMe && (
                <p className="mt-1.5 text-[10px] text-slate-400">
                  Anda menangani percakapan ini.
                </p>
              )}
            </div>

            {/* Contact properties */}
            <div className="rounded-xl border border-slate-200 bg-white">
              <button
                type="button"
                onClick={() => setShowProperties((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left"
              >
                <span className="text-xs font-semibold text-slate-700">
                  Properti Kontak
                </span>
                {showProperties ? (
                  <CaretUp size={14} className="text-slate-400" />
                ) : (
                  <CaretDown size={14} className="text-slate-400" />
                )}
              </button>
              {showProperties && (
                <div className="space-y-2.5 border-t border-slate-100 px-4 py-3">
                  <DetailRow label="Email">{contact?.email ?? "-"}</DetailRow>
                  <DetailRow label="Sumber">{contact?.source ?? "-"}</DetailRow>
                  <DetailRow label="Kategori">
                    {(contact?.categories ?? []).length === 0 ? (
                      "-"
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {(contact?.categories ?? []).map((c) => (
                          <ChipPill
                            key={c.categoryId}
                            name={c.category.name}
                            color={c.category.color}
                          />
                        ))}
                      </span>
                    )}
                  </DetailRow>
                  <DetailRow label="Tag Kontak">
                    {(contact?.tags ?? []).length === 0 ? (
                      "-"
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {(contact?.tags ?? []).map((t) => (
                          <ChipPill
                            key={t.tagId}
                            name={t.tag.name}
                            color={t.tag.color}
                          />
                        ))}
                      </span>
                    )}
                  </DetailRow>
                  <DetailRow label="Catatan">{contact?.notes ?? "-"}</DetailRow>
                  {canEditContact && (
                    <button
                      type="button"
                      onClick={startEdit}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                    >
                      <PencilSimple size={12} /> Edit Kontak
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Sessions / status */}
            <div className="rounded-xl border border-slate-200 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Sesi
              </p>
              <div className="mt-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900">Sesi 1</span>
                  <span className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                    {CONVERSATION_STATUS_LABEL[conversation.status]}
                  </span>
                </div>
                <span className="text-[10px] text-slate-400">
                  {formatDateTime(conversation.createdAt)}
                </span>
              </div>
              <div className="mt-3 flex gap-1.5">
                {(["OPEN", "PENDING", "RESOLVED"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={busy}
                    onClick={() => void patch({ status: s })}
                    className={cn(
                      "flex-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-50",
                      conversation.status === s
                        ? "bg-slate-900 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    )}
                  >
                    {CONVERSATION_STATUS_LABEL[s]}
                  </button>
                ))}
              </div>
            </div>

            {/* Linked ticket summary */}
            <div className="rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-700">Tiket Terkait</p>
                <button
                  type="button"
                  onClick={() => setMainTab("tickets")}
                  className="text-[11px] font-medium text-blue-600 hover:text-blue-700"
                >
                  Lihat semua
                </button>
              </div>
              {!canViewTickets ? (
                <p className="mt-2 text-[11px] text-slate-400">
                  Tidak punya akses tiket.
                </p>
              ) : tickets === null ? (
                <p className="mt-2 text-[11px] text-slate-400">Memuat tiket...</p>
              ) : tickets.length === 0 ? (
                <p className="mt-2 text-[11px] text-slate-400">
                  Belum ada tiket untuk percakapan ini.
                </p>
              ) : (
                <div className="mt-2 space-y-2">
                  {tickets.slice(0, 2).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setMainTab("tickets")}
                      className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2 text-left hover:bg-slate-100"
                    >
                      <span className="min-w-0 truncate text-xs font-medium text-slate-700">
                        {t.subject}
                      </span>
                      <TicketStatusBadge status={t.status} />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Conversation information */}
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between px-4 pt-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Informasi Percakapan
                </p>
                <CaretUp size={14} className="text-slate-400" />
              </div>
              <div className="mt-3 grid grid-cols-3 border-b border-slate-200">
                {infoTabs.map((item) => {
                  const active = infoSubTab === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setInfoSubTab(item.key)}
                      className={cn(
                        "-mb-px rounded-t-lg border border-b-0 px-1.5 py-2 text-[11px] transition-colors",
                        active
                          ? "border-slate-200 bg-white font-semibold text-slate-900"
                          : "border-transparent font-medium text-slate-500 hover:text-slate-800"
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div className="p-4">
                {infoSubTab === "general" && (
                  <div className="space-y-4">
                    <div>
                      <p className="text-xs font-semibold text-slate-700">
                        Catatan Tambahan
                      </p>
                      <textarea
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        rows={3}
                        placeholder="Tambahkan konteks, instruksi, atau detail..."
                        className="mt-2 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 placeholder-slate-400 focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-200"
                      />
                      <div className="mt-1.5 flex justify-end">
                        <button
                          type="button"
                          disabled={savingNote || !noteDraft.trim()}
                          onClick={() => void saveNote()}
                          className="rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {savingNote ? "Menyimpan..." : "Simpan Catatan"}
                        </button>
                      </div>
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-slate-700">
                        Catatan Tim
                      </p>
                      {notesData === null ? (
                        <p className="mt-1.5 text-[11px] text-slate-400">
                          Memuat catatan...
                        </p>
                      ) : notes.length === 0 ? (
                        <p className="mt-1.5 text-[11px] text-slate-400">
                          Belum ada catatan. Tambahkan lewat kolom di atas atau mode
                          Catatan Tim di panel chat.
                        </p>
                      ) : (
                        <ol className="mt-2 space-y-2">
                          {visibleNotes.map((n) => (
                            <li
                              key={n.id}
                              className="rounded-lg border border-amber-100 bg-amber-50/60 p-2.5 text-xs"
                            >
                              <p className="flex items-baseline justify-between gap-2 font-medium text-amber-800">
                                <span className="truncate">
                                  {n.senderUserName ?? "Tim"}
                                </span>
                                <span className="shrink-0 font-normal text-slate-400">
                                  {formatShortDate(n.createdAt)}
                                </span>
                              </p>
                              <p className="mt-1 whitespace-pre-line text-slate-600">
                                {n.body}
                              </p>
                            </li>
                          ))}
                        </ol>
                      )}
                      {hiddenNoteCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setNotesExpanded((v) => !v)}
                          className="mt-2 flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-slate-300 px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-50"
                        >
                          {notesExpanded
                            ? "Sembunyikan catatan lama"
                            : `Tampilkan semua catatan (+${hiddenNoteCount})`}
                        </button>
                      )}
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-slate-700">Inbox</p>
                      <div className="mt-2 flex items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-green-500 text-white">
                          <WhatsappLogo size={18} weight="fill" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-slate-800">
                            {channelLabel}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {channelProviderLabel}
                            {conversation.channel.phoneNumber
                              ? ` - ${conversation.channel.phoneNumber}`
                              : ""}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                          <Robot size={13} /> Akses AI
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                          Izinkan agent AI membalas otomatis di percakapan ini.
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1 rounded-lg bg-slate-100 p-1">
                        <button
                          type="button"
                          disabled={busy || aiActive}
                          onClick={() => void setAiAccess(true)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition",
                            aiActive
                              ? "bg-white text-slate-900 shadow-sm"
                              : "text-slate-500 hover:text-slate-700"
                          )}
                        >
                          {aiActive && <Check size={11} weight="bold" />} Aktif
                        </button>
                        <button
                          type="button"
                          disabled={busy || !aiActive}
                          onClick={() => void setAiAccess(false)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition",
                            !aiActive
                              ? "bg-white text-slate-900 shadow-sm"
                              : "text-slate-500 hover:text-slate-700"
                          )}
                        >
                          {!aiActive && <Check size={11} weight="bold" />} Blokir
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {infoSubTab === "extra" && (
                  <div className="space-y-2.5">
                    <DetailRow label="Email">{contact?.email ?? "-"}</DetailRow>
                    <DetailRow label="Sumber">{contact?.source ?? "-"}</DetailRow>
                    <DetailRow label="Kategori">
                      {(contact?.categories ?? []).length === 0 ? (
                        "-"
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {(contact?.categories ?? []).map((c) => (
                            <ChipPill
                              key={c.categoryId}
                              name={c.category.name}
                              color={c.category.color}
                            />
                          ))}
                        </span>
                      )}
                    </DetailRow>
                    <DetailRow label="Tag Kontak">
                      {(contact?.tags ?? []).length === 0 ? (
                        "-"
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {(contact?.tags ?? []).map((t) => (
                            <ChipPill
                              key={t.tagId}
                              name={t.tag.name}
                              color={t.tag.color}
                            />
                          ))}
                        </span>
                      )}
                    </DetailRow>
                    <DetailRow label="Catatan Kontak">
                      {contact?.notes ?? "-"}
                    </DetailRow>
                    <DetailRow label="ID Percakapan">
                      <span className="break-all font-mono text-[10px]">
                        {conversation.id}
                      </span>
                    </DetailRow>
                    <DetailRow label="ID Saluran">
                      <span className="break-all font-mono text-[10px]">
                        {conversation.channelId}
                      </span>
                    </DetailRow>
                  </div>
                )}

                {infoSubTab === "logs" && (
                  <div className="space-y-2.5">
                    <DetailRow label="Ditangani Oleh">{handlerName}</DetailRow>
                    <DetailRow label="Agen AI">
                      {conversation.assignedAgent?.name ?? "-"}
                    </DetailRow>
                    <DetailRow label="Status">
                      {CONVERSATION_STATUS_LABEL[conversation.status]}
                    </DetailRow>
                    <DetailRow label="Tahap">
                      {conversation.stage?.name ?? "-"}
                    </DetailRow>
                    <DetailRow label="Dibuat">
                      {formatDateTime(conversation.createdAt)}
                    </DetailRow>
                    <DetailRow label="Terakhir Aktif">
                      {formatDateTime(conversation.lastMessageAt)}
                    </DetailRow>
                    <DetailRow label="Diperbarui">
                      {formatDateTime(conversation.updatedAt)}
                    </DetailRow>
                    <DetailRow label="Sumber Kontak">
                      {contact?.source ?? "-"}
                    </DetailRow>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {mainTab === "tickets" && (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-slate-900">Tiket Dukungan</p>
                <p className="text-[11px] text-slate-500">
                  Tiket yang terkait dengan pelanggan ini.
                </p>
              </div>
              <Link
                href="/dashboard/tickets"
                className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
              >
                Buka Tiket
              </Link>
            </div>
            {ticketsError && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {ticketsError}
              </p>
            )}
            {!canViewTickets ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-400">
                Anda tidak punya akses untuk melihat tiket.
              </p>
            ) : tickets === null ? (
              <p className="text-xs text-slate-400">Memuat tiket...</p>
            ) : tickets.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-600">
                  <Lifebuoy size={20} />
                </div>
                <p className="mt-3 text-sm font-semibold text-slate-900">
                  Belum ada tiket
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Tiket dukungan yang dibuat AI dari percakapan pelanggan akan
                  muncul di sini.
                </p>
                <Link
                  href="/dashboard/tickets"
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  Buka Halaman Tiket
                </Link>
              </div>
            ) : (
              <div className="space-y-2.5">
                {tickets.map((t) => (
                  <div key={t.id} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-900">
                        {t.subject}
                      </p>
                      <TicketStatusBadge status={t.status} />
                    </div>
                    <p className="mt-1 whitespace-pre-line text-[11px] text-slate-500">
                      {t.body}
                    </p>
                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span className="min-w-0 truncate">
                        {formatDateTime(t.createdAt)}
                        {t.createdByAgentName ? ` - ${t.createdByAgentName}` : ""}
                      </span>
                      {t.status === "OPEN" && canManageTickets && (
                        <button
                          type="button"
                          disabled={closingTicketId === t.id}
                          onClick={() => void closeTicket(t.id)}
                          className="shrink-0 rounded-md bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {closingTicketId === t.id
                            ? "Menutup..."
                            : "Tandai Selesai"}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {mainTab === "orders" && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-slate-900">Pesanan</p>
                <p className="text-[11px] text-slate-500">
                  Pesanan pelanggan ini.
                </p>
              </div>
              <Link
                href="/dashboard/orders"
                className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
              >
                Buka Pesanan
              </Link>
            </div>

            {ordersError && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {ordersError}
              </p>
            )}
            {!canViewOrders ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-400">
                Anda tidak punya akses untuk melihat pesanan.
              </p>
            ) : orders === null ? (
              <p className="text-xs text-slate-400">Memuat pesanan...</p>
            ) : orders.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-400">
                Belum ada pesanan untuk pelanggan ini.
              </p>
            ) : (
              <div className="space-y-2">
                {orders.map((o) => (
                  <div key={o.id} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-800">
                        #{o.id.slice(0, 8).toUpperCase()}
                      </span>
                      <OrderStatusBadge status={o.status} />
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                      <span>{formatDateTime(o.createdAt)}</span>
                      <span className="font-semibold text-slate-700">
                        {formatIDR(o.totalAmount)}
                      </span>
                    </div>
                    {o.items && o.items.length > 0 && (
                      <p className="mt-1 text-[10px] text-slate-400">
                        {o.items.reduce((sum, item) => sum + item.quantity, 0)} item
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {canManageOrders && (
              <div className="rounded-xl border border-slate-200 p-4">
                <p className="text-sm font-semibold text-slate-900">Buat Pesanan</p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Pelanggan: {contact?.name ?? conversation.customerPhoneDisplay}
                  {orderPhone ? ` - ${orderPhone}` : ""}
                </p>
                {orderError && (
                  <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {orderError}
                  </p>
                )}
                {orderSuccess && (
                  <p className="mt-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-700">
                    {orderSuccess}
                  </p>
                )}
                {!canViewProducts ? (
                  <p className="mt-2 text-xs text-slate-400">
                    Tidak punya akses produk untuk membuat pesanan.
                  </p>
                ) : products === null ? (
                  <p className="mt-2 text-xs text-slate-400">Memuat produk...</p>
                ) : (
                  <>
                    <input
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Cari produk..."
                      className="mt-3 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 placeholder-slate-400 focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-200"
                    />
                    <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded-lg border border-slate-100 p-1">
                      {filteredProducts.length === 0 ? (
                        <p className="px-2 py-1.5 text-[11px] text-slate-400">
                          Produk tidak ditemukan.
                        </p>
                      ) : (
                        filteredProducts.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => addProduct(p.id)}
                            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-slate-50"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-xs font-medium text-slate-700">
                                {p.name}
                              </span>
                              <span className="block text-[10px] text-slate-400">
                                {formatIDR(p.price)}
                                {typeof p.inventory?.quantity === "number"
                                  ? ` - stok ${p.inventory.quantity}`
                                  : ""}
                              </span>
                            </span>
                            <Plus size={13} className="shrink-0 text-blue-600" />
                          </button>
                        ))
                      )}
                    </div>

                    {orderLines.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {orderLines.map((line) => {
                          const p = productMap.get(line.productId);
                          if (!p) return null;
                          return (
                            <div
                              key={line.productId}
                              className="flex items-center gap-2 rounded-lg border border-slate-100 bg-slate-50 p-2"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium text-slate-700">
                                  {p.name}
                                </p>
                                <p className="text-[10px] text-slate-400">
                                  {formatIDR(p.price)}
                                </p>
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => updateQty(line.productId, -1)}
                                  className="flex h-5 w-5 items-center justify-center rounded border border-slate-200 bg-white text-xs text-slate-600"
                                  aria-label="Kurangi jumlah"
                                >
                                  -
                                </button>
                                <span className="w-5 text-center text-xs font-semibold text-slate-700">
                                  {line.qty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => updateQty(line.productId, 1)}
                                  className="flex h-5 w-5 items-center justify-center rounded border border-slate-200 bg-white text-xs text-slate-600"
                                  aria-label="Tambah jumlah"
                                >
                                  +
                                </button>
                              </div>
                              <button
                                type="button"
                                onClick={() => removeLine(line.productId)}
                                className="p-1 text-slate-400 hover:text-red-600"
                                aria-label="Hapus produk"
                              >
                                <Trash size={13} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="mt-3 space-y-1.5 rounded-lg bg-slate-50 p-3 text-xs">
                      <div className="flex justify-between text-slate-500">
                        <span>Total Item</span>
                        <span className="font-semibold text-slate-700">
                          {totalItems}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-500">
                        <span>Subtotal</span>
                        <span className="font-semibold text-slate-700">
                          {formatIDR(subtotal)}
                        </span>
                      </div>
                      <div className="flex justify-between border-t border-slate-200 pt-1.5 text-sm font-semibold text-slate-900">
                        <span>Grand Total</span>
                        <span>{formatIDR(subtotal)}</span>
                      </div>
                    </div>
                    <div className="mt-3 flex gap-2">
                      <button
                        type="button"
                        disabled={creatingOrder || orderLines.length === 0}
                        onClick={() => setOrderLines([])}
                        className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Bersihkan
                      </button>
                      <button
                        type="button"
                        disabled={creatingOrder || orderLines.length === 0}
                        onClick={() => void submitOrder()}
                        className="flex-1 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        {creatingOrder ? "Menyimpan..." : "Buat Pesanan"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop pane - collapsible. */}
      <div className="hidden shrink-0 lg:flex">
        <button
          type="button"
          onClick={() => onToggleHide?.()}
          className="flex w-6 items-center justify-center border-l border-slate-200 bg-white text-slate-400 transition-colors hover:bg-slate-50 hover:text-slate-600"
          aria-label={hidden ? "Tampilkan detail kontak" : "Sembunyikan detail kontak"}
          aria-expanded={!hidden}
        >
          {hidden ? <CaretLeft size={16} /> : <CaretRight size={16} />}
        </button>
        <aside
          className={cn(
            "scrollbar-slim overflow-y-auto bg-white transition-all duration-200",
            hidden ? "w-0 overflow-hidden" : "w-[340px] xl:w-[380px]"
          )}
        >
          {detailsContent}
        </aside>
      </div>

      {/* Mobile slide-over drawer. */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-black/50"
            onClick={() => onCloseMobile?.()}
            aria-hidden
          />
          <div className="absolute inset-y-0 right-0 flex w-full max-w-sm flex-col bg-white shadow-xl">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-4">
              <span className="text-sm font-semibold text-slate-900">Detail Kontak</span>
              <button
                onClick={() => onCloseMobile?.()}
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"
                aria-label="Tutup detail"
              >
                <X size={18} />
              </button>
            </div>
            <div className="scrollbar-slim flex-1 overflow-y-auto">{detailsContent}</div>
          </div>
        </div>
      )}
    </>
  );
}
