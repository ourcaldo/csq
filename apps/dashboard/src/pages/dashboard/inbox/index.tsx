// CRM Inbox - the flagship dashboard view. Three panes: conversation list,
// chat panel, and contact details. Full-bleed inside the shell (flush mode).
// Owner/staff see all tenant conversations; selecting one opens the chat.
// Handoff (take over / release) and tag/status actions live in the details pane.
import { useEffect, useState } from "react";
import type { GetServerSideProps } from "next";
import { useRouter } from "next/router";
import { useSession } from "next-auth/react";
import { withAuth } from "@attcos/core/lib/auth";
import { apiSend, ApiError } from "@/lib/api-client";
import { useApi } from "@/hooks/use-api";
import { usePolledApi } from "@/hooks/use-polled-api";
import type { ListResult, Tag } from "@attcos/core/types/dashboard";
import type { ConversationListItem } from "@attcos/core/types/inbox";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { ConversationList } from "@/components/dashboard/inbox/conversation-list";
import type {
  BulkAssigneeOption,
  BulkEditChanges,
} from "@/components/dashboard/inbox/conversation-list";
import { ChatPanel } from "@/components/dashboard/inbox/chat-panel";
import { ContactDetails } from "@/components/dashboard/inbox/contact-details";
import { X } from "@phosphor-icons/react";
import { Dialog } from "@attcos/ui/components/ui/dialog";
import { Input } from "@attcos/ui/components/ui/input";
import { Label } from "@attcos/ui/components/ui/label";
import { Button } from "@attcos/ui/components/ui/button";

type Tab = "assigned" | "unassigned" | "resolved";

type GlobalFilters = {
  dateFrom: string;
  dateTo: string;
  channelId: string;
  roleId: string;
  assigneeUserId: string;
  assignedAgentId: string;
  tagId: string;
  stageId: string;
};

const EMPTY_FILTERS: GlobalFilters = {
  dateFrom: "",
  dateTo: "",
  channelId: "",
  roleId: "",
  assigneeUserId: "",
  assignedAgentId: "",
  tagId: "",
  stageId: "",
};

function isHumanAssigned(c: ConversationListItem): boolean {
  return !!c.assignee;
}

// Channel filter option shape (from /api/dashboard/channels).
type ChannelSummary = {
  id: string;
  label: string;
  provider: "CLOUD_API" | "BAILEYS";
  status: string;
  phoneNumber: string | null;
};

// Team member shape for the staff filter (from /api/dashboard/team).
type TeamMember = {
  id: string;
  email: string;
  name: string | null;
  isOwner: boolean;
  roleId?: string | null;
};

type RoleOption = { id: string; name: string };
type AgentOption = { id: string; name: string; status: string };
type PipelineStageOption = { id: string; name: string };

type InboxPageProps = {
  apiMediaBase: string;
};

