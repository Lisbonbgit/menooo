-- AlterTable: campos Stripe Connect no Tenant
ALTER TABLE "Tenant" ADD COLUMN     "stripeConnectAccountId" TEXT,
ADD COLUMN     "stripeChargesEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stripePayoutsEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stripeConnectedAt" TIMESTAMP(3);

-- AlterTable: PaymentIntent do pedido (para reembolso)
ALTER TABLE "Order" ADD COLUMN     "stripePaymentIntentId" TEXT;

-- CreateIndex: unicidade da conta ligada
CREATE UNIQUE INDEX "Tenant_stripeConnectAccountId_key" ON "Tenant"("stripeConnectAccountId");
