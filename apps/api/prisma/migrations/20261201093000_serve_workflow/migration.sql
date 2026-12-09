-- Serve the full workflow: supplier invoice number and term, nullable due date until approval,
-- status history, line items for the approval check, payment arrival day, and plain-text tx ids.

-- The platform reference is the public id in URLs, so it is unique on its own.
DROP INDEX "invoices_buyer_id_reference_key";

-- AlterTable
ALTER TABLE "chain_events" ALTER COLUMN "tx_id" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "delivery_receipts" ADD COLUMN     "lines" JSONB;

-- AlterTable: existing rows get their term from the stored due date before the column becomes required.
ALTER TABLE "invoices" ADD COLUMN     "check_result" JSONB,
ADD COLUMN     "invoice_number" TEXT,
ADD COLUMN     "term_days" INTEGER,
ALTER COLUMN "due_date" DROP NOT NULL,
ALTER COLUMN "proof_tx_id" SET DATA TYPE TEXT;

UPDATE "invoices" SET "term_days" = GREATEST(1, "due_date" - CAST("created_at" AS DATE)) WHERE "term_days" IS NULL;

ALTER TABLE "invoices" ALTER COLUMN "term_days" SET NOT NULL;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "arrived_on" DATE;

-- AlterTable
ALTER TABLE "purchase_orders" ADD COLUMN     "line_items" JSONB;

-- CreateTable
CREATE TABLE "invoice_status_changes" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_status_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "invoice_status_changes_invoice_id_created_at_idx" ON "invoice_status_changes"("invoice_id", "created_at");

-- CreateIndex
CREATE INDEX "chain_events_invoice_id_idx" ON "chain_events"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_reference_key" ON "invoices"("reference");

-- CreateIndex
CREATE INDEX "invoices_buyer_id_idx" ON "invoices"("buyer_id");

-- AddForeignKey
ALTER TABLE "invoice_status_changes" ADD CONSTRAINT "invoice_status_changes_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
