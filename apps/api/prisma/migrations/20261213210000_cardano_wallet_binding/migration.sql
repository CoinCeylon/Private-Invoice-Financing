ALTER TABLE "user_accounts" ADD COLUMN "cardano_address" TEXT;

CREATE UNIQUE INDEX "user_accounts_cardano_address_key" ON "user_accounts"("cardano_address");
