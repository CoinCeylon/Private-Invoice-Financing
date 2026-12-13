CREATE TABLE "cardano_signing_intents" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "tx_id" TEXT NOT NULL,
    "tx_cbor" TEXT NOT NULL,
    "required_signers" TEXT[] NOT NULL,
    "metadata" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    CONSTRAINT "cardano_signing_intents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cardano_signing_intents_tx_id_key" ON "cardano_signing_intents"("tx_id");
CREATE INDEX "cardano_signing_intents_invoice_id_action_consumed_at_idx" ON "cardano_signing_intents"("invoice_id", "action", "consumed_at");

ALTER TABLE "cardano_signing_intents" ADD CONSTRAINT "cardano_signing_intents_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cardano_signing_intents" ADD CONSTRAINT "cardano_signing_intents_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "user_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
