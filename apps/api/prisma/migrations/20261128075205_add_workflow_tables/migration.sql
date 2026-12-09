-- CreateEnum
CREATE TYPE "MemberRole" AS ENUM ('ADMIN', 'MEMBER');

-- CreateEnum
CREATE TYPE "DocumentKind" AS ENUM ('INVOICE', 'PURCHASE_ORDER', 'DELIVERY_RECEIPT', 'SLIP');

-- CreateEnum
CREATE TYPE "PaymentKind" AS ENUM ('ADVANCE', 'BUYER_PAYMENT', 'BALANCE');

-- CreateEnum
CREATE TYPE "ChainNetwork" AS ENUM ('CARDANO', 'MIDNIGHT');

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "cardano_utxo_ref" TEXT,
ADD COLUMN     "commitment" CHAR(64),
ADD COLUMN     "document_hash" CHAR(64),
ADD COLUMN     "invoice_key" CHAR(64),
ADD COLUMN     "proof_stage" TEXT,
ADD COLUMN     "proof_threshold_id" TEXT,
ADD COLUMN     "proof_tx_id" CHAR(64),
ADD COLUMN     "purchase_order_id" TEXT,
ADD COLUMN     "registry_state" TEXT,
ADD COLUMN     "salt" CHAR(64),
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "role" "MemberRole" NOT NULL DEFAULT 'MEMBER',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "content" BYTEA NOT NULL,
    "extraction" JSONB,
    "low_confidence" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "uploaded_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_versions" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "invoice_number" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "due_date" DATE NOT NULL,
    "document_hash" CHAR(64) NOT NULL,
    "salt" CHAR(64),
    "commitment" CHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listings" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "selected_offer_id" TEXT,
    "listed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "selected_at" TIMESTAMP(3),

    CONSTRAINT "listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offers" (
    "id" TEXT NOT NULL,
    "listing_id" TEXT NOT NULL,
    "lender_id" TEXT NOT NULL,
    "advance_bps" INTEGER NOT NULL,
    "fee_bps" INTEGER NOT NULL,
    "recourse_bps" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" TEXT NOT NULL,
    "buyer_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "issued_on" DATE NOT NULL,
    "document_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_receipts" (
    "id" TEXT NOT NULL,
    "purchase_order_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "received_on" DATE NOT NULL,
    "document_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "kind" "PaymentKind" NOT NULL,
    "from_id" TEXT NOT NULL,
    "to_id" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "bank" TEXT,
    "branch" TEXT,
    "account" TEXT,
    "reference" TEXT,
    "due_date" DATE,
    "slip_document_id" TEXT,
    "slip_amount_minor" BIGINT,
    "slip_reference" TEXT,
    "slip_result" TEXT,
    "slip_reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sent_at" TIMESTAMP(3),
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chain_events" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT,
    "network" "ChainNetwork" NOT NULL,
    "kind" TEXT NOT NULL,
    "invoice_key" CHAR(64),
    "tx_id" CHAR(64) NOT NULL,
    "slot" BIGINT,
    "block_time" TIMESTAMP(3),
    "entry" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chain_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "memberships_organization_id_user_name_key" ON "memberships"("organization_id", "user_name");

-- CreateIndex
CREATE INDEX "documents_invoice_id_kind_idx" ON "documents"("invoice_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_versions_invoice_id_version_key" ON "invoice_versions"("invoice_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "listings_invoice_id_key" ON "listings"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "listings_selected_offer_id_key" ON "listings"("selected_offer_id");

-- CreateIndex
CREATE UNIQUE INDEX "offers_listing_id_lender_id_key" ON "offers"("listing_id", "lender_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_document_id_key" ON "purchase_orders"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_buyer_id_reference_key" ON "purchase_orders"("buyer_id", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_receipts_document_id_key" ON "delivery_receipts"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_receipts_purchase_order_id_reference_key" ON "delivery_receipts"("purchase_order_id", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "payments_slip_document_id_key" ON "payments"("slip_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_invoice_id_kind_key" ON "payments"("invoice_id", "kind");

-- CreateIndex
CREATE INDEX "chain_events_invoice_key_idx" ON "chain_events"("invoice_key");

-- CreateIndex
CREATE UNIQUE INDEX "chain_events_tx_id_kind_key" ON "chain_events"("tx_id", "kind");

-- CreateIndex
CREATE INDEX "invoices_invoice_key_idx" ON "invoices"("invoice_key");

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_versions" ADD CONSTRAINT "invoice_versions_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listings" ADD CONSTRAINT "listings_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listings" ADD CONSTRAINT "listings_selected_offer_id_fkey" FOREIGN KEY ("selected_offer_id") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offers" ADD CONSTRAINT "offers_lender_id_fkey" FOREIGN KEY ("lender_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_buyer_id_fkey" FOREIGN KEY ("buyer_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_receipts" ADD CONSTRAINT "delivery_receipts_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_receipts" ADD CONSTRAINT "delivery_receipts_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_from_id_fkey" FOREIGN KEY ("from_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_to_id_fkey" FOREIGN KEY ("to_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_slip_document_id_fkey" FOREIGN KEY ("slip_document_id") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chain_events" ADD CONSTRAINT "chain_events_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
