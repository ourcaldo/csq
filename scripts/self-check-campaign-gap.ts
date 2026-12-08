// Self-check: the campaign delivery loop must send-wait-send with the gap
// drawn fresh from [delaySeconds, delayMaxSeconds] every time, never batched.
// Uses a DISCONNECTED channel so rows FAIL fast without messaging anyone -
// the wall-clock transition times still prove the pacing. Cleans up after
// itself.
import prisma from "../packages/core/src/lib/db";
import { processCampaigns } from "../packages/core/src/lib/campaign-engine";

// Cleanup any leftovers from a previous failed check run first.
await prisma.campaign.deleteMany({ where: { name: "SELF-CHECK JEDA (hapus)" } });
await prisma.contact.deleteMany({
  where: { tenantId: { not: "" }, phone: { in: ["628000000771", "628000000772", "628000000773"] } },
});

const tenant = await prisma.tenant.findFirst({
  where: { name: { contains: "Toko Kopi" } },
  select: { id: true },
});
if (!tenant) throw new Error("tenant missing");
const channel = await prisma.channel.findFirst({
  where: { tenantId: tenant.id, provider: "BAILEYS", status: "DISCONNECTED" },
  select: { id: true },
});
if (!channel) throw new Error("disconnected channel missing");

const createdContacts = await prisma.contact.createMany({
  data: ["628000000771", "628000000772", "628000000773"].map((phone) => ({
    tenantId: tenant.id,
    phone,
    name: "Cek Jeda",
  })),
});
const contactRows = await prisma.contact.findMany({
  where: { tenantId: tenant.id, phone: { in: ["628000000771", "628000000772", "628000000773"] } },
  select: { id: true },
});
if (contactRows.length !== 3) throw new Error("contacts not created");

const campaign = await prisma.campaign.create({
  data: {
    tenantId: tenant.id,
    channelId: channel.id,
    name: "SELF-CHECK JEDA (hapus)",
    status: "DRAFT",
    audience: "MANUAL",
    contactIds: contactRows.map((c) => c.id),
    sendKind: "BODY",
    body: "cek jeda",
    scheduleKind: "ONCE",
    scheduleConfig: { startAt: new Date().toISOString() },
    delaySeconds: 10,
    delayMaxSeconds: 13,
  },
});

// Seed the run + rows directly: the fire path auto-pauses campaigns on a
// disconnected channel (correct), but the delivery loop must still be
// exercised - it is what we are testing. Rows fail fast (channel missing),
// and the wall-clock transitions prove the per-send gaps.
const run = await prisma.campaignRun.create({
  data: { tenantId: tenant.id, campaignId: campaign.id },
});
await prisma.campaignMessage.createMany({
  data: contactRows.map((c, i) => ({
    tenantId: tenant.id,
    runId: run.id,
    contactId: c.id,
    phone: ["628000000771", "628000000772", "628000000773"][i],
    scheduledFor: new Date(),
  })),
});

// Start the loop, then watch each row flip out of PENDING and record
// the wall-clock moment - the per-send gaps are what we assert on.
await processCampaigns();
const terminalAt = new Map<string, number>(); // rowId -> transition timestamp
const deadline = Date.now() + 120_000;
while (terminalAt.size < 3 && Date.now() < deadline) {
  const rows = await prisma.campaignMessage.findMany({
    where: { run: { campaignId: campaign.id } },
    select: { id: true, status: true },
  });
  for (const r of rows) {
    if (r.status !== "PENDING" && r.status !== "SENDING" && !terminalAt.has(r.id)) {
      terminalAt.set(r.id, Date.now());
    }
  }
  await new Promise((r) => setTimeout(r, 500));
}

const times = [...terminalAt.values()].sort((a, b) => a - b);
const gaps = times.length === 3 ? [times[1] - times[0], times[2] - times[1]] : [];
const statuses = await prisma.campaignMessage.findMany({
  where: { run: { campaignId: campaign.id } },
  select: { status: true },
});
const checks = {
  threeRows: terminalAt.size === 3,
  allFailedFast: statuses.length === 3 && statuses.every((s) => s.status === "FAILED"),
  gapsInRandomRange: gaps.every((g) => g >= 9_500 && g <= 14_500),
  gapsDrawnPerSend: gaps.length === 2 && Math.abs(gaps[0] - gaps[1]) >= 250,
  notBatched: gaps.every((g) => g >= 9_500),
};

// Cleanup: campaign cascades runs + rows.
await prisma.campaign.delete({ where: { id: campaign.id } });
await prisma.contact.deleteMany({
  where: { tenantId: tenant.id, phone: { in: ["628000000771", "628000000772", "628000000773"] } },
});
const leftover = await prisma.campaignMessage.count({ where: { run: { campaignId: campaign.id } } });

console.log(JSON.stringify({ gapsSec: gaps.map((g) => Math.round(g / 100) / 10), checks, leftover }));
process.exit(Object.values(checks).every(Boolean) && leftover === 0 ? 0 : 1);
