import { z } from "zod";
import type { Prisma } from "@prisma/client";
import type { ToolDefinition, ToolResult } from "@attcos/core/types/tools";

// product.* tools. All reads are allowed by default; product.update is a write
// (denied + approval by default). Every query filters by tenantId - the agent
// never supplies tenantId, it comes from ToolContext (prompt-injection defense).

// PRD 32: the agent must see the product type, its category/level, and
// availability in the type's own vocabulary (stok / kuota / unlimited).
const productInclude = {
  category: { select: { name: true } },
  level: { select: { name: true } },
  inventory: { select: { quantity: true } },
} satisfies Prisma.ProductInclude;

type ProductRow = {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  price: Prisma.Decimal;
  type: "PHYSICAL" | "DIGITAL" | "DOWNLOADABLE" | "COURSE";
  deliveryInfo: string | null;
  durationValue: number | null;
  durationUnit: "MINGGU" | "BULAN" | "TAHUN" | null;
  category: { name: string } | null;
  level: { name: string } | null;
  inventory: { quantity: number } | null;
};

type SerializedProduct = {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  price: string;
  type: ProductRow["type"];
  category: string | null;
  level: string | null;
  deliveryInfo: string | null;
  duration: string | null;
  availability: string;
};

const UNIT_LABEL: Record<string, string> = {
  MINGGU: "minggu",
  BULAN: "bulan",
  TAHUN: "tahun",
};

function serializeProduct(p: ProductRow): SerializedProduct {
  const tracked = p.type === "PHYSICAL" || p.type === "COURSE";
  const quantityLabel = p.type === "COURSE" ? "kuota" : "stok";
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    sku: p.sku,
    price: p.price.toString(),
    type: p.type,
    category: p.category?.name ?? null,
    level: p.level?.name ?? null,
    deliveryInfo: p.deliveryInfo,
    duration:
      p.durationValue !== null && p.durationUnit !== null
        ? `${p.durationValue} ${UNIT_LABEL[p.durationUnit]}`
        : null,
    availability: tracked
      ? `${quantityLabel} ${p.inventory?.quantity ?? 0}`
      : "tersedia tanpa batas",
  };
}

const productReadSchema = z
  .object({
    productId: z.string().uuid().optional(),
    name: z.string().min(1).optional(),
  })
  .refine((v) => v.productId || v.name, {
    message: "productId or name is required",
  });
type ProductReadParams = z.infer<typeof productReadSchema>;

const productRead: ToolDefinition<ProductReadParams> = {
  name: "product.read",
  description: "Get a product by its ID or exact name.",
  category: "product",
  parameters: productReadSchema,
  defaultPermission: { allowed: true, requiresApproval: false },
  async handler(ctx): Promise<ToolResult> {
    const p = ctx.params;
    const product = await ctx.prisma.product.findFirst({
      where: { tenantId: ctx.tenantId, id: p.productId, name: p.name },
      include: productInclude,
    });
    if (!product) {
      return { success: false, error: "Product not found", errorCode: "NOT_FOUND" };
    }
    await ctx.audit({
      action: "product.read",
      entityType: "product",
      entityId: product.id,
    });
    return { success: true, data: serializeProduct(product) };
  },
};

const productSearchSchema = z.object({
  query: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
type ProductSearchParams = z.infer<typeof productSearchSchema>;

const productSearch: ToolDefinition<ProductSearchParams> = {
  name: "product.search",
  description: "Search products by name (case-insensitive substring).",
  category: "product",
  parameters: productSearchSchema,
  defaultPermission: { allowed: true, requiresApproval: false },
  async handler(ctx): Promise<ToolResult> {
    const p = ctx.params;
    const products = await ctx.prisma.product.findMany({
      where: {
        tenantId: ctx.tenantId,
        name: p.query
          ? { contains: p.query, mode: "insensitive" }
          : undefined,
      },
      take: p.limit ?? 20,
      orderBy: { name: "asc" },
      include: productInclude,
    });
    await ctx.audit({
      action: "product.search",
      entityType: "product",
      entityId: p.query ?? "",
    });
    return { success: true, data: products.map(serializeProduct) };
  },
};

const productUpdateSchema = z.object({
  productId: z.string().uuid(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  sku: z.string().optional(),
  // Decimal as string to preserve precision (Prisma accepts string for Decimal).
  price: z.string().optional(),
});
type ProductUpdateParams = z.infer<typeof productUpdateSchema>;

const productUpdate: ToolDefinition<ProductUpdateParams> = {
  name: "product.update",
  description: "Update a product's name, description, sku, or price.",
  category: "product",
  parameters: productUpdateSchema,
  defaultPermission: { allowed: false, requiresApproval: true },
  async handler(ctx): Promise<ToolResult> {
    const p = ctx.params;
    const before = await ctx.prisma.product.findFirst({
      where: { tenantId: ctx.tenantId, id: p.productId },
      include: productInclude,
    });
    if (!before) {
      return { success: false, error: "Product not found", errorCode: "NOT_FOUND" };
    }

    const data: Prisma.ProductUpdateInput = {};
    if (p.name !== undefined) data.name = p.name;
    if (p.description !== undefined) data.description = p.description;
    if (p.sku !== undefined) data.sku = p.sku;
    if (p.price !== undefined) data.price = p.price;

    // G9: tenant-gate the mutation via updateMany + count assert (Product has
    // no compound unique on id, only the PK), then re-read for the audit diff.
    const updateResult = await ctx.prisma.product.updateMany({
      where: { id: p.productId, tenantId: ctx.tenantId },
      data,
    });
    if (updateResult.count !== 1) {
      return { success: false, error: "Product not found", errorCode: "NOT_FOUND" };
    }
    const after = await ctx.prisma.product.findFirstOrThrow({
      where: { id: p.productId, tenantId: ctx.tenantId },
      include: productInclude,
    });
    await ctx.audit({
      action: "product.update",
      entityType: "product",
      entityId: after.id,
      beforeValue: serializeProduct(before),
      afterValue: serializeProduct(after),
    });
    return { success: true, data: serializeProduct(after) };
  },
  // Snapshot current + projected state for the approval queue (without executing).
  async describeChange(params, { tenantId, prisma }): Promise<{
    proposedBefore: Prisma.InputJsonValue;
    proposedAfter: Prisma.InputJsonValue;
  }> {
    const before = await prisma.product.findFirst({
      where: { tenantId, id: params.productId },
      include: productInclude,
    });
    const proposedBefore: Prisma.InputJsonValue = before
      ? serializeProduct(before)
      : {};
    const proposedAfter: Prisma.InputJsonValue = {
      id: params.productId,
      name: params.name ?? before?.name ?? "",
      description: params.description ?? before?.description ?? null,
      sku: params.sku ?? before?.sku ?? null,
      price: params.price ?? before?.price.toString() ?? "",
    };
    return { proposedBefore, proposedAfter };
  },
};

export const productTools: ToolDefinition<any>[] = [
  productRead,
  productSearch,
  productUpdate,
];
