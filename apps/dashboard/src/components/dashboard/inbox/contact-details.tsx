// Right pane of the CRM inbox: contact info, tags, human/AI handoff, status,
// and the Riwayat lifecycle timeline (first chat, orders, pipeline moves) -
// merged server-side by the conversation history endpoint.
// "Take over" assigns the conversation to the current user (stands the AI down,
// FR-AS-003); "Release" unassigns so the AI resumes. The FEA-6 assignment
// picker extends this to any tenant member (or back to "Agent AI"). Tags
// add/remove via the tags API. Status via PATCH on the conversation.
import { useEffect, useState } from "react";import {
  Tag as TagIcon,
  EnvelopeSimple,
  Phone,
  MapPin,
  Plus,
  X,
  Hand,
  ArrowUp,
  WhatsappLogo,
  PencilSimple,
  FloppyDisk,
  CaretLeft,
  CaretRight,
  ClockCounterClockwise,
  ChatCircle,
  ShoppingCart,
  ArrowsLeftRight,
} from "@phosphor-icons/react";
import { cn } from "@attcos/ui/lib/utils";
import { apiFetch, apiSend } from "@/lib/api-client";
import { readableTextColor } from "@/lib/tag-color";
import { Select } from "@attcos/ui/components/ui/select";
import type { ConversationListItem, Message, Stage, Tag, User } from "@attcos/core/types/inbox";
import { useSession } from "next-auth/react";
import { usePolledApi } from "@/hooks/use-polled-api";
import {
  hasFeature,
  useEntitlements,
} from "@/components/dashboard/entitlements-context";

type ContactDetailsProps = {
  conversation: ConversationListItem;
  onChanged: () => void; // tell parent to refresh conversation metadata
  /** Mobile slide-over drawer open state (desktop pane is always lg:block). */
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  /** Desktop collapsible state - true hides the right panel to give chat room. */
  hidden?: boolean;
  onToggleHide?: () => void;
};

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

const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING: "Menunggu",
  CONFIRMED: "Dikonfirmasi",
  SHIPPED: "Dikirim",
  COMPLETED: "Selesai",
  CANCELLED: "Dibatalkan",
};

