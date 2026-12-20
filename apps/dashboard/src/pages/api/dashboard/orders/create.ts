import type { NextApiRequest, NextApiResponse } from "next";
import { Decimal } from "@prisma/client/runtime/library";
import type { Prisma } from "@prisma/client";
import { getAuthSession, requirePermission } from "@attcos/core/lib/auth";
import prisma from "@attcos/core/lib/db";
import { withTenantContext, withTenantTransaction } from "@attcos/core/lib/tenant-context";
import { logHuman } from "@attcos/core/lib/audit";
import { HttpError, requireTenant, respondError } from "@attcos/core/lib/queries";
import { apiOk, type ApiResponse } from "@attcos/core/types/api";
import { orderCreateSchema } from "@attcos/core/types/order";

type CreatedOrder = Prisma.OrderGetPayload<{ include: { items: true } }>;

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse<CreatedOrder>>
) {
  const session = await getAuthSession(req, res);
  if (!session) return respondError(res, "UNAUTHORIZED", "Masuk diperlukan.");
  const tenantId = requireTenant(session);

  return withTenantContext(tenantId, async () => {
    if (req.method !== "POST") {
      return respondError(res, "VALIDATION_ERROR", "Metode tidak didukung.");
    }

    if (!requirePermission(session, "pesanan.kelola")) {
      return respondError(res, "PERMISSION_DENIED", "Hanya owner yang dapat membuat pesanan.");
    }

    const parsed = orderCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return respondError(res, "VALIDATION_ERROR", parsed.error.message);
    }
    const { items: inputItems, customerName, customerPhone } = parsed.data;

    try {
      const order = await withTenantTransaction(tenantId, async (tx) => {
        // Resolve every line item: product + price, tenant-scoped.
        const lines = await Promise.all(
          inputItems.map(async (item) => {
            const product = await tx.product.findUnique({
              where: { id: item.productId },
            });
            if (!product || product.tenantId !== tenantId) {
              throw new HttpError("NOT_FOUND", `Produk ${item.productId} tidak ditemukan.`);
            }
            const unitPrice = product.price; // Prisma.Decimal
            const subtotal = unitPrice.mul(item.quantity);
            return {
              productId: item.productId,
              name: product.name,
              quantity: item.quantity,
              unitPrice,
              subtotal,
            };
          })
        );

        const totalAmount = lines.reduce(
          (sum, line) => sum.plus(line.subtotal),
          new Decimal(0)
        );

        // Audit 2026-11-29 M14: one conditional decrement per line, not a
        // check-then-decrement pair - two concurrent orders for the last
        // unit must not both pass and drive stock negative.
        for (const line of lines) {
          const updated = await tx.inventory.updateMany({
            where: { productId: line.productId, quantity: { gte: line.quantity } },
            data: { quantity: { decrement: line.quantity }, source: "MANUAL" },
          });
          if (updated.count === 0) {
            throw new HttpError(
              "VALIDATION_ERROR",
              `Stok tidak cukup untuk ${line.name}.`
            );
          }
        }

        return tx.order.create({
          data: {
            tenantId,
            customerName,
            customerPhone,
            totalAmount,
            items: {
              create: lines.map((line) => ({
                tenantId,
                productId: line.productId,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                subtotal: line.subtotal,
              })),
            },
          },
          include: { items: true },
        });
      });

      await logHuman({
        tenantId,
        action: "order.create",
        entityType: "Order",
        entityId: order.id,
        afterValue: order,
      });
      return res.status(201).json(apiOk(order));
    } catch (err) {
      if (err instanceof HttpError) {
        return respondError(res, err.code, err.message);
      }
      return respondError(res, "INTERNAL_ERROR", "Gagal membuat pesanan.");
    }
  });
}
