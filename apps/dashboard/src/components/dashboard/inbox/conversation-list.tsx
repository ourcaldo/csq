// Left pane of the CRM inbox: All Chats header, search, global filter trigger,
// Assigned/Unassigned/Resolved tabs, status/unread controls, and the list.
// Presentational - the page owns the fetch and filter state.
import { memo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { WhatsAppText } from "@/components/dashboard/inbox/rich-text";
import {
  CheckCircle,
  Faders,
  ListChecks,
  MagnifyingGlass,
  Plus,
  WhatsappLogo,
} from "@phosphor-icons/react";
import { cn } from "@attcos/ui/lib/utils";
import type { ConversationListItem } from "@attcos/core/types/inbox";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";
import { EmptyState } from "@/components/dashboard/empty-state";

export type InboxTab = "assigned" | "unassigned" | "resolved";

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
  onMarkRead: (ids: string[]) => void;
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
  const resolved = c.status === "RESOLVED";
  const assigned = !!c.assignee;

  return (
    <button
      type="button"
      onClick={() => (selectMode ? onToggleSelect(c.id) : onSelect(c.id))}
      className={cn(
        "mx-3 mb-2 flex w-[calc(100%-1.5rem)] items-start gap-2.5 rounded-xl border p-3 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-colors",
        active && !selectMode
          ? "border-blue-200 bg-blue-50/70"
          : selected
            ? "border-blue-200 bg-blue-50/70"
            : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
      )}
    >
      {selectMode && (
        <span
          className={cn(
            "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border",
            selected
              ? "border-blue-600 bg-blue-600 text-white"
              : "border-slate-300 bg-white text-transparent"
          )}
        >
          <CheckCircle size={12} weight="fill" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h4 className="truncate text-[14px] font-semibold text-slate-900">{name}</h4>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className="text-[11.5px] tabular-nums text-slate-400">
              {timeLabel(c.lastMessageAt)}
            </span>
            {c.unreadCount > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-blue-600 px-1 text-[11px] font-semibold text-white">
                {c.unreadCount > 99 ? "99+" : c.unreadCount}
              </span>
            )}
          </div>
        </div>

        {c.lastMessage && (
          <p
            className={cn(
              "mt-1 truncate text-[12.5px]",
              c.unreadCount > 0 ? "font-medium text-slate-700" : "text-slate-500"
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
            {c.lastMessage.body ? (
              <WhatsAppText text={c.lastMessage.body} />
            ) : c.lastMessage.kind === "MEDIA" ? (
              "[Gambar]"
            ) : (
              ""
            )}
          </p>
        )}

        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-slate-500">
            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-green-500 text-white">
              <WhatsappLogo size={10} weight="fill" />
            </span>
            <span className="truncate">{channelLabel}</span>
          </span>
          {resolved ? (
            <span className="shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-600">
              Selesai
            </span>
          ) : assigned ? (
            <span className="shrink-0 rounded-md bg-blue-50 px-2 py-0.5 text-[10.5px] font-medium text-blue-700">
              Ditugaskan
            </span>
          ) : c.assignedAgent ? (
            <span className="shrink-0 rounded-md bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700">
              AI
            </span>
          ) : (
            <span className="shrink-0 rounded-md bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-700">
              Belum ditugaskan
            </span>
          )}
        </div>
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
  onMarkRead,
}: ConversationListProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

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
        mobileHidden ? "hidden w-[360px] lg:flex" : "w-full lg:w-[360px]"
      )}
    >
      <div className="border-b border-slate-100 px-4 pt-4">
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-bold tracking-tight text-slate-900">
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

        <div className="mt-3 grid grid-cols-3 items-end gap-1">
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
                  "flex min-w-0 items-center justify-center gap-1 rounded-t-lg border border-b-0 px-1.5 py-2 text-[12px] transition-colors",
                  active
                    ? "-mb-px border-slate-200 bg-white font-semibold text-slate-900"
                    : "border-transparent font-medium text-slate-500 hover:text-slate-800"
                )}
              >
                <span className="truncate">{item.label}</span>
                <span
                  className={cn(
                    "inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md px-1 text-[10.5px] font-semibold tabular-nums",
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

      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5">
        <button
          type="button"
          onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition",
            selectMode
              ? "border-blue-200 bg-blue-50 text-blue-700"
              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          )}
        >
          <ListChecks size={14} />
          {selectMode ? `Pilih (${selectedIds.length})` : "Pilih"}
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

        {selectMode && selectedIds.length > 0 && (
          <button
            type="button"
            onClick={() => {
              onMarkRead(selectedIds);
              exitSelectMode();
            }}
            className="inline-flex h-8 items-center rounded-lg bg-blue-600 px-2.5 text-[12px] font-semibold text-white hover:bg-blue-700"
          >
            Tandai dibaca
          </button>
        )}
      </div>

      <div className="scrollbar-slim min-h-0 flex-1 overflow-y-auto pt-2">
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
    </div>
  );
}
