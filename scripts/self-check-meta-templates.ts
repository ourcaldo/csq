import assert from "assert";
import { z } from "zod";
import {
  createCloudApiTemplate,
  deleteCloudApiTemplate,
  listCloudApiTemplates,
  updateCloudApiTemplate,
} from "@attcos/core/services/whatsapp";
import {
  createMetaTemplateInputSchema,
  extractTemplateBody,
  mergeSyncedMetaTemplates,
  replaceMetaTemplateBody,
  updateMetaTemplateInputSchema,
  type MessageTemplate,
} from "@attcos/core/lib/message-templates";
import {
  channelWabaId,
  findMetaTemplateForWaba,
  metaTemplateMatchesWaba,
} from "@attcos/core/lib/template-scope";
import type { CloudApiConfig } from "@attcos/core/types/whatsapp";

// Meta template sync self-check: pagination, field parsing, body extraction.
// Uses a stubbed fetch so no Meta credentials or network are needed:
//   npx tsx scripts/self-check-meta-templates.ts

const config: CloudApiConfig = { phoneNumberId: "123", token: "test-token" };
const requested: string[] = [];
const createdPayloadSchema = z.object({
  name: z.string(),
  language: z.string(),
  category: z.string(),
  components: z.array(z.object({ type: z.string(), text: z.string() })),
});
let createdPayload: z.infer<typeof createdPayloadSchema> | null = null;
let updatePayload: Record<string, unknown> | null = null;
let deleteRequest: { method: string; url: string } | null = null;
let failCreate = false;
let failUpdate = false;
let failDelete = false;
const originalFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  requested.push(url);
  if (init?.method === "DELETE") {
    deleteRequest = { method: init.method, url };
    if (failDelete) {
      return new Response(
        JSON.stringify({
          error: { message: "Cannot delete", error_user_msg: "Template tidak dapat dihapus" },
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (init?.method === "POST" && url.endsWith("/3003")) {
    updatePayload = z.record(z.unknown()).parse(JSON.parse(String(init.body)));
    if (failUpdate) {
      return new Response(
        JSON.stringify({
          error: { message: "Too many edits", error_user_msg: "Batas edit tercapai" },
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (init?.method === "POST") {
    const parsedBody = createdPayloadSchema.safeParse(JSON.parse(String(init.body)));
    createdPayload = parsedBody.success ? parsedBody.data : null;
    if (failCreate) {
      return new Response(
        JSON.stringify({
          error: { message: "Invalid parameter", error_user_msg: "Template sudah ada" },
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ id: "3003", status: "PENDING", category: "UTILITY" }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }
  const after = new URL(url).searchParams.get("after");
  const payload = after
    ? {
        data: [
          {
            id: "2002",
            name: "promo_juli",
            language: "id",
            status: "APPROVED",
            category: "MARKETING",
            components: [{ type: "BODY", text: "Promo {{1}} sampai {{2}}" }],
          },
        ],
      }
    : {
        data: [
          {
            id: "1001",
            name: "session_close_v1",
            language: "id",
            status: "APPROVED",
            category: "UTILITY",
            rejected_reason: "NONE",
            components: [{ type: "BODY", text: "Terima kasih sudah menghubungi kami." }],
          },
        ],
        paging: { next: "https://graph.facebook.com/next", cursors: { after: "c2" } },
      };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

try {
  const templates = await listCloudApiTemplates(config, "WABA_999");
  assert.strictEqual(templates.length, 2, "both pages should be fetched");
  assert.strictEqual(templates[0].name, "session_close_v1");
  assert.strictEqual(templates[1].name, "promo_juli");
  assert.strictEqual(requested.length, 2, "two pages requested");
  assert.ok(requested[0].includes("/WABA_999/message_templates"), "WABA id in path");
  assert.ok(requested[0].includes("components"), "components field requested");
  assert.ok(requested[1].includes("after=c2"), "second page uses cursor");
  assert.strictEqual(
    extractTemplateBody(templates[0].components),
    "Terima kasih sudah menghubungi kami."
  );
  assert.strictEqual(extractTemplateBody(templates[1].components), "Promo {{1}} sampai {{2}}");
  assert.strictEqual(extractTemplateBody([]), "");

  const existing: MessageTemplate[] = [
    {
      id: "00000000-0000-4000-8000-000000000001",
      key: "session_end",
      label: "Tutup",
      kind: "ATTCos",
      body: "Terima kasih",
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      key: "meta_1001",
      label: "Label Lama",
      kind: "META",
      body: "old body",
      metaName: "session_close_v1",
      metaLanguage: "id",
      metaTemplateId: "1001",
      metaWabaId: "WABA_999",
      metaStatus: "PENDING",
    },
    {
      id: "00000000-0000-4000-8000-000000000003",
      key: "meta_9999",
      label: "Stale",
      kind: "META",
      body: "stale",
      metaName: "old_tpl",
      metaLanguage: "id",
      metaTemplateId: "9999",
      metaWabaId: "WABA_999",
      metaStatus: "APPROVED",
    },
    {
      id: "00000000-0000-4000-8000-000000000004",
      key: "meta_8888",
      label: "Failed WABA",
      kind: "META",
      body: "keep me",
      metaName: "fail_tpl",
      metaLanguage: "id",
      metaTemplateId: "8888",
      metaWabaId: "WABA_FAIL",
      metaStatus: "APPROVED",
    },
  ];
  const merged = mergeSyncedMetaTemplates(
    existing,
    new Map([["WABA_999", templates]]),
    new Set(["WABA_FAIL"])
  );
  const attcos = merged.filter((t) => t.kind === "ATTCos");
  const meta = merged.filter((t) => t.kind === "META");
  assert.strictEqual(attcos.length, 1, "ATTCos quick message preserved");
  assert.strictEqual(meta.length, 3, "two synced + one failed-WABA entry");
  const updated = meta.find((t) => t.metaTemplateId === "1001");
  assert.ok(updated, "existing META matched by template id");
  assert.strictEqual(updated.id, "00000000-0000-4000-8000-000000000002", "id preserved");
  assert.strictEqual(updated.label, "Label Lama", "label preserved");
  assert.strictEqual(updated.metaStatus, "APPROVED", "status refreshed");
  assert.strictEqual(updated.metaRejectedReason, undefined, "NONE reason hidden");
  assert.strictEqual(updated.body, "Terima kasih sudah menghubungi kami.");
  const added = meta.find((t) => t.metaTemplateId === "2002");
  assert.ok(added, "new Meta template added");
  assert.strictEqual(added.key, "meta_2002");
  assert.ok(!meta.some((t) => t.metaTemplateId === "9999"), "stale template dropped");
  assert.ok(meta.some((t) => t.metaTemplateId === "8888"), "failed WABA entry preserved");

  // Two WABAs can each own a template with the same name/language; both rows
  // must survive sync with their own source WABA.
  const multiWaba = mergeSyncedMetaTemplates(
    [],
    new Map([
      [
        "WABA_A",
        [
          {
            id: "5001",
            name: "welcome",
            language: "id",
            status: "APPROVED",
            category: "UTILITY",
            components: [{ type: "BODY", text: "Halo A" }],
          },
        ],
      ],
      [
        "WABA_B",
        [
          {
            id: "5002",
            name: "welcome",
            language: "id",
            status: "PENDING",
            category: "UTILITY",
            components: [{ type: "BODY", text: "Halo B" }],
          },
        ],
      ],
    ])
  );
  assert.strictEqual(multiWaba.length, 2, "templates from both WABAs kept");
  assert.strictEqual(
    multiWaba.filter((t) => t.metaWabaId === "WABA_A").length,
    1,
    "WABA_A template kept"
  );
  assert.strictEqual(
    multiWaba.filter((t) => t.metaWabaId === "WABA_B").length,
    1,
    "WABA_B template kept"
  );
  assert.notStrictEqual(multiWaba[0].key, multiWaba[1].key, "keys stay unique across WABAs");

  const created = await createCloudApiTemplate(config, "WABA_999", {
    name: "konfirmasi_pesanan",
    language: "id",
    category: "UTILITY",
    body: "Pesanan Anda sudah diterima.",
  });
  assert.strictEqual(created.id, "3003");
  assert.strictEqual(created.status, "PENDING");
  assert.ok(createdPayload, "POST body sent");
  assert.strictEqual(createdPayload.name, "konfirmasi_pesanan");
  assert.strictEqual(createdPayload.language, "id");
  assert.deepStrictEqual(createdPayload.components, [
    { type: "BODY", text: "Pesanan Anda sudah diterima." },
  ]);
  assert.ok(
    requested.some((u) => u.endsWith("/WABA_999/message_templates")),
    "create posts to WABA message_templates"
  );

  failCreate = true;
  await assert.rejects(
    () =>
      createCloudApiTemplate(config, "WABA_999", {
        name: "konfirmasi_pesanan",
        language: "id",
        category: "UTILITY",
        body: "Pesanan Anda sudah diterima.",
      }),
    /Template sudah ada/,
    "Meta error_user_msg surfaced"
  );
  failCreate = false;

  const replacedComponents = replaceMetaTemplateBody(
    [
      { type: "HEADER", format: "TEXT", text: "Halo" },
      { type: "BODY", text: "Lama {{1}}", example: { body_text: [["x"]] } },
      { type: "FOOTER", text: "Penutup" },
    ],
    "Isi baru"
  );
  assert.deepStrictEqual(replacedComponents, [
    { type: "HEADER", format: "TEXT", text: "Halo" },
    { type: "BODY", text: "Isi baru" },
    { type: "FOOTER", text: "Penutup" },
  ]);
  assert.deepStrictEqual(replaceMetaTemplateBody([], "Isi baru"), [
    { type: "BODY", text: "Isi baru" },
  ]);

  await updateCloudApiTemplate(config, "3003", { components: replacedComponents });
  assert.ok(updatePayload, "update payload sent");
  assert.deepStrictEqual(
    updatePayload.components,
    replacedComponents,
    "update sends full component list"
  );
  assert.ok(
    requested.some((u) => u.endsWith("/3003")),
    "update posts to template id"
  );
  failUpdate = true;
  await assert.rejects(
    () => updateCloudApiTemplate(config, "3003", { components: replacedComponents }),
    /Batas edit tercapai/,
    "Meta update error_user_msg surfaced"
  );
  failUpdate = false;

  await deleteCloudApiTemplate(config, "WABA_999", { id: "3003", name: "konfirmasi_pesanan" });
  assert.ok(deleteRequest, "delete request sent");
  const deleteUrl = new URL(deleteRequest.url);
  assert.strictEqual(deleteRequest.method, "DELETE");
  assert.ok(deleteUrl.pathname.endsWith("/WABA_999/message_templates"), "delete hits WABA templates");
  assert.strictEqual(deleteUrl.searchParams.get("hsm_id"), "3003");
  assert.strictEqual(deleteUrl.searchParams.get("name"), "konfirmasi_pesanan");
  failDelete = true;
  await assert.rejects(
    () => deleteCloudApiTemplate(config, "WABA_999", { id: "3003", name: "konfirmasi_pesanan" }),
    /Template tidak dapat dihapus/,
    "Meta delete error_user_msg surfaced"
  );
  failDelete = false;

  assert.ok(
    updateMetaTemplateInputSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000002",
      body: "Isi baru",
    }).success,
    "valid Meta update input accepted"
  );
  assert.ok(
    !updateMetaTemplateInputSchema.safeParse({
      id: "not-a-uuid",
      body: "Isi baru",
    }).success,
    "invalid Meta update id rejected"
  );

  assert.ok(
    createMetaTemplateInputSchema.safeParse({
      name: "konfirmasi_pesanan",
      language: "id",
      category: "UTILITY",
      body: "Pesanan Anda sudah diterima.",
    }).success,
    "valid create input accepted"
  );
  assert.ok(
    createMetaTemplateInputSchema.safeParse({
      channelId: "00000000-0000-4000-8000-000000000001",
      name: "konfirmasi_pesanan",
      language: "id",
      category: "UTILITY",
      body: "Pesanan Anda sudah diterima.",
    }).success,
    "valid create input with target channel accepted"
  );
  assert.ok(
    !createMetaTemplateInputSchema.safeParse({
      channelId: "not-a-uuid",
      name: "konfirmasi_pesanan",
      language: "id",
      category: "UTILITY",
      body: "Pesanan Anda sudah diterima.",
    }).success,
    "invalid target channel rejected"
  );

  assert.strictEqual(
    channelWabaId({ wabaId: "WABA_1", config: { phoneNumberId: "1", token: "t" } }),
    "WABA_1",
    "channel column WABA wins"
  );
  assert.strictEqual(
    channelWabaId({
      wabaId: null,
      config: { phoneNumberId: "1", token: "t", businessAccountId: "WABA_2" },
    }),
    "WABA_2",
    "legacy config WABA fallback"
  );
  assert.ok(
    metaTemplateMatchesWaba({ kind: "META", metaWabaId: "WABA_1" }, "WABA_1"),
    "same-WABA template allowed"
  );
  assert.ok(
    !metaTemplateMatchesWaba({ kind: "META", metaWabaId: "WABA_1" }, "WABA_2"),
    "cross-WABA template rejected"
  );
  assert.ok(
    !metaTemplateMatchesWaba({ kind: "META", metaWabaId: "WABA_1" }, null),
    "missing channel WABA rejected"
  );
  assert.ok(
    metaTemplateMatchesWaba({ kind: "ATTCos" }, null),
    "internal quick message always allowed"
  );
  const duplicateNameTemplates: MessageTemplate[] = [
    {
      id: "00000000-0000-4000-8000-000000000011",
      key: "meta_5001",
      label: "welcome (id)",
      kind: "META",
      body: "Halo A",
      metaName: "welcome",
      metaLanguage: "id",
      metaWabaId: "WABA_A",
    },
    {
      id: "00000000-0000-4000-8000-000000000012",
      key: "meta_5002",
      label: "welcome (id)",
      kind: "META",
      body: "Halo B",
      metaName: "welcome",
      metaLanguage: "id",
      metaWabaId: "WABA_B",
    },
  ];
  assert.strictEqual(
    findMetaTemplateForWaba(duplicateNameTemplates, "welcome", "id", "WABA_B")?.key,
    "meta_5002",
    "lookup selects the template owned by the target WABA"
  );
  assert.strictEqual(
    findMetaTemplateForWaba(duplicateNameTemplates, "welcome", "id", "WABA_C"),
    undefined,
    "lookup rejects a WABA without that template"
  );
  assert.ok(
    !createMetaTemplateInputSchema.safeParse({
      name: "Nama Salah",
      language: "id",
      category: "UTILITY",
      body: "Isi",
    }).success,
    "invalid name rejected"
  );
  console.log("meta template sync self-check ok");
} finally {
  globalThis.fetch = originalFetch;
}
