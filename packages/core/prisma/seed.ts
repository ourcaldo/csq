import { randomUUID } from "crypto";
import prisma from "../src/lib/db";
import { hashPassword } from "../src/lib/password";
import { upsertEmbedding } from "../src/lib/vector";
import { embed, isEmbeddingsConfigured } from "../src/services/embeddings";
import { AKSES_PENUH_KEYS, ADMIN_CHAT_KEYS } from "../src/lib/permissions-catalog";

// Demo tenant: Toko Kopi Nusantara (PRD §21). Run with `npm run prisma:seed`.
// Idempotent-ish: upserts by unique keys (tenant slug, user email, inventory
// productId) and findFirst-or-create for products/knowledge. (tenantId, sku)
// is unique as of M13; the seed SKUs below are distinct so re-seeding is safe.

// Seed the demo tenant, owner, products, knowledge, agent + capabilities, and
// a WhatsApp channel. Exported so prisma/reset-demo.ts can reuse it after
// wiping the demo tenant.
export async function seedDemo(): Promise<void> {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "true") {
    throw new Error(
      "Demo seed refused in production. Set ALLOW_DEMO_SEED=true and DEMO_OWNER_PASSWORD for a preview tenant."
    );
  }
  const demoPassword = process.env.DEMO_OWNER_PASSWORD;
  if (!demoPassword || demoPassword.length < 8) {
    throw new Error("DEMO_OWNER_PASSWORD (minimum 8 characters) is required to seed the demo tenant.");
  }
  // COR-7 (PRD 16): the Basic catalog row, seeded/upserted so a fresh
  // database is reproducible (PRD 14's tier table).
  await prisma.plan.upsert({
    where: { name: "Basic" },
    update: {},
    create: {
      name: "Basic",
      priceIdr: 500000,
      aiCreditsPerMonth: 15000,
      mauLimit: null,
      staffLimit: 1,
      channelLimit: 1,
      features: [],
    },
  });

  const tenant = await prisma.tenant.upsert({
    where: { slug: "toko-kopi-nusantara" },
    update: {},
    create: {
      name: "Toko Kopi Nusantara",
      slug: "toko-kopi-nusantara",
      webhookVerifyToken: "attcos-demo-seed-token-do-not-use-in-prod",
    },
  });

  const passwordHash = await hashPassword(demoPassword);
  // PRD 29: isOwner replaces the old role enum; the two system roles are
  // seeded per tenant (mirrors provision-tenant.ts / migration).
  const aksesPenuh = await prisma.role.upsert({
    where: { tenantId_name: { tenantId: tenant.id, name: "Akses Penuh" } },
    update: {},
    create: {
      tenantId: tenant.id,
      name: "Akses Penuh",
      description: "Semua akses kecuali khusus pemilik.",
      isSystem: true,
      permissions: [...AKSES_PENUH_KEYS],
    },
  });
  await prisma.role.upsert({
    where: { tenantId_name: { tenantId: tenant.id, name: "Admin Chat" } },
    update: {},
    create: {
      tenantId: tenant.id,
      name: "Admin Chat",
      description:
        "Operator chat: aksi penuh di percakapan, kontak, pipeline, tiket, dan template.",
      isSystem: true,
      permissions: [...ADMIN_CHAT_KEYS],
    },
  });
  await prisma.user.upsert({
    where: { email: "admin@tokokopi.id" },
    update: {},
    create: {
      email: "admin@tokokopi.id",
      name: "Owner Toko Kopi",
      passwordHash,
      isOwner: true,
      tenantId: tenant.id,
      mustChangePassword: true,
      passwordChangedAt: new Date(),
    },
  });
  void aksesPenuh;

  // PRD 32: demo categories so the seeded catalog shows grouping.
  const ensureCategory = async (name: string): Promise<string> => {
    const existing = await prisma.productCategory.findFirst({
      where: { tenantId: tenant.id, name },
    });
    if (existing) return existing.id;
    const created = await prisma.productCategory.create({
      data: { tenantId: tenant.id, name },
    });
    return created.id;
  };
  const catBiji = await ensureCategory("Biji Kopi");
  const catPerlengkapan = await ensureCategory("Perlengkapan");

  const products = [
    { name: "Kopi Arabica 250g", sku: "ARAB-250", price: 85000, stock: 12, categoryId: catBiji },
    { name: "Kopi Robusta 250g", sku: "ROB-250", price: 65000, stock: 8, categoryId: catBiji },
    { name: "Kopi Liberica 200g", sku: "LIB-200", price: 75000, stock: 5, categoryId: catPerlengkapan },
  ];

  for (const p of products) {
    const product =
      (await prisma.product.findFirst({
        where: { tenantId: tenant.id, sku: p.sku },
      })) ??
      (await prisma.product.create({
        data: { tenantId: tenant.id, name: p.name, sku: p.sku, price: p.price, categoryId: p.categoryId },
      }));

    await prisma.inventory.upsert({
      where: { productId: product.id },
      update: { quantity: p.stock, source: "MANUAL" },
      create: {
        tenantId: tenant.id,
        productId: product.id,
        quantity: p.stock,
        source: "MANUAL",
      },
    });
  }

  const faqs = [
    {
      title: "Apakah bisa pesan dalam jumlah grosir?",
      content:
        "Ya, Kak. Kami menerima pesanan grosir dengan minimal 10 pcs. Silakan hubungi kami untuk harga khusus.",
    },
    {
      title: "Berapa lama pengiriman?",
      content:
        "Pengiriman within Jabodetabek 1-2 hari kerja, luar Jabodetabek 3-5 hari kerja.",
    },
  ];

  for (const f of faqs) {
    await ensureKnowledge(tenant.id, "FAQ", f.title, f.content);
  }

  await ensureKnowledge(
    tenant.id,
    "POLICY",
    "Kebijakan Pengiriman",
    "Pesanan diproses pada hari kerja sebelum pukul 15.00 WIB. Pengiriman menggunakan ekspedisi pilihan pelanggan. Biaya pengiriman ditanggung pelanggan kecuali ada promo gratis ongkir."
  );
  await ensureKnowledge(
    tenant.id,
    "POLICY",
    "Kebijakan Retur",
    "Barang dapat ditukar jika rusak atau cacat produksi dalam 3 hari setelah diterima, dengan melampirkan foto dan bukti pembelian. Pengembalian dana dilakukan setelah verifikasi."
  );

  // ── Demo Customer Service Agent + capabilities + WhatsApp channel ──
  const agent =
    (await prisma.agent.findFirst({
      where: { tenantId: tenant.id, name: "Kopi Nusantara CS" },
    })) ??
    (await prisma.agent.create({
      data: {
        tenantId: tenant.id,
        name: "Kopi Nusantara CS",
        type: "CUSTOMER_SERVICE",
        // FEA-10 (PRD 16): the demo agent deploys ready (plan 09 9A.2).
        status: "ACTIVE",
        instructions:
          "Kamu adalah customer service Toko Kopi Nusantara. Jawab dengan ramah dalam Bahasa Indonesia. " +
          "Bantu pelanggan mencari produk, cek stok, dan membuat pesanan. JANGAN pernah mengubah harga " +
          "tanpa persetujuan owner - perubahan harga selalu butuh approval.",
      },
    }));

  // Explicit capabilities (deterministic for the demo). Reads and
  // customer.update (customer-volunteered identity) + conversation.handoff
  // (customer-requested human escalation) are allowed/no-approval. Orders are
  // enabled for the demo: order.create autonomous (allowed/no-approval),
  // order.cancel approval-gated (cancels restore stock + should be confirmed).
  // FEA-10 (PRD 16): product/inventory writes are ON but approval-gated
  // (plan 09's matrix) - the demo's safety moment stays intact: a customer
  // asking for a price change still hits the approval queue.
  const capabilities: Array<{ tool: string; allowed: boolean; requiresApproval: boolean }> = [
    { tool: "product.read", allowed: true, requiresApproval: false },
    { tool: "product.search", allowed: true, requiresApproval: false },
    { tool: "product.update", allowed: true, requiresApproval: true },
    { tool: "inventory.read", allowed: true, requiresApproval: false },
    { tool: "inventory.update", allowed: true, requiresApproval: true },
    { tool: "order.read", allowed: true, requiresApproval: false },
    { tool: "order.create", allowed: true, requiresApproval: false },
    { tool: "order.cancel", allowed: true, requiresApproval: true },
    { tool: "customer.read", allowed: true, requiresApproval: false },
    { tool: "customer.update", allowed: true, requiresApproval: false },
    { tool: "knowledge.search", allowed: true, requiresApproval: false },
    { tool: "conversation.handoff", allowed: true, requiresApproval: false },
  ];
  for (const cap of capabilities) {
    await prisma.agentCapability.upsert({
      where: { agentId_tool: { agentId: agent.id, tool: cap.tool } },
      update: { allowed: cap.allowed, requiresApproval: cap.requiresApproval },
      create: {
        tenantId: tenant.id,
        agentId: agent.id,
        tool: cap.tool,
        allowed: cap.allowed,
        requiresApproval: cap.requiresApproval,
      },
    });
  }

  // Default sales pipeline for the demo tenant. Real tenants get this template
  // lazily on first Pipeline-page open (see lib/pipeline.ts). Mapped onto the
  // existing order flow: Pesanan ↔ order.create, Menang ↔ confirmed order.
  const existingPipeline = await prisma.pipeline.findFirst({
    where: { tenantId: tenant.id },
  });
  if (!existingPipeline) {
    await prisma.pipeline.create({
      data: {
        tenantId: tenant.id,
        name: "Pipeline Penjualan",
        stages: {
          create: [
            { tenantId: tenant.id, name: "Baru", order: 1, winProbability: 0.1, expectedDays: 3, kind: "OPENING" },
            { tenantId: tenant.id, name: "Tertarik", order: 2, winProbability: 0.25, expectedDays: 7, kind: "NORMAL" },
            { tenantId: tenant.id, name: "Penawaran", order: 3, winProbability: 0.5, expectedDays: 7, kind: "NORMAL" },
            { tenantId: tenant.id, name: "Pesanan", order: 4, winProbability: 0.75, expectedDays: 3, kind: "NORMAL" },
            { tenantId: tenant.id, name: "Menang", order: 5, winProbability: 1, kind: "WON" },
            { tenantId: tenant.id, name: "Kalah", order: 6, winProbability: 0, kind: "LOST" },
          ],
        },
      },
    });
  }

  // WhatsApp Cloud API channel (DISCONNECTED - owner fills real creds to demo).
  const existingChannel = await prisma.channel.findFirst({
    where: { tenantId: tenant.id, provider: "CLOUD_API" },
  });
  if (!existingChannel) {
    await prisma.channel.create({
      data: {
        tenantId: tenant.id,
        agentId: agent.id,
        type: "WHATSAPP",
        provider: "CLOUD_API",
        status: "DISCONNECTED",
        label: "WhatsApp Resmi",
        config: {
          phoneNumberId: "DEMO_PHONE_NUMBER_ID",
          token: "DEMO_TOKEN",
          // PRD 15 amendment (tenant-own-WABA): the tenant's own app secret
          // lives in config; the webhook verify token is Tenant.webhookVerifyToken.
          appSecret: "demo-app-secret",
          businessAccountId: "DEMO_BUSINESS_ACCOUNT_ID",
        },
      },
    });
  }

  console.log("Seeded demo tenant:", tenant.slug);
}

