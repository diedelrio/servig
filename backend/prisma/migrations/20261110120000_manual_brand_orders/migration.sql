-- AlterTable
ALTER TABLE "BrandOrder" ADD COLUMN     "manual" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SparePartStock" ADD COLUMN     "orderUnit" INTEGER NOT NULL DEFAULT 1;

