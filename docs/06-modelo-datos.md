# 06 · Modelo de datos

Fuente de verdad: `backend/prisma/schema.prisma`. Resumen:

- **User** (email único, passwordHash, status PENDING_EMAIL_VERIFICATION|ACTIVE|DISABLED, emailVerifiedAt, roleId, customerId?)
- **Role**, **Permission**, **RolePermission**
- **EmailVerificationToken**, **PasswordResetToken** (tokenHash, expiresAt, usedAt)
- **RefreshToken** (tokenHash, expiresAt, revokedAt)
- **Customer** (nombre/razón social, taxId, email, teléfono, observaciones)
- **CustomerAddress** (customerId, etiqueta?, calle y número, piso/puerta?, código postal?, localidad?, provincia?, indicaciones?, isDefault, isFiscal [domicilio fiscal, como mucho uno]): libreta de direcciones, varias por cliente y una predeterminada (RN-42). Sustituye al antiguo texto libre `Customer.address`.
- **Tool** (customerId, tipo, marca, modelo, serie, fecha compra, garantía, vencimiento, descripción, modelId? del catálogo)
- **ToolInvoice** (toolId único, filename, storageKey, mime, size, uploadedById? — nulo si la subió el cliente por la web): factura de compra de la herramienta (RN-40)
- **Brand**, **ToolType**, **ToolModel** (catálogos; un modelo = marca + tipo) (RN-31)
- **Repair** (number, customerId, toolId, receivedAt, declaredFault, visualState, accessories, inWarranty, warrantyClaimed, requiresQuote, accountingReceipt?, deliveryMethod [PICKUP|TRANSPORT|SHOP], pickupAddress? [copia JSON de la dirección de recogida], status, receivedById?)
- **RepairStatusHistory** (append-only)
- **Diagnosis** (repairId, texto, visibleToCustomer, authorId)
- **Quote** (repairId, status, currentVersion), **QuoteVersion**, **QuoteItem** (tipo LABOR|PART|OTHER, qty, precio, IVA%), **QuoteApproval** (versión, decisión, fecha, origen, IP)
- **QuoteLinkToken** (token de aprobación por enlace)
- **RepairSparePart** (código, descripción, proveedor, cantidad, coste y precio unitarios, estado, fechas de pedido y recepción; si viene de la lista: sparePartId, stockReserved y brandOrderLineId)
- **Attachment** (repairId, path, mime, size, visibleToCustomer — privado por defecto)
- **PublicRequest** (pedido web pendiente de confirmar: contacto, herramienta, garantía declarada, fecha de compra, factura, avería, deliveryMethod y pickupAddress?, hash del token, vencimiento, repairId al confirmar) y **RepairViewToken** (enlace temporal de consulta sin cuenta; solo el hash) (RN-36, RN-37)
- **EmailLog** (destinatario, tipo, asunto, entidad, resultado, error, intentos) — absorbe Notification
- **AuditLog**
- **Counter** (numeración anual), **Settings** (parámetros editables clave/valor: IVA, vencimientos, enlaces, adjuntos, numeración, datos del taller) (RN-30, RN-32)
- **SparePart** (material único, nameEs/Pt/En, ean, marca, pricePrev = PVP 2025, bandPrice, **price = PVP vigente**, active) y **Product** (code único, name, ean, marca, category, cost, price, active) — la lista de precios (RN-44). **SparePartStock** / **ProductStock** (onHand, reserved, minimum, location; restricción 0 ≤ reserved ≤ onHand) y **StockMovement** (ENTRADA | SALIDA | AJUSTE | RECEPCION_PEDIDO | CONSUMO, cantidad con signo, saldo, motivo, usuario, reparación o pedido) (RN-45).
- **PriceListImport** (lista, archivo, usuario, filas leídas/nuevas/actualizadas/sin cambios/omitidas/dadas de baja, errores) y **PriceListBackupRow** (clave + fila completa tal como estaba antes de importar; se purgan las más antiguas) (RN-44).
- **BrandOrder** (número PM-AAAA-NNNN, marca, estado BORRADOR|ENVIADO|CONFIRMADO|RECIBIDO_PARCIAL|RECIBIDO|CANCELADO, referencia de la marca, fecha prevista, enviado a, error de envío), **BrandOrderLine** (repuesto, cantidad, recibidas) y **Brand.orderEmail** (RN-46). **JobRun** (última ejecución de un trabajo programado).