export default function InboxPage({ apiMediaBase }: InboxPageProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const myUserId = session?.user?.id ?? null;
  // Assignment visibility (PRD 29): inbox.tugaskan holders see and work
  // every conversation; others only their own assigned ones.
  const isOwner =
    !!session?.user?.isOwner || !!session?.user?.permissions?.includes("inbox.tugaskan");
  const [tab, setTab] = useState<Tab>("assigned");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsHidden, setDetailsHidden] = useState(false);
  const [status, setStatus] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [filters, setFilters] = useState<GlobalFilters>(EMPTY_FILTERS);
  const [draftFilters, setDraftFilters] = useState<GlobalFilters>(EMPTY_FILTERS);
  const [filtersModalOpen, setFiltersModalOpen] = useState(false);
  // Chat Baru (+) button state.
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatPhone, setNewChatPhone] = useState("");
  const [newChatName, setNewChatName] = useState("");
  const [newChatBusy, setNewChatBusy] = useState(false);
  const [newChatError, setNewChatError] = useState<string | null>(null);

  // Allow deep-linking to a specific conversation via ?c=<id> (used by the
  // pipeline "Buka Chat" action and the notification bell). Only applied
  // once, on mount.
  useEffect(() => {
    const c = router.query.c;
    if (typeof c === "string" && c) {
      setSelectedId(c);
      // Deep links must mark the conversation read too - the in-list click
      // path does this via onSelect, this path bypassed it and the bell
      // badge stayed lit after opening from a notification.
      void apiSend(`/api/dashboard/inbox/conversations/${c}`, "POST")
        .then(() => {
          refresh();
          // PRD 30: clear this conversation from the bell feed.
          window.dispatchEvent(new Event("attcos-notifications-refresh"));
        })
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.query.c]);

  // Server-side filters come from the Global Filters modal and the Status
  // dropdown; tab, search, and unread stay client-side over the fetched page.
  const params = new URLSearchParams({ pageSize: "100" });
  if (status) params.set("status", status);
  if (filters.dateFrom) params.set("dateFrom", filters.dateFrom);
  if (filters.dateTo) params.set("dateTo", filters.dateTo);
  if (filters.channelId) params.set("channelId", filters.channelId);
  if (filters.roleId) params.set("roleId", filters.roleId);
  if (filters.assigneeUserId) params.set("assigneeUserId", filters.assigneeUserId);
  if (filters.assignedAgentId) params.set("assignedAgentId", filters.assignedAgentId);
  if (filters.tagId) params.set("tagId", filters.tagId);
  if (filters.stageId) params.set("stageId", filters.stageId);
  const conversationsUrl = `/api/dashboard/inbox/conversations?${params.toString()}`;
  const { data, loading, error, refresh } = usePolledApi<ListResult<ConversationListItem>>(
    conversationsUrl,
    8000
  );

  const { data: tagsData } = useApi<ListResult<Tag>>(`/api/dashboard/tags?pageSize=100`);
  const tags = tagsData?.items ?? [];

  const { data: teamData } = useApi<{ items: TeamMember[] }>(
    "/api/dashboard/team?pageSize=100"
  );
  const members = teamData?.items ?? [];

  const { data: rolesData } = useApi<{ items: RoleOption[] }>("/api/dashboard/roles");
  const roles = rolesData?.items ?? [];

  const { data: pipelineData } = useApi<{ stages: PipelineStageOption[] }>(
    "/api/dashboard/pipeline"
  );
  const stages = pipelineData?.stages ?? [];

  const { data: agentsData } = useApi<{ items: AgentOption[] }>("/api/dashboard/agents");
  const agents = agentsData?.items ?? [];

  const { data: channelsData } = useApi<{ items: ChannelSummary[] }>(
    "/api/dashboard/channels"
  );
  const channels = channelsData?.items ?? [];
  const bulkAssignees: BulkAssigneeOption[] = [
    ...agents.map((a): BulkAssigneeOption => ({ id: a.id, label: a.name, type: "AI" })),
    ...members.map((m): BulkAssigneeOption => ({
      id: m.id,
      label: m.name ?? m.email,
      type: "USER",
    })),
  ];

  const all = data?.items ?? [];
  const tabScoped = all.filter((c) => {
    if (tab === "resolved") return c.status === "RESOLVED";
    if (c.status === "RESOLVED") return false;
    if (tab === "assigned") {
      if (!isHumanAssigned(c)) return false;
      if (!isOwner && c.assignee?.id !== myUserId) return false;
    }
    if (tab === "unassigned" && isHumanAssigned(c)) return false;
    return true;
  });
  const filtered = tabScoped.filter((c) => {
    if (unreadOnly && c.unreadCount === 0) return false;
    if (search) {
      const q = search.toLowerCase();
      return (
        c.customerPhone.toLowerCase().includes(q) ||
        (c.contact?.name ?? "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const assignedCount = all.filter(
    (c) =>
      c.status !== "RESOLVED" &&
      isHumanAssigned(c) &&
      (isOwner || c.assignee?.id === myUserId)
  ).length;
  const totals = {
    assigned: assignedCount,
    unassigned: all.filter((c) => c.status !== "RESOLVED" && !isHumanAssigned(c)).length,
    resolved: all.filter((c) => c.status === "RESOLVED").length,
  };
  const filtersActive = Object.values(filters).some((v) => v !== "");

  const selected = selectedId ? all.find((c) => c.id === selectedId) ?? null : null;

  function onSelect(id: string) {
    setSelectedId(id);
    setDetailsOpen(false);
    // Opening a chat marks it read for this user (clears the unread badge).
    void apiSend(`/api/dashboard/inbox/conversations/${id}`, "POST").then(
      () => {
        refresh();
        // PRD 30: clear this conversation from the bell feed.
        window.dispatchEvent(new Event("attcos-notifications-refresh"));
      }
    );
  }

  // Refresh conversation metadata after a details-pane mutation.
  function onConversationChanged() {
    void refresh();
  }

  function openFiltersModal() {
    setDraftFilters(filters);
    setFiltersModalOpen(true);
  }

  function applyFilters() {
    setFilters(draftFilters);
    setFiltersModalOpen(false);
  }

  function resetFilters() {
    setDraftFilters(EMPTY_FILTERS);
    setFilters(EMPTY_FILTERS);
    setStatus("");
    setUnreadOnly(false);
  }

  async function markReadNow(ids: string[]) {
    await Promise.all(
      ids.map((id) =>
        apiSend(`/api/dashboard/inbox/conversations/${id}`, "POST").catch(() => undefined)
      )
    );
    refresh();
    window.dispatchEvent(new Event("attcos-notifications-refresh"));
  }

  async function applyBulkEdit(ids: string[], changes: BulkEditChanges) {
    await Promise.all(
      ids.map(async (id) => {
        const body: Record<string, unknown> = {};
        if (changes.status) body.status = changes.status;
        if (changes.assignee) {
          if (changes.assignee.type === "AI") {
            body.assignedAgentId = changes.assignee.id;
            body.assigneeUserId = null;
          } else if (changes.assignee.type === "USER") {
            body.assigneeUserId = changes.assignee.id;
            body.assignedAgentId = null;
          } else {
            body.assignedAgentId = null;
            body.assigneeUserId = null;
          }
        }
        if (Object.keys(body).length === 0) return;
        await apiSend(`/api/dashboard/inbox/conversations/${id}`, "PATCH", body);
      })
    );
    if (changes.markRead) await markReadNow(ids);
    refresh();
  }

  function openNewChat() {
    setNewChatPhone("");
    setNewChatName("");
    setNewChatError(null);
    setNewChatOpen(true);
  }

  async function submitNewChat() {
    if (!newChatPhone.trim()) {
      setNewChatError("Nomor WhatsApp wajib diisi.");
      return;
    }
    setNewChatBusy(true);
    setNewChatError(null);
    try {
      const res = await apiSend<{ conversationId: string; created: boolean }>(
        "/api/dashboard/inbox/conversations",
        "POST",
        {
          phone: newChatPhone.trim(),
          ...(newChatName.trim() ? { name: newChatName.trim() } : {}),
        }
      );
      setNewChatOpen(false);
      // Reset the list filters so the new chat is visible, then open it.
      setStatus("");
      setUnreadOnly(false);
      setFilters(EMPTY_FILTERS);
      setSearch("");
      void refresh();
      setSelectedId(res.conversationId);
      setDetailsOpen(false);
    } catch (err) {
      setNewChatError(err instanceof ApiError ? err.message : "Gagal memulai percakapan.");
    } finally {
      setNewChatBusy(false);
    }
  }

  return (
    <DashboardShell title="Percakapan" flush>
      <div className="flex min-h-0 flex-1">
        <ConversationList
          items={filtered}
          loading={loading}
          error={error}
          tab={tab}
          onTabChange={setTab}
          search={search}
          onSearchChange={setSearch}
          selectedId={selectedId}
          onSelect={onSelect}
          totals={totals}
          mobileHidden={!!selectedId}
          onOpenFilters={openFiltersModal}
          filtersActive={filtersActive}
          onNewChat={openNewChat}
          status={status}
          onStatusChange={setStatus}
          unreadOnly={unreadOnly}
          onToggleUnread={() => setUnreadOnly((v) => !v)}
          assignees={bulkAssignees}
          onBulkEdit={applyBulkEdit}
        />

        {selected ? (
          <ChatPanel
            conversationId={selected.id}
            customerName={selected.contact?.name ?? selected.customerPhoneDisplay}
            customerPhone={selected.customerPhoneDisplay}
            channelLabel={selected.channel.label || null}
            channelNumber={selected.channel.phoneNumber}
            avatarUrl={selected.avatarUrl}
            conversationChannelId={selected.channelId}
            replyChannelOverride={selected.replyChannelId}
            channels={channels}
            aiActive={!selected.assignee && !!selected.assignedAgent}
            humanTakenOver={!!selected.assignee}
            mediaBase={apiMediaBase}
            onBack={() => {
              setSelectedId(null);
              setDetailsOpen(false);
            }}
            onOpenDetails={() => setDetailsOpen(true)}
            onRead={() => void refresh()}
          />
        ) : (
          <div className="hidden flex-1 flex-col items-center justify-center bg-slate-50 text-center lg:flex">
            <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 text-slate-400">
              {/* chat icon placeholder */}
              <span className="text-2xl">💬</span>
            </div>
            <p className="text-sm font-semibold text-slate-900">Pilih percakapan</p>
            <p className="mt-1 text-sm text-slate-500">
              Pilih percakapan di sebelah kiri untuk mulai membalas pelanggan.
            </p>
          </div>
        )}

        {selected && (
          <ContactDetails
            conversation={selected}
            onChanged={onConversationChanged}
            mobileOpen={detailsOpen}
            onCloseMobile={() => setDetailsOpen(false)}
            hidden={detailsHidden}
            onToggleHide={() => setDetailsHidden((v) => !v)}
          />
        )}
      </div>

      {/* Chat Baru (the + button, owner request 2026-11-18). */}
      <Dialog
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        title="Mulai Percakapan Baru"
        description="Masukkan nomor WhatsApp pelanggan. Percakapan yang sudah ada akan dibuka kembali, bukan diduplikasi."
      >
        <div className="space-y-3.5">
          <div>
            <Label htmlFor="new-chat-phone">Nomor WhatsApp</Label>
            <Input
              id="new-chat-phone"
              value={newChatPhone}
              onChange={(e) => setNewChatPhone(e.target.value)}
              placeholder="Contoh: 081234567890"
              autoFocus
            />
          </div>
          <div>
            <Label htmlFor="new-chat-name">Nama Pelanggan (opsional)</Label>
            <Input
              id="new-chat-name"
              value={newChatName}
              onChange={(e) => setNewChatName(e.target.value)}
              placeholder="Contoh: Budi Santoso"
            />
          </div>
          {newChatError && <p className="text-sm text-red-600">{newChatError}</p>}
          <p className="text-xs text-slate-500">
            Catatan: di saluran Resmi (Cloud API), pesan hanya bisa dikirim
            jika pelanggan baru saja mengirim pesan (jendela 24 jam).
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setNewChatOpen(false)}>
              Batal
            </Button>
            <Button
              onClick={() => void submitNewChat()}
              disabled={newChatBusy}
              className="bg-green-600 hover:bg-green-700"
            >
              {newChatBusy ? "Memuat…" : "Buka Chat"}
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Global Filters modal. */}
      {filtersModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={() => setFiltersModalOpen(false)}
            aria-hidden
          />
          <div className="relative z-10 max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-[18px] font-bold text-slate-900">Filter Global</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Filter berlaku untuk semua tab percakapan.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFiltersModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                aria-label="Tutup filter"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Rentang Tanggal
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={draftFilters.dateFrom}
                    onChange={(e) =>
                      setDraftFilters((f) => ({ ...f, dateFrom: e.target.value }))
                    }
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 focus:border-slate-400 focus:outline-none"
                  />
                  <span className="text-xs text-slate-400">-</span>
                  <input
                    type="date"
                    value={draftFilters.dateTo}
                    onChange={(e) =>
                      setDraftFilters((f) => ({ ...f, dateTo: e.target.value }))
                    }
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 focus:border-slate-400 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Saluran
                </label>
                <select
                  value={draftFilters.channelId}
                  onChange={(e) =>
                    setDraftFilters((f) => ({ ...f, channelId: e.target.value }))
                  }
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
                >
                  <option value="">Pilih saluran</option>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label || (c.provider === "CLOUD_API" ? "Resmi" : "Pribadi")}
                      {c.phoneNumber ? ` (${c.phoneNumber})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Tim
                </label>
                <select
                  value={draftFilters.roleId}
                  onChange={(e) =>
                    setDraftFilters((f) => ({ ...f, roleId: e.target.value }))
                  }
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
                >
                  <option value="">Pilih tim</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Agent
                </label>
                <select
                  value={draftFilters.assigneeUserId}
                  onChange={(e) =>
                    setDraftFilters((f) => ({ ...f, assigneeUserId: e.target.value }))
                  }
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
                >
                  <option value="">Pilih agent</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name ?? m.email}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  AI Agent
                </label>
                <select
                  value={draftFilters.assignedAgentId}
                  onChange={(e) =>
                    setDraftFilters((f) => ({ ...f, assignedAgentId: e.target.value }))
                  }
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
                >
                  <option value="">Pilih AI agent</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Label
                </label>
                <select
                  value={draftFilters.tagId}
                  onChange={(e) =>
                    setDraftFilters((f) => ({ ...f, tagId: e.target.value }))
                  }
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
                >
                  <option value="">Pilih label</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                  Pipeline
                </label>
                <select
                  value={draftFilters.stageId}
                  onChange={(e) =>
                    setDraftFilters((f) => ({ ...f, stageId: e.target.value }))
                  }
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-slate-400 focus:outline-none"
                >
                  <option value="">Pilih status pipeline</option>
                  {stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={resetFilters}
                className="text-sm font-medium text-slate-500 transition hover:text-slate-800"
              >
                Reset
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFiltersModalOpen(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-[13px] font-medium text-slate-700 transition hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={applyFilters}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-blue-700"
                >
                  Terapkan
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </DashboardShell>
  );
}

export const getServerSideProps: GetServerSideProps = withAuth<Record<string, unknown>>(
  async (ctx) => {
    // Outbound campaign images live on the api service; the chat renders
    // them from its origin (same fallback pattern as the campaigns page).
    const apiBase = (process.env.API_URL ?? "").replace(/\/$/, "");
    const fallback = (
      process.env.NEXTAUTH_URL ?? `https://${ctx.req.headers.host}`
    ).replace(/\/$/, "");
    return { props: { apiMediaBase: apiBase || fallback } };
  }
);
