import { z } from "zod";

// Cross-process contract for ChannelCommand.result (PRD 23C Phase 6).
// Written by the worker (services/channel-runtime.ts) as it executes a
// connect, read by the dashboard routes (connect/qr) as they poll. Both
// sides parse through this schema - never trust the Json column raw.
//
// PRD 34: `code` carries the phone-number pairing code while a CODE pairing
// is pending (null in QR mode). The request envelope below rides in the same
// column when the dashboard creates the command (there is no payload column);
// the worker reads it once and preserves it while writing progress.

export const channelCommandResultSchema = z.object({
  qr: z.string().nullable().optional(),
  code: z.string().nullable().optional(),
  open: z.boolean().optional(),
  closeCode: z.number().nullable().optional(),
});

export type ChannelCommandResult = z.infer<typeof channelCommandResultSchema>;

export const channelCommandRequestSchema = z.object({
  method: z.enum(["QR", "CODE"]).optional(),
  pairingNumber: z.string().optional(),
});

export type ChannelCommandRequest = z.infer<typeof channelCommandRequestSchema>;
