ALTER TABLE "user_accounts" ADD COLUMN "cardano_key_hash" TEXT;
CREATE UNIQUE INDEX "user_accounts_cardano_key_hash_key" ON "user_accounts"("cardano_key_hash");
