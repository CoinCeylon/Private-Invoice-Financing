-- Bind each purchase order to the supplier it was placed with. Existing orders keep NULL and are never matched
-- to an invoice, so one supplier cannot read another supplier's orders and receipts by guessing a reference.
ALTER TABLE "purchase_orders" ADD COLUMN "supplier_id" TEXT;

-- CreateIndex
CREATE INDEX "purchase_orders_supplier_id_idx" ON "purchase_orders"("supplier_id");

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
