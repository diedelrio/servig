-- CreateEnum
CREATE TYPE "StockMovementKind" AS ENUM ('ENTRADA', 'SALIDA', 'AJUSTE', 'RECEPCION_PEDIDO', 'CONSUMO');

-- CreateEnum
CREATE TYPE "PriceListKind" AS ENUM ('PARTS', 'PRODUCTS');

-- CreateEnum
CREATE TYPE "BrandOrderStatus" AS ENUM ('BORRADOR', 'ENVIADO', 'CONFIRMADO', 'RECIBIDO_PARCIAL', 'RECIBIDO', 'CANCELADO');

-- AlterEnum
ALTER TYPE "QuoteItemType" ADD VALUE 'PRODUCT';

-- AlterTable
ALTER TABLE "Brand" ADD COLUMN     "orderEmail" VARCHAR(254);

-- AlterTable
ALTER TABLE "QuoteItem" ADD COLUMN     "consumedAt" TIMESTAMP(3),
ADD COLUMN     "productId" INTEGER,
ADD COLUMN     "reservedQty" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sparePartId" INTEGER;

-- AlterTable
ALTER TABLE "QuoteVersion" ADD COLUMN     "stockAllocatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "RepairSparePart" ADD COLUMN     "brandOrderLineId" INTEGER,
ADD COLUMN     "sparePartId" INTEGER,
ADD COLUMN     "stockReserved" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "SparePart" (
    "id" SERIAL NOT NULL,
    "material" VARCHAR(60) NOT NULL,
    "nameEs" VARCHAR(300) NOT NULL,
    "namePt" VARCHAR(300),
    "nameEn" VARCHAR(300),
    "ean" VARCHAR(20),
    "brandId" INTEGER,
    "brandName" VARCHAR(80) NOT NULL,
    "pricePrev" DECIMAL(12,2),
    "bandPrice" DECIMAL(12,2),
    "price" DECIMAL(12,2),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SparePart_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(300) NOT NULL,
    "ean" VARCHAR(20),
    "brandId" INTEGER,
    "brandName" VARCHAR(80) NOT NULL,
    "category" VARCHAR(80),
    "cost" DECIMAL(12,2),
    "price" DECIMAL(12,2),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SparePartStock" (
    "id" SERIAL NOT NULL,
    "sparePartId" INTEGER NOT NULL,
    "onHand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "minimum" INTEGER NOT NULL DEFAULT 0,
    "location" VARCHAR(60),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SparePartStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductStock" (
    "id" SERIAL NOT NULL,
    "productId" INTEGER NOT NULL,
    "onHand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "minimum" INTEGER NOT NULL DEFAULT 0,
    "location" VARCHAR(60),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" SERIAL NOT NULL,
    "sparePartId" INTEGER,
    "productId" INTEGER,
    "kind" "StockMovementKind" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "reason" VARCHAR(300),
    "userId" INTEGER,
    "repairId" INTEGER,
    "brandOrderId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceListImport" (
    "id" SERIAL NOT NULL,
    "kind" "PriceListKind" NOT NULL,
    "filename" VARCHAR(200) NOT NULL,
    "userId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rowsRead" INTEGER NOT NULL DEFAULT 0,
    "created" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "unchanged" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "deactivated" INTEGER NOT NULL DEFAULT 0,
    "errors" JSONB,
    "backupRows" INTEGER NOT NULL DEFAULT 0,
    "backupPurgedAt" TIMESTAMP(3),

    CONSTRAINT "PriceListImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceListBackupRow" (
    "id" SERIAL NOT NULL,
    "importId" INTEGER NOT NULL,
    "key" VARCHAR(60) NOT NULL,
    "data" JSONB NOT NULL,

    CONSTRAINT "PriceListBackupRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandOrder" (
    "id" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "brandId" INTEGER NOT NULL,
    "status" "BrandOrderStatus" NOT NULL DEFAULT 'BORRADOR',
    "notes" VARCHAR(1000),
    "brandReference" VARCHAR(80),
    "expectedAt" DATE,
    "sentAt" TIMESTAMP(3),
    "sentTo" VARCHAR(254),
    "sendError" VARCHAR(300),
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrandOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandOrderLine" (
    "id" SERIAL NOT NULL,
    "orderId" INTEGER NOT NULL,
    "sparePartId" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,
    "notes" VARCHAR(300),

    CONSTRAINT "BrandOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobRun" (
    "name" VARCHAR(60) NOT NULL,
    "lastRunAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobRun_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE UNIQUE INDEX "SparePart_material_key" ON "SparePart"("material");

-- CreateIndex
CREATE INDEX "SparePart_brandId_idx" ON "SparePart"("brandId");

-- CreateIndex
CREATE INDEX "SparePart_ean_idx" ON "SparePart"("ean");

-- CreateIndex
CREATE INDEX "SparePart_active_idx" ON "SparePart"("active");

-- CreateIndex
CREATE UNIQUE INDEX "Product_code_key" ON "Product"("code");

-- CreateIndex
CREATE INDEX "Product_brandId_idx" ON "Product"("brandId");

-- CreateIndex
CREATE INDEX "Product_ean_idx" ON "Product"("ean");

-- CreateIndex
CREATE INDEX "Product_active_idx" ON "Product"("active");

-- CreateIndex
CREATE UNIQUE INDEX "SparePartStock_sparePartId_key" ON "SparePartStock"("sparePartId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductStock_productId_key" ON "ProductStock"("productId");

-- CreateIndex
CREATE INDEX "StockMovement_sparePartId_createdAt_idx" ON "StockMovement"("sparePartId", "createdAt");

-- CreateIndex
CREATE INDEX "StockMovement_productId_createdAt_idx" ON "StockMovement"("productId", "createdAt");

-- CreateIndex
CREATE INDEX "PriceListImport_kind_createdAt_idx" ON "PriceListImport"("kind", "createdAt");

-- CreateIndex
CREATE INDEX "PriceListBackupRow_importId_idx" ON "PriceListBackupRow"("importId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandOrder_number_key" ON "BrandOrder"("number");

-- CreateIndex
CREATE INDEX "BrandOrder_brandId_status_idx" ON "BrandOrder"("brandId", "status");

-- CreateIndex
CREATE INDEX "BrandOrder_status_idx" ON "BrandOrder"("status");

-- CreateIndex
CREATE UNIQUE INDEX "BrandOrderLine_orderId_sparePartId_key" ON "BrandOrderLine"("orderId", "sparePartId");

-- CreateIndex
CREATE INDEX "QuoteItem_sparePartId_idx" ON "QuoteItem"("sparePartId");

-- CreateIndex
CREATE INDEX "QuoteItem_productId_idx" ON "QuoteItem"("productId");

-- CreateIndex
CREATE INDEX "RepairSparePart_sparePartId_status_idx" ON "RepairSparePart"("sparePartId", "status");

-- AddForeignKey
ALTER TABLE "QuoteItem" ADD CONSTRAINT "QuoteItem_sparePartId_fkey" FOREIGN KEY ("sparePartId") REFERENCES "SparePart"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteItem" ADD CONSTRAINT "QuoteItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairSparePart" ADD CONSTRAINT "RepairSparePart_sparePartId_fkey" FOREIGN KEY ("sparePartId") REFERENCES "SparePart"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RepairSparePart" ADD CONSTRAINT "RepairSparePart_brandOrderLineId_fkey" FOREIGN KEY ("brandOrderLineId") REFERENCES "BrandOrderLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SparePart" ADD CONSTRAINT "SparePart_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SparePartStock" ADD CONSTRAINT "SparePartStock_sparePartId_fkey" FOREIGN KEY ("sparePartId") REFERENCES "SparePart"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductStock" ADD CONSTRAINT "ProductStock_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_sparePartId_fkey" FOREIGN KEY ("sparePartId") REFERENCES "SparePart"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceListBackupRow" ADD CONSTRAINT "PriceListBackupRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "PriceListImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandOrder" ADD CONSTRAINT "BrandOrder_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandOrderLine" ADD CONSTRAINT "BrandOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "BrandOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandOrderLine" ADD CONSTRAINT "BrandOrderLine_sparePartId_fkey" FOREIGN KEY ("sparePartId") REFERENCES "SparePart"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integridad de las existencias: nunca negativas y nunca más reservado que lo que hay (la reserva se hace con bloqueo de fila).
ALTER TABLE "SparePartStock" ADD CONSTRAINT "SparePartStock_qty_check" CHECK ("onHand" >= 0 AND "reserved" >= 0 AND "reserved" <= "onHand" AND "minimum" >= 0);
ALTER TABLE "ProductStock" ADD CONSTRAINT "ProductStock_qty_check" CHECK ("onHand" >= 0 AND "reserved" >= 0 AND "reserved" <= "onHand" AND "minimum" >= 0);
-- Una línea de pedido no puede tener cantidades negativas.
ALTER TABLE "BrandOrderLine" ADD CONSTRAINT "BrandOrderLine_qty_check" CHECK ("quantity" > 0 AND "receivedQty" >= 0);
