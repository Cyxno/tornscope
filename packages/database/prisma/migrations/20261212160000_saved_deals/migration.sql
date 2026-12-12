-- CreateTable
CREATE TABLE "SavedDeal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "itemId" INTEGER NOT NULL,
    "buyPrice" BIGINT NOT NULL,
    "sellPrice" BIGINT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'item_market',
    "feeBps" INTEGER NOT NULL DEFAULT 500,
    "otherCosts" BIGINT NOT NULL DEFAULT 0,
    "expectedNet" BIGINT NOT NULL,
    "expectedNetPct" DOUBLE PRECISION,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'watching',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedDeal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SavedDeal_userId_createdAt_idx" ON "SavedDeal"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SavedDeal_userId_status_idx" ON "SavedDeal"("userId", "status");

-- AddForeignKey
ALTER TABLE "SavedDeal" ADD CONSTRAINT "SavedDeal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
