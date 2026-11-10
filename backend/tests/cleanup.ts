import type { PrismaClient } from '@prisma/client';

/**
 * Borra todo lo que crearon los tests de un dominio de emails, respetando el orden de las claves foráneas.
 * Alcanza usuarios, clientes (incluidos los sin email, vía sus reparaciones), herramientas, reparaciones y todo lo colgado de ellas.
 */
export async function cleanup(prisma: PrismaClient, domain: string) {
  const users = await prisma.user.findMany({ where: { email: { endsWith: domain } }, select: { id: true } });
  const uIds = users.map((u) => u.id);
  // Extractos importados por estos usuarios (los movimientos conciliados apuntan a cobros: se sueltan antes de borrarlos).
  await prisma.bankTransaction.updateMany({ where: { import: { userId: { in: uIds } } }, data: { paymentId: null, supplierPaymentId: null, status: 'PENDIENTE' } });
  await prisma.bankTransaction.deleteMany({ where: { import: { userId: { in: uIds } } } });
  await prisma.bankImport.deleteMany({ where: { userId: { in: uIds } } });
  // Compras y proveedores de prueba.
  await prisma.supplierPayment.deleteMany({ where: { createdById: { in: uIds } } });
  const docs = await prisma.purchaseInvoice.findMany({ where: { createdById: { in: uIds }, docKey: { not: null } }, select: { docKey: true } });
  const storage = await import('../src/lib/storage.js');
  for (const d of docs) await storage.remove(d.docKey!);
  await prisma.purchaseInvoice.deleteMany({ where: { createdById: { in: uIds } } });
  await prisma.supplier.deleteMany({ where: { email: { endsWith: domain } } });
  const customers = await prisma.customer.findMany({ where: { email: { endsWith: domain } }, select: { id: true } });
  const repairs = await prisma.repair.findMany({
    where: { OR: [{ customerId: { in: customers.map((c) => c.id) } }, { receivedById: { in: uIds } }] },
    select: { id: true, customerId: true },
  });
  const rIds = repairs.map((r) => r.id);
  const cIds = [...new Set([...customers.map((c) => c.id), ...repairs.map((r) => r.customerId)])];

  // Las facturas emitidas están protegidas por un trigger; solo aquí, dentro de esta transacción, se levanta la protección.
  // Remesas y mandatos de estos clientes (los recibos apuntan a facturas y cobros).
  await prisma.sepaBatchItem.deleteMany({ where: { OR: [{ invoice: { customerId: { in: cIds } } }, { mandate: { customerId: { in: cIds } } }] } });
  await prisma.sepaBatch.deleteMany({ where: { createdById: { in: uIds }, items: { none: {} } } });
  await prisma.sepaMandate.deleteMany({ where: { customerId: { in: cIds } } });
  await prisma.deliveryNote.deleteMany({ where: { OR: [{ customerId: { in: cIds } }, { repairId: { in: rIds } }] } }); // sus líneas caen en cascada
  const inv = { OR: [{ customerId: { in: cIds } }, { repairId: { in: rIds } }] };
  if (await prisma.invoice.count({ where: inv })) {
    await prisma.bankTransaction.updateMany({ where: { payment: { invoice: inv } }, data: { paymentId: null, status: 'PENDIENTE' } });
    await prisma.payment.deleteMany({ where: { invoice: inv } });
    await prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('servig.purge', 'on', true)`,
      prisma.invoiceLine.deleteMany({ where: { invoice: inv } }),
      prisma.invoice.deleteMany({ where: inv }),
    ]);
  }

  const quotes = await prisma.quote.findMany({ where: { repairId: { in: rIds } }, select: { id: true } });
  const versions = await prisma.quoteVersion.findMany({ where: { quoteId: { in: quotes.map((q) => q.id) } }, select: { id: true } });
  const vIds = versions.map((v) => v.id);
  await prisma.quoteApproval.deleteMany({ where: { versionId: { in: vIds } } });
  await prisma.quoteLinkToken.deleteMany({ where: { versionId: { in: vIds } } });
  await prisma.quoteItem.deleteMany({ where: { versionId: { in: vIds } } });
  await prisma.quoteVersion.deleteMany({ where: { id: { in: vIds } } });
  await prisma.quote.deleteMany({ where: { id: { in: quotes.map((q) => q.id) } } });
  await prisma.repairSparePart.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.diagnosis.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.repairStatusHistory.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.repairViewToken.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.publicRequest.deleteMany({ where: { OR: [{ email: { endsWith: domain } }, { repairId: { in: rIds } }] } });
  await prisma.attachment.deleteMany({ where: { repairId: { in: rIds } } });
  await prisma.repair.deleteMany({ where: { id: { in: rIds } } });
  await prisma.toolInvoice.deleteMany({ where: { tool: { customerId: { in: cIds } } } });
  await prisma.tool.deleteMany({ where: { customerId: { in: cIds } } });
  await prisma.user.updateMany({ where: { customerId: { in: cIds } }, data: { customerId: null } });
  await prisma.customerAddress.deleteMany({ where: { customerId: { in: cIds } } });
  await prisma.customerContact.deleteMany({ where: { customerId: { in: cIds } } });
  await prisma.customer.deleteMany({ where: { id: { in: cIds } } });

  const where = { userId: { in: uIds } };
  await prisma.emailVerificationToken.deleteMany({ where });
  await prisma.passwordResetToken.deleteMany({ where });
  await prisma.refreshToken.deleteMany({ where });
  // También lo que no tiene usuario: decisiones por enlace sobre estas reparaciones e intentos de login con emails del dominio.
  await prisma.auditLog.deleteMany({
    where: { OR: [where, { entity: 'Repair', entityId: { in: rIds.map(String) } }, { data: { path: ['email'], string_contains: domain } }] },
  });
  await prisma.emailLog.deleteMany({ where: { to: { endsWith: domain } } });
  await prisma.priceListImport.deleteMany({ where: { userId: { in: uIds } } }); // sus copias de seguridad caen en cascada
  await prisma.user.deleteMany({ where: { id: { in: uIds } } });
}
