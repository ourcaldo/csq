// Client-side types for the Ringkasan (executive report) endpoint
// GET /api/dashboard/overview. Mirrors the serialized response.

export type OverviewHandledBy = "all" | "ai" | "human";
export type OverviewProvider = "CLOUD_API" | "BAILEYS";
export type OverviewStatus = "OPEN" | "PENDING" | "RESOLVED";

export type OverviewChannel = {
  id: string;
  label: string;
  provider: OverviewProvider;
};

export type OverviewDailyPoint = {
  date: string;
  newConversations: number;
  returningConversations: number;
};

export type OverviewSourceItem = {
  channelId: string;
  label: string;
  provider: OverviewProvider;
  count: number;
};

export type OverviewLabelItem = {
  name: string;
  color: string | null;
  count: number;
};

export type OverviewMauPoint = {
  month: string;
  active: number;
};

export type OverviewStatusItem = {
  status: OverviewStatus;
  count: number;
};

export type OverviewConversationRow = {
  id: string;
  customerName: string | null;
  phone: string;
  channelLabel: string;
  provider: OverviewProvider;
  status: OverviewStatus;
  handler: string;
  messageCount: number;
  createdAt: string;
  lastMessageAt: string | null;
};

export type OverviewReport = {
  range: { from: string; to: string };
  channels: OverviewChannel[];
  totals: {
    conversations: number;
    newConversations: number;
    returningConversations: number;
    resolved: number;
    resolutionRate: number;
    labelCount: number;
  };
  daily: OverviewDailyPoint[];
  sources: OverviewSourceItem[];
  labels: OverviewLabelItem[];
  mau: OverviewMauPoint[];
  statuses: OverviewStatusItem[];
  performance: {
    messages: number;
    aiReplies: number;
    humanReplies: number;
    orders: number;
    orderValue: number;
  };
  recent: OverviewConversationRow[];
};
