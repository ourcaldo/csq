// Client-side inbox entity types (serialized shapes from the inbox API routes).
// Prisma serializes DateTime → ISO string and enums → their string values.

export type ConversationStatus = "OPEN" | "PENDING" | "RESOLVED";
export type MessageDirection = "INBOUND" | "OUTBOUND";
export type MessageSenderType = "CUSTOMER" | "AGENT" | "HUMAN" | "API" | "SCENARIO" | "CAMPAIGN";

export type Tag = {
  id: string;
  name: string;
  color: string | null;
};

export type Agent = {
  id: string;
  name: string;
  status: "DRAFT" | "ACTIVE" | "PAUSED";
};

export type User = {
  id: string;
  name: string | null;
  email: string;
  isOwner: boolean;
};

export type Contact = {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  notes: string | null;
  source?: string | null;
  createdAt?: string;
  // Contact classification (feature plan 2026-11-01) - present on the shapes
  // returned by the conversations API, which includes the join rows.
  categories?: { categoryId: string; category: { id: string; name: string; color: string | null } }[];
  tags?: { tagId: string; tag: Tag }[];
};

export type ConversationTag = { tag: Tag };

export type StageKind = "OPENING" | "WON" | "LOST" | "NORMAL";

export type Stage = {
  id: string;
  name: string;
  order: number;
  winProbability: number | null;
  expectedDays: number | null;
  kind: StageKind;
};

export type ConversationListItem = {
  id: string;
  tenantId: string;
  channelId: string;
  // FEA-6 (PRD 16): channel provider for the Resmi/Pribadi badge in the list.
  // PRD 15 adds label + display number for the channel badge/filter.
  channel: {
    provider: "CLOUD_API" | "BAILEYS";
    label: string;
    phoneNumber: string | null;
  };
  customerPhone: string; // full JID (e.g. <lid>@lid) - used for sending
  customerPhoneDisplay: string; // real phone number for display (LID resolved)
  contactId: string | null;
  assignedAgentId: string | null;
  assigneeUserId: string | null;
  status: ConversationStatus;
  stage: Stage | null; // current pipeline stage (from Conversation.deal.stage)
  lastMessageAt: string | null;
  lastMessage: { body: string; senderType: string; kind: "TEXT" | "MEDIA" | "OTHER" } | null;
  // INBOUND messages after this user's last-read watermark (WhatsApp-style
  // unread badge); 0 when caught up.
  unreadCount: number;
  // PRD 27: contact WhatsApp profile photo (media service URL), null when
  // the contact has none stored - the UI falls back to initials.
  avatarUrl: string | null;
  // PRD 28 Part A: remembered reply-from override (composer selector).
  // null = follow the conversation's current channel (last inbound).
  replyChannelId: string | null;
  createdAt: string;
  updatedAt: string;
  contact: Contact | null;
  assignedAgent: Agent | null;
  assignee: User | null;
  tags: ConversationTag[];
};

export type MessageReplyPreview = {
  id: string;
  body: string;
  direction: MessageDirection;
  senderType: MessageSenderType;
  senderUserName: string | null;
  kind: "TEXT" | "MEDIA" | "OTHER";
  mediaId: string | null;
  filename: string | null;
};

export type Message = {
  id: string;
  conversationId: string;
  direction: MessageDirection;
  senderType: MessageSenderType;
  senderAgentId: string | null;
  senderUserId: string | null;
  // Display name of the human author (OWNER/STAFF) for internal notes and
  // human replies - name, else email, else null (AI/system rows). Joined
  // server-side; never client-supplied.
  senderUserName: string | null;
  body: string;
  waMessageId: string | null;
  // How the inbound content arrived (D6). Non-text rows are stored for the
  // inbox but never trigger an agent turn; the body is a display placeholder
  // like "[image]".
  kind: "TEXT" | "MEDIA" | "OTHER";
  // Outbound media reference (campaign image sends). When present the chat
  // renders the actual image from the api service's /api/media/[id].
  mediaId: string | null;
  // Document sends (PRD 24 amendment 2026-11-18): alongside mediaId for
  // documents - the chat renders a file card with this name.
  filename: string | null;
  // Quoted message this bubble replies to (null when not a reply).
  replyTo?: MessageReplyPreview | null;
  isInternal: boolean;
  createdAt: string;
  // Delivery receipt from Meta's async status webhook (outbound only).
  // FAILED carries Meta's error reason; null/SENT means accepted or delivered.
  deliveryStatus?: "SENT" | "FAILED" | null;
  deliveryError?: string | null;
};
