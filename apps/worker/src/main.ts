// apps/worker entry point (PRD 23C, Phase 6). The customer-serving runtime:
// WhatsApp sockets, every cron tick, the outbox drain, and channel commands.
// The dashboard (apps/dashboard) is a pure UI + BFF now - its deploys can
// never restart these.
//
// No tsconfig of its own originally: tsx resolved @attcos/core/* through the
// ROOT tsconfig's paths, the same mechanism the scripts/self-check-* tools
// use. Audit 2026-11-29 M29 added apps/worker/tsconfig.json with the same
// paths so the root check:all gate can type-check this app too. DATABASE_URL
// points at the same Postgres as the dashboard.
import http from "http";
import prisma from "@attcos/core/lib/db";
import { startScheduler } from "@attcos/core/services/scheduler";
import {
  startChannelRuntime,
  stopChannelRuntime,
} from "@attcos/core/services/channel-runtime";
import { shutdownBaileysChannels } from "@attcos/core/services/baileys";
import { registerScenarioEngine } from "@attcos/core/lib/scenario-engine";

// Runtime heartbeat (PRD 09 alerting). The health listener proves the process
// is up; this lock proves the scheduler/channel runtime loop is still
// executing. The alert check fails when it expires.
// L13: the probe also fails (503) while the runtime is still booting and when
// the heartbeat loop stops refreshing (wedged loop, DB down). Kept in memory -
// no DB query per health check.
const HEARTBEAT_KEY = "worker-heartbeat";
const HEARTBEAT_TTL_MS = 90_000;
let runtimeReady = false;
let lastHeartbeatAt = 0;

// Health listener: Render health checks need a listening port, and
// "is the loop alive" is exactly the question it answers.
const port = Number(process.env.PORT ?? 10000);
const server = http.createServer((_req, res) => {
  const healthy =
    runtimeReady && Date.now() - lastHeartbeatAt < HEARTBEAT_TTL_MS;
  res.writeHead(healthy ? 200 : 503, { "Content-Type": "text/plain" });
  res.end(healthy ? "ok" : "unhealthy");
});
server.listen(port, () => {
  console.log(`[worker] health listener on ${port}`);
});

startScheduler();
startChannelRuntime();
// Scenario engine: Baileys inbound and agent tool calls run in THIS process,
// so event-bus triggers (ON_NEW_CONVERSATION, ON_HANDOFF, ...) must be
// subscribed here too or they are silently lost on own-number channels.
registerScenarioEngine();
runtimeReady = true;
console.log("[worker] runtime up: scheduler + channel commands + outbox drain");

async function heartbeat(): Promise<void> {
  const lockedUntil = new Date(Date.now() + HEARTBEAT_TTL_MS);
  try {
    await prisma.systemLock.upsert({
      where: { key: HEARTBEAT_KEY },
      create: { key: HEARTBEAT_KEY, token: "worker", lockedUntil },
      update: { lockedUntil },
    });
    lastHeartbeatAt = Date.now();
  } catch (err) {
    console.error("[worker] heartbeat failed:", err);
  }
}
void heartbeat();
const heartbeatTimer = setInterval(() => void heartbeat(), 30_000);

// L13: an unhandled rejection is a wedged runtime - crash loudly with the
// reason on record so the platform restart replaces a zombie with a clean
// process instead of the zombie serving health 200s.
process.on("unhandledRejection", (reason: unknown) => {
  console.error("[worker] unhandled rejection - exiting:", reason);
  process.exit(1);
});

// Deploy replacement: the platform sends SIGTERM. End every socket WITHOUT
// logout so the saved creds stay valid - the next worker reconnects without
// a QR re-scan.
process.on("SIGTERM", () => {
  console.log("[worker] SIGTERM - shutting down");
  clearInterval(heartbeatTimer);
  stopChannelRuntime();
  void shutdownBaileysChannels()
    .catch(() => undefined)
    .finally(() => {
      server.close();
      process.exit(0);
    });
});
