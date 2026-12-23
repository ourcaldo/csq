// Left pane of the CRM inbox: All Chats header, search, global filter trigger,
// Assigned/Unassigned/Resolved tabs, status/unread controls, and the list.
// Presentational - the page owns the fetch and filter state.
import { memo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import {
  WhatsAppText,
  messagePreviewText,
} from "@/components/dashboard/inbox/rich-text";
import {
  CheckCircle,
  Faders,
  ListChecks,
  MagnifyingGlass,
  Plus,
  WhatsappLogo,
  X,
} from "@phosphor-icons/react";
import { cn } from "@attcos/ui/lib/utils";
import type { ConversationListItem } from "@attcos/core/types/inbox";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";
import { EmptyState } from "@/components/dashboard/empty-state";
import { Dialog } from "@attcos/ui/components/ui/dialog";

export type InboxTab = "assigned" | "unassigned" | "resolved";

export type BulkAssigneeOption = {
  id: string;
  label: string;
  type: "AI" | "USER";
};

export type BulkEditChanges = {
  status?: "OPEN" | "PENDING" | "RESOLVED";
  assignee?: { type: "AI" | "USER" | "NONE"; id: string | null };
  markRead: boolean;
};

type ConversationListProps = {
  items: ConversationListItem[];
  loading: boolean;
  error: string | null;
  tab: InboxTab;
  onTabChange: (tab: InboxTab) => void;
  search: string;
  onSearchChange: (value: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  totals: { assigned: number; unassigned: number; resolved: number };
  mobileHidden?: boolean;
  onOpenFilters: () => void;
  filtersActive: boolean;
  onNewChat: () => void;
  status: string;
  onStatusChange: (value: string) => void;
  unreadOnly: boolean;
  onToggleUnread: () => void;
  assignees: BulkAssigneeOption[];
  onBulkEdit: (ids: string[], changes: BulkEditChanges) => Promise<void>;
};

type ConversationRowProps = {
  conversation: ConversationListItem;
  active: boolean;
  selectMode: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  onToggleSelect: (id: string) => void;
};

function rowsEqual(a: ConversationRowProps, b: ConversationRowProps): boolean {
  return (
    a.active === b.active &&
    a.selectMode === b.selectMode &&
    a.selected === b.selected &&
    a.conversation.updatedAt === b.conversation.updatedAt &&
    a.conversation.unreadCount === b.conversation.unreadCount &&
    a.conversation.status === b.conversation.status &&
    a.conversation.channel.provider === b.conversation.channel.provider &&
    a.conversation.channel.label === b.conversation.channel.label &&
    a.conversation.assignee?.id === b.conversation.assignee?.id &&
    a.conversation.assignedAgent?.id === b.conversation.assignedAgent?.id
  );
}

function timeLabel(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
}

function initials(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

const ConversationRow = memo(function ConversationRow({
  conversation: c,
  active,
  selectMode,
  selected,
  onSelect,
  onToggleSelect,
}: ConversationRowProps) {
  const name = c.contact?.name ?? c.customerPhoneDisplay;
  const channelLabel =
    c.channel.label ||
    (c.channel.provider === "CLOUD_API" ? "WhatsApp Resmi" : "WhatsApp Pribadi");
  return (
    <button
      type="button"
      onClick={() => (selectMode ? onToggleSelect(c.id) : onSelect(c.id))}
      className={cn(
        "flex w-full flex-col gap-2 border-b border-slate-50 p-4 text-left transition-colors",
        active && !selectMode
          ? "border-l-4 border-l-green-500 bg-green-50/50"
          : selected
            ? "bg-blue-50/40"
            : "hover:bg-slate-50"
      )}
    >
      <div className="flex w-full items-start gap-2.5">
        {selectMode && (
          <span
            className={cn(
              "mt-2.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border",
              selected
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-slate-300 bg-white text-transparent"
            )}
          >
            <CheckCircle size={12} weight="fill" />
          </span>
        )}
        <div className="relative shrink-0">
          {c.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={c.avatarUrl}
              alt=""
              className="h-10 w-10 rounded-full object-cover"
              loading="lazy"
            />
          ) : (
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">
              {initials(name)}
            </div>
          )}
          <div className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-white bg-green-500 text-white">
            <WhatsappLogo size={9} weight="fill" />
          </div>
        </div>
        <div className="relative min-w-0 flex-1 pr-7">
          <div className="mb-0.5 flex items-baseline justify-between gap-2">
            <h4 className="truncate text-[13px] font-semibold text-slate-900">{name}</h4>
            <span className="shrink-0 text-[11px] text-slate-400">
              {timeLabel(c.lastMessageAt)}
            </span>
          </div>
          {c.lastMessage && (
            <p
              className={cn(
                "truncate text-[11.5px]",
                c.unreadCount > 0 ? "font-medium text-slate-700" : "text-slate-400"
              )}
            >
              {c.lastMessage.senderType === "AGENT"
                ? "AI: "
                : c.lastMessage.senderType === "API"
                  ? "API: "
                  : c.lastMessage.senderType === "HUMAN"
                    ? "Anda: "
                    : c.lastMessage.senderType === "SCENARIO"
                      ? "Skenario: "
                      : c.lastMessage.senderType === "CAMPAIGN"
                        ? "Kampanye: "
                        : ""}
              <WhatsAppText
                text={messagePreviewText(c.lastMessage.body, c.lastMessage.kind)}
              />
            </p>
          )}
          {c.unreadCount > 0 && (
            <span className="absolute right-0 top-1/2 flex h-4 min-w-4 -translate-y-1/2 items-center justify-center rounded-full bg-green-500 px-1 text-[10px] font-semibold text-white">
              {c.unreadCount > 99 ? "99+" : c.unreadCount}
            </span>
          )}
        </div>
      </div>
      <div className="flex w-full items-center justify-between gap-2 pt-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-slate-500">
          <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-green-500 text-white">
            <WhatsappLogo size={9} weight="fill" />
          </span>
          <span className="truncate">{channelLabel}</span>
        </div>
        {c.assignee ? (
          <span
            className="shrink-0 rounded-md bg-white px-1.5 py-0.5 text-[10px] font-medium text-blue-600 shadow-sm"
            title={`Ditugaskan ke ${c.assignee.name ?? c.assignee.email}`}
          >
            Ditugaskan
          </span>
        ) : c.assignedAgent ? (
          <span
            className="shrink-0 truncate text-[10px] font-medium text-blue-600"
            title={`AI: ${c.assignedAgent.name}`}
          >
            AI: {c.assignedAgent.name}
          </span>
        ) : c.status === "RESOLVED" ? (
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
            Selesai
          </span>
        ) : null}
      </div>
    </button>
  );
}, rowsEqual);

export function ConversationList({
  items,
  loading,
  error,
  tab,
  onTabChange,
  search,
  onSearchChange,
  selectedId,
  onSelect,
  totals,
  mobileHidden,
  onOpenFilters,
  filtersActive,
  onNewChat,
  status,
  onStatusChange,
  unreadOnly,
  onToggleUnread,
  assignees,
  onBulkEdit,
}: ConversationListProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkStatus, setBulkStatus] = useState<"" | "OPEN" | "PENDING" | "RESOLVED">("");
  const [bulkAssignee, setBulkAssignee] = useState("");
  const [bulkMarkRead, setBulkMarkRead] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [bulkEditError, setBulkEditError] = useState<string | null>(null);

  function submitSearch(e: FormEvent) {
    e.preventDefault();
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function exitSelectMode() {
    setSelectMode(false);
    setSelectedIds([]);
    setBulkEditOpen(false);
    setBulkEditError(null);
  }

  function openBulkEdit() {
    setBulkStatus("");
    setBulkAssignee("");
    setBulkMarkRead(false);
    setBulkEditError(null);
    setBulkEditOpen(true);
  }

  async function submitBulkEdit() {
    if (bulkSaving || selectedIds.length === 0) return;
    const changes: BulkEditChanges = { markRead: bulkMarkRead };
    if (bulkStatus) changes.status = bulkStatus;
    if (bulkAssignee === "__none__") {
      changes.assignee = { type: "NONE", id: null };
    } else if (bulkAssignee) {
      const sep = bulkAssignee.indexOf(":");
      const type = bulkAssignee.slice(0, sep);
      const id = bulkAssignee.slice(sep + 1);
      if (type === "AI" || type === "USER") {
        changes.assignee = { type, id };
      }
    }
    if (!changes.status && !changes.assignee && !changes.markRead) {
      setBulkEditError("Pilih minimal satu perubahan.");
      return;
    }
    setBulkSaving(true);
    setBulkEditError(null);
    try {
      await onBulkEdit(selectedIds, changes);
      setBulkEditOpen(false);
      exitSelectMode();
    } catch (err) {
      setBulkEditError(
        err instanceof Error ? err.message : "Gagal menerapkan perubahan."
      );
    } finally {
      setBulkSaving(false);
    }
  }

  const tabs: { key: InboxTab; label: string; count: number; title: string }[] = [
    { key: "assigned", label: "Ditugaskan", count: totals.assigned, title: "Percakapan yang ditugaskan" },
    { key: "unassigned", label: "Belum", count: totals.unassigned, title: "Belum ditugaskan" },
    { key: "resolved", label: "Selesai", count: totals.resolved, title: "Percakapan selesai" },
  ];

  return (
    <div
      className={cn(
        "flex h-full min-h-0 shrink-0 flex-col border-r border-slate-200 bg-white",
        mobileHidden ? "hidden w-[300px] lg:flex" : "w-full lg:w-[300px]"
      )}
    >
      <div className="border-b border-slate-100 px-3 pt-3">
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-bold tracking-tight text-slate-900">
            Semua Chat
          </h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              className={cn(
                "rounded-lg p-1.5 transition",
                searchOpen
                  ? "bg-slate-100 text-slate-800"
                  : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              )}
              aria-label="Cari percakapan"
              title="Cari percakapan"
            >
              <MagnifyingGlass size={18} />
            </button>
            <button
              type="button"
              onClick={onOpenFilters}
              className={cn(
                "relative rounded-lg p-1.5 transition",
                filtersActive
                  ? "bg-blue-50 text-blue-600"
                  : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              )}
              aria-label="Filter global"
              title="Filter global"
            >
              <Faders size={18} />
              {filtersActive && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-blue-600" />
              )}
            </button>
            <button
              type="button"
              onClick={onNewChat}
              className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
              aria-label="Chat Baru"
              title="Mulai percakapan baru"
            >
              <Plus size={18} />
            </button>
          </div>
        </div>

        {searchOpen && (
          <form onSubmit={submitSearch} className="relative mt-3">
            <MagnifyingGlass
              size={16}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              value={search}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                onSearchChange(e.target.value)
              }
              placeholder="Cari nama atau nomor pelanggan..."
              autoFocus
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm placeholder-slate-400 focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-200"
            />
          </form>
        )}

        <div className="relative mt-2.5 grid grid-cols-3 items-end">
          <span
            aria-hidden
            className="pointer-events-none absolute -bottom-px left-0 top-0 w-1/3 px-0.5 transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
            style={{
              transform: `translateX(${Math.max(0, tabs.findIndex((t) => t.key === tab)) * 100}%)`,
            }}
          >
            <span
              key={tab}
              className="inbox-tab-pill block h-full w-full rounded-t-lg border border-b-0 border-slate-200 bg-white"
            />
          </span>
          {tabs.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                title={item.title}
                onClick={() => {
                  onTabChange(item.key);
                  exitSelectMode();
                }}
                className={cn(
                  "relative z-10 flex min-w-0 items-center justify-center gap-0.5 rounded-t-lg border border-b-0 border-transparent px-1 py-2 text-[11px] transition-all duration-300 ease-out",
                  active
                    ? "-mb-px scale-100 font-semibold text-slate-900"
                    : "scale-[0.94] font-medium text-slate-500 hover:text-slate-800"
                )}
              >
                <span className="truncate">{item.label}</span>
                <span
                  className={cn(
                    "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded px-1 text-[10px] font-semibold tabular-nums transition-colors",
                    active
                      ? "bg-blue-50 text-blue-700"
                      : "bg-slate-100 text-slate-500"
                  )}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex min-h-[48px] items-center gap-2 border-b border-slate-100 px-3 py-2">
        {selectMode ? (
          <>
            <div className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-slate-700">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-blue-600 text-white">
                <CheckCircle size={12} weight="fill" />
              </span>
              <span className="truncate">{selectedIds.length} dipilih</span>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() => setSelectedIds([])}
                className="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                Batal pilih
              </button>
              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={openBulkEdit}
                className="inline-flex h-8 items-center rounded-lg bg-blue-600 px-2.5 text-[12px] font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
              >
                Edit
              </button>
              <button
                type="button"
                onClick={exitSelectMode}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label="Tutup pilihan"
                title="Tutup pilihan"
              >
                <X size={16} />
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setSelectMode(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <ListChecks size={14} />
              Pilih
            </button>

            <select
              value={status}
              onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                onStatusChange(e.target.value)
              }
              aria-label="Filter status"
              className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 focus:border-slate-300 focus:outline-none"
            >
              <option value="">Status</option>
              <option value="OPEN">Open</option>
              <option value="PENDING">Pending</option>
              <option value="RESOLVED">Selesai</option>
            </select>

            <button
              type="button"
              onClick={onToggleUnread}
              className={cn(
                "inline-flex h-8 items-center rounded-lg border px-2.5 text-[12px] font-medium transition",
                unreadOnly
                  ? "border-blue-200 bg-blue-50 text-blue-700"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              )}
            >
              Belum Dibaca
            </button>
          </>
        )}
      </div>

      <div className="scrollbar-slim min-h-0 flex-1 overflow-y-auto pt-1.5">
        {loading && <LoadingSkeleton rows={5} className="p-3" />}
        {error && <div className="p-4 text-sm text-red-600">{error}</div>}
        {!loading && !error && items.length === 0 && (
          <EmptyState
            className="h-full"
            title="Tidak ada percakapan"
            description="Percakapan pelanggan via WhatsApp akan muncul di sini."
          />
        )}
        {!loading &&
          !error &&
          items.map((c) => (
            <ConversationRow
              key={c.id}
              conversation={c}
              active={c.id === selectedId}
              selectMode={selectMode}
              selected={selectedIds.includes(c.id)}
              onSelect={onSelect}
              onToggleSelect={toggleSelect}
            />
          ))}
      </div>

      <Dialog
        open={bulkEditOpen}
        onClose={() => setBulkEditOpen(false)}
        title="Edit Percakapan"
        description={`Terapkan perubahan ke ${selectedIds.length} percakapan terpilih.`}
      >
        <div className="space-y-3.5">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Status
            </label>
            <select
              value={bulkStatus}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => {
                const value = e.target.value;
                if (
                  value === "" ||
                  value === "OPEN" ||
                  value === "PENDING" ||
                  value === "RESOLVED"
                ) {
                  setBulkStatus(value);
                }
              }}
              className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
            >
              <option value="">Tidak diubah</option>
              <option value="OPEN">Aktif</option>
              <option value="PENDING">Menunggu</option>
              <option value="RESOLVED">Selesai</option>
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              Ditangani oleh
            </label>
            <select
              value={bulkAssignee}
              onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                setBulkAssignee(e.target.value)
              }
              className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
            >
              <option value="">Tidak diubah</option>
              <option value="__none__">Tidak ditugaskan</option>
              {assignees.map((a) => (
                <option key={`${a.type}-${a.id}`} value={`${a.type}:${a.id}`}>
                  {a.type === "AI" ? `Agent AI - ${a.label}` : a.label}
                </option>
              ))}
            </select>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={bulkMarkRead}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                setBulkMarkRead(e.target.checked)
              }
              className="h-4 w-4 rounded border-slate-300"
            />
            Tandai sudah dibaca
          </label>
          {bulkEditError && (
            <p className="text-xs text-red-600">{bulkEditError}</p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setBulkEditOpen(false)}
              disabled={bulkSaving}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-[13px] font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={() => void submitBulkEdit()}
              disabled={bulkSaving || selectedIds.length === 0}
              className="rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
            >
              {bulkSaving ? "Menyimpan..." : "Simpan"}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
