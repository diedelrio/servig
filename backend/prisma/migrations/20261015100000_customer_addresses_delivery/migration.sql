-- CreateEnum
CREATE TYPE "DeliveryMethod" AS ENUM ('PICKUP', 'TRANSPORT', 'SHOP');

-- CreateTable
CREATE TABLE "CustomerAddress" (
    "id" SERIAL NOT NULL,
    "customerId" INTEGER NOT NULL,
    "label" VARCHAR(60),
    "line1" VARCHAR(200) NOT NULL,
    "line2" VARCHAR(120),
    "postalCode" VARCHAR(10),
    "city" VARCHAR(100),
    "province" VARCHAR(80),
    "notes" VARCHAR(300),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerAddress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerAddress_customerId_idx" ON "CustomerAddress"("customerId");

-- AddForeignKey
ALTER TABLE "CustomerAddress" ADD CONSTRAINT "CustomerAddress_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Conserva las direcciones que ya existían como texto libre: pasan a ser la dirección predeterminada de cada cliente
-- (todo el texto en «calle y número»; el código postal y la localidad se completan al editarla).
INSERT INTO "CustomerAddress" ("customerId", "label", "line1", "isDefault", "updatedAt")
SELECT "id", 'Principal', LEFT(BTRIM("address"), 200), true, CURRENT_TIMESTAMP
FROM "Customer"
WHERE "address" IS NOT NULL AND BTRIM("address") <> '';

-- AlterTable
ALTER TABLE "Customer" DROP COLUMN "address";

-- AlterTable
ALTER TABLE "PublicRequest" ADD COLUMN     "deliveryMethod" "DeliveryMethod" NOT NULL DEFAULT 'SHOP',
ADD COLUMN     "pickupAddress" JSONB;

-- AlterTable
ALTER TABLE "Repair" ADD COLUMN     "deliveryMethod" "DeliveryMethod" NOT NULL DEFAULT 'SHOP',
ADD COLUMN     "pickupAddress" JSONB;
