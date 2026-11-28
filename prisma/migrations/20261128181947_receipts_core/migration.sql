-- CreateTable
CREATE TABLE "Delivery" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "shop" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "action" TEXT,
    "topic" TEXT,
    "triggeredAt" TEXT,
    "rawBody" TEXT NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "duplicateCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "processedAt" DATETIME
);

-- CreateTable
CREATE TABLE "EntityState" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "shop" TEXT NOT NULL,
    "gid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "productGid" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "sourceUpdatedAt" DATETIME,
    "deletedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Change" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "shop" TEXT NOT NULL,
    "gid" TEXT NOT NULL,
    "productGid" TEXT NOT NULL,
    "productTitle" TEXT,
    "field" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "observedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "deliveryId" INTEGER,
    "reconcileRunId" INTEGER,
    CONSTRAINT "Change_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Change_reconcileRunId_fkey" FOREIGN KEY ("reconcileRunId") REFERENCES "ReconcileRun" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ReconcileRun" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "shop" TEXT NOT NULL,
    "baseline" BOOLEAN NOT NULL DEFAULT false,
    "windowFrom" DATETIME,
    "windowTo" DATETIME NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "checked" INTEGER NOT NULL DEFAULT 0,
    "recovered" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'running',
    "error" TEXT
);

-- CreateIndex
CREATE INDEX "Delivery_status_id_idx" ON "Delivery"("status", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_shop_webhookId_key" ON "Delivery"("shop", "webhookId");

-- CreateIndex
CREATE INDEX "EntityState_shop_productGid_idx" ON "EntityState"("shop", "productGid");

-- CreateIndex
CREATE UNIQUE INDEX "EntityState_shop_gid_key" ON "EntityState"("shop", "gid");

-- CreateIndex
CREATE INDEX "Change_shop_observedAt_idx" ON "Change"("shop", "observedAt");

-- CreateIndex
CREATE INDEX "ReconcileRun_shop_status_windowTo_idx" ON "ReconcileRun"("shop", "status", "windowTo");