async function ensureKnowledge(
  tenantId: string,
  type: "FAQ" | "POLICY" | "BUSINESS_INFO",
  title: string,
  content: string
): Promise<void> {
  const existing = await prisma.knowledge.findFirst({
    where: { tenantId, type, title },
  });
  const id = existing?.id;
  if (existing) {
    await prisma.knowledge.update({ where: { id: existing.id }, data: { content } });
  } else {
    const created = await prisma.knowledge.create({
      data: { tenantId, type, title, content, groupId: randomUUID() },
    });
    await embedKnowledge(tenantId, created.id, title, content);
    return;
  }
  if (id) {
    await embedKnowledge(tenantId, id, title, content);
  }
}

// Best-effort embedding so seeded knowledge is semantically retrievable. If
// LLM_API_KEY is unset (e.g. seeding in an env without embeddings), skip
// with a warning - the row is already saved and retrieval degrades to keyword.
async function embedKnowledge(
  tenantId: string,
  knowledgeId: string,
  title: string,
  content: string
): Promise<void> {
  if (!isEmbeddingsConfigured()) {
    console.warn(`[seed] embeddings not configured - skipping "${title}"`);
    return;
  }
  try {
    const vec = await embed(`${title}\n${content}`);
    await upsertEmbedding("KnowledgeEmbedding", knowledgeId, tenantId, vec);
  } catch (err) {
    console.warn(`[seed] embedding upsert skipped for "${title}":`, err);
  }
}

async function main() {
  await seedDemo();
}

// Run only when executed directly (not when imported by reset-demo.ts).
if (require.main === module) {
  main()
    .then(() => prisma.$disconnect())
    .catch(async (err) => {
      console.error(err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
