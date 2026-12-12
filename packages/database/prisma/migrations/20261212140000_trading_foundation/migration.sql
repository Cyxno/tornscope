-- CreateTable
CREATE TABLE "TradingWatchlistItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "itemId" INTEGER NOT NULL,
    "note" TEXT,
    "desiredBuyPrice" BIGINT,
    "desiredSellPrice" BIGINT,
    "minPrice" BIGINT,
    "maxPrice" BIGINT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradingWatchlistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradingPriceTarget" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "itemId" INTEGER NOT NULL,
    "direction" TEXT NOT NULL,
    "thresholdPrice" BIGINT NOT NULL,
    "note" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradingPriceTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradingPosition" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "itemId" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "totalCostBasis" BIGINT NOT NULL DEFAULT 0,
    "costBasisKnown" BOOLEAN NOT NULL DEFAULT false,
    "realizedPnl" BIGINT NOT NULL DEFAULT 0,
    "realizedPnlComplete" BOOLEAN NOT NULL DEFAULT true,
    "quantitySource" TEXT NOT NULL DEFAULT 'manual',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradingPosition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradingTransaction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "itemId" INTEGER,
    "type" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "unitPrice" BIGINT,
    "fee" BIGINT NOT NULL DEFAULT 0,
    "totalValue" BIGINT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "externalRef" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradingTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TradingWatchlistItem_userId_active_idx" ON "TradingWatchlistItem"("userId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "TradingWatchlistItem_userId_itemId_key" ON "TradingWatchlistItem"("userId", "itemId");

-- CreateIndex
CREATE INDEX "TradingPriceTarget_userId_itemId_idx" ON "TradingPriceTarget"("userId", "itemId");

-- CreateIndex
CREATE INDEX "TradingPriceTarget_userId_enabled_idx" ON "TradingPriceTarget"("userId", "enabled");

-- CreateIndex
CREATE INDEX "TradingPosition_userId_quantity_idx" ON "TradingPosition"("userId", "quantity");

-- CreateIndex
CREATE UNIQUE INDEX "TradingPosition_userId_itemId_key" ON "TradingPosition"("userId", "itemId");

-- CreateIndex
CREATE INDEX "TradingTransaction_userId_occurredAt_idx" ON "TradingTransaction"("userId", "occurredAt");

-- CreateIndex
CREATE INDEX "TradingTransaction_userId_itemId_occurredAt_idx" ON "TradingTransaction"("userId", "itemId", "occurredAt");

-- CreateIndex
CREATE INDEX "TradingTransaction_userId_type_occurredAt_idx" ON "TradingTransaction"("userId", "type", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "TradingTransaction_userId_externalRef_key" ON "TradingTransaction"("userId", "externalRef");

-- AddForeignKey
ALTER TABLE "TradingWatchlistItem" ADD CONSTRAINT "TradingWatchlistItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingPriceTarget" ADD CONSTRAINT "TradingPriceTarget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingPosition" ADD CONSTRAINT "TradingPosition_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradingTransaction" ADD CONSTRAINT "TradingTransaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