// "25 Okt 14:30" - short absolute date; relative labels would go stale in an
// open panel and full dates waste the narrow column.
function historyDateLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Small colored chip for a contact category/tag (read view in the panel).
function ChipPill({ name, color }: { name: string; color: string | null }) {
  return (
    <span
      className="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium"
      style={color ? { backgroundColor: color, color: readableTextColor(color) ?? undefined } : undefined}
    >
      {name}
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
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      <div className="max-h-24 overflow-y-auto rounded-lg border border-slate-200 p-2">
        {rows.length === 0 && (
          <p className="px-1 py-0.5 text-xs text-slate-400">
            Belum ada - buat dulu di halaman Tag.
          </p>
        )}
        {rows.map((r) => (
          <label key={r.id} className="flex cursor-pointer items-center gap-2 px-1 py-0.5 text-xs text-slate-600">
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
      return `Pesan ${e.orderNumber} dibuat - Rp ${Number(
        e.amount ?? 0
      ).toLocaleString("id-ID")}, ${ORDER_STATUS_LABEL[e.status ?? ""] ?? e.status ?? ""}`;
    case "STAGE_MOVE": {
      const by = e.actor ? ` (oleh ${e.actor})` : "";
      return `Pindah tahap: ${e.fromStage} → ${e.toStage}${by}`;
    }
  }
}

function historyEventIcon(e: HistoryEvent) {
  switch (e.kind) {
    case "FIRST_CHAT":
      return <ChatCircle size={14} className="mt-0.5 shrink-0 text-slate-400" />;
    case "ORDER":
      return <ShoppingCart size={14} className="mt-0.5 shrink-0 text-green-600" />;
    case "STAGE_MOVE":
      return <ArrowsLeftRight size={14} className="mt-0.5 shrink-0 text-blue-600" />;
  }
}

export function ContactDetails({ conversation, onChanged, mobileOpen, onCloseMobile, hidden, onToggleHide }: ContactDetailsProps) {
  const { data: session } = useSession();
  const entitlements = useEntitlements();
  const me = session?.user?.id;  const [tags, setTags] = useState<Tag[] | null>(null);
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
  // FEA-6 (PRD 16): tenant users for the assignment picker.
  const [users, setUsers] = useState<User[] | null>(null);
  // Notes list: collapsed to a preview by default; the full list is one
  // click away (owner request 2026-11-10 - the panel must not grow unbounded
  // with the note history).
  const [notesExpanded, setNotesExpanded] = useState(false);
  // Contact classification (feature plan 2026-11-01): taxonomy lists + the
  // id sets being edited in the contact form.
  const [categories, setCategories] = useState<CategoryOption[] | null>(null);
  const [editCategoryIds, setEditCategoryIds] = useState<string[]>([]);
  const [editTagIds, setEditTagIds] = useState<string[]>([]);

  // Load the lifecycle timeline for this conversation. Refresh with the
  // parent's onChanged cadence so new orders/stage moves appear after the
  // owner acts (the panel's other mutations all funnel through onChanged).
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

  useEffect(() => {
    setHistory(null);
    void loadHistory(conversation.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id]);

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

  // FEA-6 (PRD 16): tenant members for the assignment picker (OWNER + STAFF).
  async function loadUsers() {
    try {
      const data = await apiFetch<{ items: User[] }>("/api/dashboard/team?pageSize=100");
      setUsers(data.items);
    } catch {
      setUsers([]);
    }
  }

  // Load tenant tags + contact categories + team members once.
  useEffect(() => {
    void loadTags();
    void loadCategories();
    void loadUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pipeline stages only when the plan includes the feature; wait for the
  // entitlements fetch so a Basic tenant never hits a 403 on mount.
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

  // Move the conversation's deal to a new stage (human manual change).
  // Hits the pipeline deal endpoint, not the conversation PATCH.
  async function setStage(stageName: string) {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/dashboard/pipeline/deals/${conversation.id}`, "PATCH", { stage: stageName });
      onChanged();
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
      await apiSend(`/api/dashboard/inbox/conversations/${conversation.id}/tags`, "POST", { tagId });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menambah tag.");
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
      setError(err instanceof Error ? err.message : "Gagal menghapus tag.");
    } finally {
      setBusy(false);
    }
  }

  const contact = conversation.contact;
  const assignedToMe = !!conversation.assignee && conversation.assignee.id === me;
  const usedTagIds = new Set(conversation.tags.map((t) => t.tag.id));
  const availableTags = (tags ?? []).filter((t) => !usedTagIds.has(t.id));

  // All internal notes on this conversation (newest first, author + time) so
  // reading past notes never requires scrolling the chat thread to the top
  // (owner request 2026-11-10). Polled silently - notes added from the chat
  // composer appear here within one interval without extra plumbing.
  const notesUrl = `/api/dashboard/inbox/conversations/${conversation.id}/notes`;
  const { data: notesData } = usePolledApi<{ items: Message[] }>(notesUrl, 8000);
  const notes = notesData?.items ?? [];
  // Preview count: the newest 5 notes stay visible; older ones sit behind the
  // expand toggle. Reset to collapsed when switching conversation.
  const NOTES_PREVIEW_COUNT = 5;
  const visibleNotes = notesExpanded ? notes : notes.slice(0, NOTES_PREVIEW_COUNT);
  const hiddenNoteCount = notes.length - NOTES_PREVIEW_COUNT;
  useEffect(() => {
    setNotesExpanded(false);
  }, [conversation.id]);

  const detailsContent = (
    <>
      {/* Contact card */}
      <div className="mb-6 text-center">
        {conversation.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={conversation.avatarUrl}
            alt=""
            className="mx-auto mb-3 h-20 w-20 rounded-full object-cover"
          />
        ) : (
          <div className="mx-auto mb-3 flex h-20 w-20 items-center justify-center rounded-full bg-green-50 text-green-600">
            <WhatsappLogo size={36} weight="fill" />
          </div>
        )}
        {editing ? (
          <div className="space-y-3 text-left">
            <input
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Nama kontak"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500/20"
            />
            <input
              value={editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
              placeholder="Email (opsional)"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500/20"
            />
            <textarea
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              placeholder="Catatan (opsional)"
              rows={2}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500/20"
            />
            <ContactTaxonomyEditor
              label="Kategori"
              rows={categories ?? []}
              selectedIds={editCategoryIds}
              onToggle={(id) =>
                setEditCategoryIds((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]))
              }
            />
            <ContactTaxonomyEditor
              label="Tag"
              rows={(tags ?? []).map((t) => ({ id: t.id, name: t.name, color: t.color }))}
              selectedIds={editTagIds}
              onToggle={(id) =>
                setEditTagIds((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]))
              }
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setEditing(false)}
                disabled={savingContact}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                onClick={saveContact}
                disabled={savingContact}
                className="flex items-center gap-1 rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700"
              >
                <FloppyDisk size={14} /> Simpan
              </button>
            </div>
          </div>
        ) : (
          <>
            <h3 className="text-lg font-semibold text-slate-900">{contact?.name ?? "Pelanggan"}</h3>
            <p className="text-sm text-slate-500">{conversation.customerPhoneDisplay}</p>
            {(!!session?.user?.isOwner || !!session?.user?.permissions?.includes("kontak.kelola")) && (
              <button
                onClick={startEdit}
                className="mt-2 inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <PencilSimple size={14} /> Edit Kontak
              </button>
            )}
            {((contact?.categories ?? []).length > 0 || (contact?.tags ?? []).length > 0) && (
              <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                {(contact?.categories ?? []).map((c) => (
                  <ChipPill key={`c-${c.categoryId}`} name={c.category.name} color={c.category.color} />
                ))}
                {(contact?.tags ?? []).map((t) => (
                  <ChipPill key={`t-${t.tagId}`} name={t.tag.name} color={t.tag.color} />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {error && <p className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}

      <div className="space-y-6">
        {/* About */}
        <div>
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Kontak</h4>
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-3 text-slate-600">
              <Phone size={16} className="text-slate-400" /> {conversation.customerPhoneDisplay}
            </div>
            {contact?.email && (
              <div className="flex items-center gap-3 text-slate-600">
                <EnvelopeSimple size={16} className="text-slate-400" /> {contact.email}
              </div>
            )}
            {contact?.name && (
              <div className="flex items-center gap-3 text-slate-600">
                <EnvelopeSimple size={16} className="text-slate-400" /> {contact.name}
              </div>
            )}
            {contact?.notes && (
              <div className="flex items-start gap-3 text-slate-600">
                <MapPin size={16} className="mt-0.5 text-slate-400" /> {contact.notes}
              </div>
            )}
          </div>
        </div>

        {/* Handoff */}
        <div>
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Penanganan</h4>
          {conversation.assignee ? (
            <div className="rounded-lg border border-slate-200 p-3 text-sm">
              <p className="text-slate-900">Ditugaskan ke {conversation.assignee.name ?? conversation.assignee.email}</p>
              {assignedToMe ? (
                <button
                  disabled={busy}
                  onClick={() => patch({ assigneeUserId: null })}
                  className="mt-2 flex w-full items-center justify-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  <ArrowUp size={14} /> Lepas (AI kembali)
                </button>
              ) : (
                <button
                  disabled={busy}
                  onClick={() => patch({ assigneeUserId: me })}
                  className="mt-2 flex w-full items-center justify-center gap-1 rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
                >
                  <Hand size={14} /> Ambil alih
                </button>
              )}
            </div>
          ) : (
            <button
              disabled={busy}
              onClick={() => patch({ assigneeUserId: me })}
              className="flex w-full items-center justify-center gap-1 rounded-md bg-green-600 px-3 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              <Hand size={16} /> Ambil alih dari AI
            </button>
          )}
          {/* FEA-6 (PRD 16): assign to any team member, or back to the AI.
              Empty value clears the human assignee so the agent resumes;
              assigning a human makes the AI stand down (assignConversation). */}
          <Select
            className="mt-2"
            value={conversation.assignee?.id ?? ""}
            disabled={busy || users === null}
            onChange={(e) => patch({ assigneeUserId: e.target.value || null })}
            aria-label="Tugaskan percakapan"
          >
            <option value="">Agent AI</option>
            {(users ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.name ?? u.email}
              </option>
            ))}
          </Select>
        </div>

        {/* Status */}
        <div>
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Status</h4>
          <div className="flex gap-1.5">
            {(["OPEN", "PENDING", "RESOLVED"] as const).map((s) => (
              <button
                key={s}
                disabled={busy}
                onClick={() => patch({ status: s })}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50",
                  conversation.status === s
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                )}
              >
                {s === "OPEN" ? "Aktif" : s === "PENDING" ? "Menunggu" : "Selesai"}
              </button>
            ))}
          </div>
        </div>

        {/* Tahap / Pipeline stage - hidden when the plan has no pipeline. */}
        {hasFeature(entitlements, "pipeline") && (
          <div>
            <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Tahap</h4>
            {stages === null ? (
              <p className="text-xs text-slate-400">Memuat tahap…</p>
            ) : stages.length === 0 ? (
              <p className="text-xs text-slate-400">Belum ada tahap.</p>
            ) : (
              <Select
                value={conversation.stage?.name ?? ""}
                onChange={(e) => setStage(e.target.value)}
                disabled={busy}
              >
                <option value="">- pilih tahap -</option>
                {stages.map((s) => (
                  <option key={s.id} value={s.name}>
                    {s.name}
                  </option>
                ))}
              </Select>
            )}
          </div>
        )}

        {/* Tags */}
        <div>
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">Tag</h4>
          <div className="flex flex-wrap gap-2">
            {conversation.tags.map(({ tag }) => (
              <span
                key={tag.id}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium",
                  // Fall back to the default blue when no hex is set.
                  !tag.color && "bg-blue-50 text-blue-700"
                )}
                style={
                  tag.color
                    ? { backgroundColor: tag.color, color: readableTextColor(tag.color) ?? undefined }
                    : undefined
                }
              >
                <TagIcon size={11} /> {tag.name}
                <button
                  onClick={() => removeTag(tag.id)}
                  className="hover:opacity-70"
                  aria-label="Hapus tag"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            {availableTags.length > 0 && (
              <button
                onClick={() => setShowTagPicker((v) => !v)}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-md border border-dashed border-slate-300 px-2 py-1 text-xs text-slate-500 hover:bg-slate-50 disabled:opacity-50"
              >
                <Plus size={12} /> Tag
              </button>
            )}
          </div>
          {/* Inline picker: rendered in normal flow (not absolute) so the right
              panel's overflow-y-auto can't clip it, and kept open so multiple
              tags can be added in a row. Available tags recompute after each add. */}
          {showTagPicker && availableTags.length > 0 && (
            <div className="mt-2 w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
              {availableTags.map((t) => (
                <button
                  key={t.id}
                  disabled={busy}
                  onClick={() => addTag(t.id)}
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
                onClick={() => setShowTagPicker(false)}
                className="mt-1 w-full rounded-md border-t border-slate-100 px-2 py-1 text-xs text-slate-400 hover:bg-slate-50"
              >
                Selesai
              </button>
            </div>
          )}
        </div>

        {/* Catatan - every internal note on this conversation, newest first
            with author and time, so the team does not scroll the chat thread
            to the top to find them. */}
        <div>
          <h4 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
            Catatan Tim
          </h4>
          {notesData === null ? (
            <p className="text-xs text-slate-400">Memuat catatan…</p>
          ) : notes.length === 0 ? (
            <p className="text-xs text-slate-400">
              Belum ada catatan. Tambahkan lewat mode Catatan Tim di panel chat.
            </p>
          ) : (
            <ol className="space-y-3">
              {visibleNotes.map((n) => (
                <li key={n.id} className="rounded-lg border border-amber-100 bg-amber-50/60 p-2.5 text-xs">
                  <p className="flex items-baseline justify-between gap-2 font-medium text-amber-800">
                    <span className="truncate">{n.senderUserName ?? "Tim"}</span>
                    <span className="shrink-0 font-normal text-slate-400">
                      {historyDateLabel(n.createdAt)}
                    </span>
                  </p>
                  <p className="mt-1 whitespace-pre-line text-slate-600">{n.body}</p>
                </li>
              ))}
            </ol>
          )}
          {hiddenNoteCount > 0 && (
            <button
              onClick={() => setNotesExpanded((v) => !v)}
              className="mt-2 flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-slate-300 px-2 py-1 text-xs text-slate-500 hover:bg-slate-50"
            >
              {notesExpanded ? "Sembunyikan catatan lama" : `Tampilkan semua catatan (+${hiddenNoteCount})`}
            </button>
          )}
        </div>

        {/* Riwayat - customer lifecycle timeline: first chat, orders, and
            pipeline moves, merged chronologically (newest first, capped
            server-side). Stage moves include who moved it (AI vs human). */}
        <div>
          <h4 className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <ClockCounterClockwise size={13} /> Riwayat
          </h4>
          {history === null ? (
            <p className="text-xs text-slate-400">Memuat riwayat…</p>
          ) : history.length <= 1 ? (
            <p className="text-xs text-slate-400">
              Belum ada aktivitas pesanan atau tahap.
            </p>
          ) : (
            <ol className="space-y-3">
              {history.map((e, i) => (
                <li key={`${e.kind}-${e.at}-${i}`} className="flex gap-2.5 text-xs">
                  {historyEventIcon(e)}
                  <div className="min-w-0">
                    <p className="text-slate-600">{historyEventText(e)}</p>
                    <p className="mt-0.5 text-slate-400">{historyDateLabel(e.at)}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </>
  );

  return (
    <>
      {/* Desktop pane - collapsible. The arrow strip on its left edge toggles
          visibility: click CaretRight to collapse (chat expands), CaretLeft to
          bring the panel back. Width transitions so it slides, not jumps. */}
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
            "overflow-y-auto bg-white transition-all duration-200",
            hidden ? "w-0 overflow-hidden" : "w-72 p-6"
          )}
        >
          {detailsContent}
        </aside>
      </div>

      {/* Mobile slide-over drawer - gives phones full feature parity
          (take over / status / tags / stage) that the desktop pane normally
          provides. Renders only while open; lg:hidden so it never shows on
          desktop alongside the static pane. */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-black/50"
            onClick={() => onCloseMobile?.()}
            aria-hidden
          />
          <div className="absolute inset-y-0 right-0 flex w-full max-w-xs flex-col bg-white shadow-xl">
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
            <div className="scrollbar-slim flex-1 overflow-y-auto p-6">{detailsContent}</div>
          </div>
        </div>
      )}
    </>
  );
}
