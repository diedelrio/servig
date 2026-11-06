# 08 · API REST (prefijo `/api`)

## Auth
POST `/auth/register` · POST `/auth/verify-email` · POST `/auth/resend-verification` · POST `/auth/login` · POST `/auth/refresh` · POST `/auth/logout` · POST `/auth/forgot-password` · POST `/auth/reset-password` · GET `/auth/me`

## Usuarios (ADMIN)
GET `/users?search&role&status` · POST `/users` (crea e invita por email) · PATCH `/users/:id` (rol, estado; no sobre uno mismo) · POST `/users/:id/resend-invite`

## Clientes y herramientas
GET `/customers?search` · POST `/customers` (acepta `address` {line1,postalCode,city,label?,line2?,province?,notes?}: primera dirección, predeterminada) · GET `/customers/:id` (ficha con direcciones, herramientas y cuenta de portal; luego reparaciones y presupuestos) · PATCH `/customers/:id`. Direcciones (RN-42): GET/POST `/customers/:id/addresses` · PATCH/DELETE `/customers/:id/addresses/:addrId` (`customer:update` para escribir; `isDefault:true` la hace predeterminada).
GET `/tools?customerId&search` · POST `/tools` · GET/PATCH `/tools/:id` (el dueño no se cambia). Sin borrado en el MVP. Factura de compra (RN-40): POST `/tools/:id/invoice` (`tool:update`; cuerpo binario crudo, nombre en `x-filename`; reemplaza la anterior) → metadatos · GET `/tools/:id/invoice` (`tool:read`; 404 si no hay). Las herramientas, la ficha del cliente y el detalle de la reparación incluyen `invoice` ({filename,mime,size,createdAt} o null; nunca la clave de almacenamiento).

## Reparaciones
GET `/repairs?search&status&customerId` · POST `/repairs` (recepción; el cliente se deriva de la herramienta) · GET `/repairs/:id` (con historial, adjuntos y datos del taller para el resguardo) · POST `/repairs/:id/transition` (Fase 5)
POST `/repairs/:id/attachments` (cuerpo binario crudo, cabecera `x-filename`; JPG/PNG/WebP/PDF ≤ 10 MB, validado por contenido) · GET `/repairs/:id/attachments/:attId`
El resguardo es la página `/repairs/:id/receipt` del frontend (imprimir o guardar como PDF desde el navegador).

## Diagnóstico y presupuestos (Fase 6)
POST `/repairs/:id/diagnosis` (TECNICO/ADMIN; entradas append-only, `visibleToCustomer` por defecto false)
GET `/repairs/:id/quote` (quote + versiones + config) · PUT `/repairs/:id/quote` (crea v1 o reemplaza las líneas del borrador; solo EN_REVISION; el servidor calcula los importes) · POST `/repairs/:id/quote/send` (congela la versión, pasa a PRESUPUESTO_PENDIENTE_APROBACION y envía el correo, todo en una transacción) · POST `/repairs/:id/quote/withdraw` {comment} (cancela la versión enviada y vuelve a EN_REVISION) · POST `/repairs/:id/quote/new-version` (copia las líneas tras rechazo, retiro o vencimiento)

## Aprobación del cliente (Fase 7)
Públicos, sin sesión (límite 60 / 15 min por IP):
GET `/public/quote-approval/:token` → vista del presupuesto y `state` (OPEN | DECIDED | WITHDRAWN | EXPIRED | REPLACED | LINK_EXPIRED); 404 si el token no existe. No expone email, teléfono ni dirección ni diagnósticos internos.
POST `/public/quote-approval/:token/decision` {decision: APPROVE | REJECT, comment?} → 409 con `code` (ALREADY_DECIDED, QUOTE_EXPIRED, QUOTE_WITHDRAWN, LINK_EXPIRED, LINK_REPLACED) si ya no procede.
Personal: POST `/repairs/:id/quote/resend-link` (emite enlace nuevo; el anterior deja de valer).
El portal (Fase 9) usará el mismo núcleo `decideQuote` con origen CUSTOMER_PORTAL.

## Repuestos (Fase 8)
GET `/repairs/:id/spare-parts` (lista + resumen: pendientes, sin instalar, totales sin cancelados) · POST `/repairs/:id/spare-parts` · PATCH `/spare-parts/:id` (solo mientras no esté INSTALADO/CANCELADO) · POST `/spare-parts/:id/status` {to, date?}
Permisos: `part:read` (ADMIN, RECEPCION, TECNICO) y `part:write` (ADMIN, TECNICO).

## Portal cliente (Fase 9)
Requiere sesión de una cuenta CLIENTE vinculada a un cliente (403 `NO_CUSTOMER_LINK` si no lo está; 403 para el personal). Todo se filtra por el cliente de la sesión y lo ajeno responde 404.
GET `/portal/repairs` (activas e historial; `pendingQuote`) · GET `/portal/repairs/:id` (estado, línea de tiempo solo con estado y fecha, diagnósticos visibles, presupuesto vigente enviado con `canDecide`, repuestos sin importes, documentos visibles, datos del resguardo) · GET `/portal/repairs/:id/attachments/:attId` (solo los marcados visibles) · POST `/portal/repairs/:id/quote/decision` {decision, comment?} (mismo núcleo que el enlace, origen CUSTOMER_PORTAL con el usuario).
Personal: PATCH `/repairs/:id/attachments/:attId` {visibleToCustomer} (permiso `repair:attach`).

## Administración (Fase 10, solo ADMIN)
GET `/audit?entity&entityId&action&userId&from&to&before&limit` (cursor por id, hasta 200 por página; `to` incluye todo el día) · GET `/audit/actions`

Configuración (solo ADMIN, permisos `settings:read`/`settings:update`): GET `/config/settings` (opcional `?section=params|system`) · PUT `/config/settings/:key` {value} · DELETE `/config/settings/:key` (restablecer) · GET `/config/reference/{workflow,roles,tables,catalogs,system}` (solo lectura; sin secretos ni datos de filas).
GET `/email-logs?status&type&to&before&limit` (nunca devuelve el cuerpo; `canRetry` indica si se puede reenviar) · POST `/email-logs/:id/retry`

## Dashboard y búsqueda (Fase 11)
GET `/dashboard` (permiso `dashboard:read`: ADMIN, RECEPCION, TECNICO) → `counts` (pickups [SOLICITADA con recogida a domicilio], received, inReview, pendingQuote, awaitingApproval, approved, awaitingParts, inRepair, readyForPickup, overdue, rejected, repaired), `overdue` (hasta 50, las más pasadas del umbral primero) y `thresholds`.
GET `/search?q=` (requiere leer clientes, herramientas y reparaciones) → hasta 8 clientes, reparaciones y herramientas; con menos de 2 caracteres devuelve vacío.
GET `/repairs?filter=overdue|pendingQuote` se combina con `status` y `search`: es a donde llevan los contadores.

Catálogos: GET `/catalogs` (permiso `tool:read`) · POST/PUT/DELETE `/catalogs/{brands,types}[/:id]` {name} · POST/PUT/DELETE `/catalogs/models[/:id]` {name, brandId, toolTypeId} (solo ADMIN). Las herramientas aceptan `modelId` en lugar de type/brand/model.

Portal (perfil, RN-43): GET `/portal/profile` → {account{firstName,lastName,email}, customer{name,taxId,phone,email,since}, fiscalAddress, counts{tools,repairs,openRepairs,addresses}} · PATCH `/portal/profile` {firstName?,lastName?,name?,taxId? (con control; '' lo quita),phone?} (el email y las notas no se aceptan) · `GET /portal/tools` ahora trae purchaseDate, warrantyExpiresAt, warrantyActive, description e invoice · PATCH `/portal/tools/:id` {serialNumber?,purchaseDate? ('' la quita),description?} (solo propias; marca/garantía se ignoran) · POST/GET `/portal/tools/:id/invoice` (cuerpo binario crudo, nombre en `x-filename`). Las direcciones aceptan `isFiscal` (una sola; también en `/customers/:id/addresses`).

Portal (direcciones y entrega, RN-41/42): GET/POST `/portal/addresses` · PATCH/DELETE `/portal/addresses/:id` (solo las propias) · GET `/portal/shop` {name,address,phone,transportInfo} · `POST /portal/repairs` acepta `deliveryMethod` (PICKUP|TRANSPORT|SHOP, por defecto SHOP) y, con PICKUP, `addressId` (propia) o `address` (nueva, queda en su libreta); el detalle incluye `delivery` {method,addressText}.

Portal (factura): GET `/portal/repairs/:id/invoice` (factura de la herramienta de una reparación propia); el detalle incluye `warrantyClaimed`, `tool.purchaseDate` y `tool.invoice`.

Portal (nuevos): GET `/portal/tools` · POST `/portal/tools` (modelId o type/brand/model) · GET `/portal/catalogs` · POST `/portal/repairs` {toolId, declaredFault, notes?} → SOLICITADA · POST `/portal/repairs/:id/cancel`. El personal registra la recepción con POST `/repairs/:id/transition` {to:"RECIBIDO", reception:{visualState, accessories?}}.

Web pública (sin sesión): GET `/public/catalogs` · GET `/public/postal-codes/:code` → {postalCode, province, cities[]} (provincia exacta por el prefijo; `cities` vacío si el código válido no figura en el listado; 404 si no es un código español de 5 cifras, provincias 01–52) · GET `/public/shop` {name,address,phone,transportInfo} · (en `POST /public/requests`: `deliveryMethod` y, con PICKUP, `pickupAddress` obligatorio; `confirm` devuelve también `deliveryMethod`; `GET /public/status/:token` devuelve solo `deliveryMethod`, nunca la dirección) · POST `/public/requests` {name,email,phone (obligatorio, ≥ 6 cifras),modelId|type+brand+model,serialNumber?,inWarranty?,purchaseDate? (AAAA-MM-DD),invoice? {filename,data: base64, ≤ 5 MB} — con `inWarranty` son obligatorias `purchaseDate` e `invoice` —,declaredFault,notes?} → 202 (genérico) · POST `/public/requests/confirm` {token} → {number} · POST `/public/lookup` {receipt,email} → 202 (genérico) · GET `/public/status/:token` (solo lectura). El enlace de presupuesto `POST /public/quote-approval/:token/decision` ya no decide: 403 `LOGIN_REQUIRED` (RN-35).
Resguardo contable: PUT `/repairs/:id/accounting-receipt` {number|""} (permiso `repair:accounting`).

Lista de reparaciones: `GET /repairs?delivery=PICKUP|TRANSPORT|SHOP` (con `status=SOLICITADA` da las recogidas por hacer); cada fila y el detalle incluyen `deliveryMethod` y `pickupAddress` (copia); el detalle añade `delivery` {method,addressText} y las direcciones del cliente.

Lista de precios (RN-44; `:kind` = `parts` | `products`; permisos `pricelist:read|write|import`): GET `/pricelists/:kind?q&brand&active&page&pageSize` → {total,page,pageSize,items} (cada ítem con `stock` {onHand,reserved,available}) · GET `/pricelists/:kind/brands` · GET `/pricelists/:kind/imports` (historial) · GET `/pricelists/:kind/template` (.xlsx vacío con los encabezados) · **POST `/pricelists/:kind/import?dryRun=1&deactivateMissing=1`** con el archivo como cuerpo binario y el nombre en la cabecera `x-filename` → {rowsRead,created,updated,unchanged,skipped,deactivated,errors[],errorCount,preview,importId} (400 `WRONG_LAYOUT` indica las columnas que faltan; 415 `XLS_NOT_SUPPORTED`) · GET `/pricelists/:kind/:id` · POST `/pricelists/:kind` (409 `DUPLICATE`) · PATCH `/pricelists/:kind/:id` (la clave no cambia; `active` inactiva/activa).

Presupuesto: `PUT /repairs/:id/quote` acepta ítems {type: LABOR|PART|PRODUCT|OTHER, quantity, taxRate?} y, según el tipo, `sparePartId` / `productId` (PART y PRODUCT) o `description` + `unitPrice` (LABOR y OTHER). La respuesta añade por línea `sparePartId`, `productId` y `stock` {available,shortage,currentPrice,active} mientras la versión es borrador o enviada. Errores: 409 `INSUFFICIENT_STOCK` (producto), `CATALOG_ITEM_INACTIVE`, `CATALOG_ITEM_NO_PRICE`.

Stock (RN-45; permisos `stock:read|write`): GET `/stock/:kind?q&brand&active&filter=low|inStock|reserved&page` → ítems con {onHand,reserved,available,minimum,location,low} · GET `/stock/:kind/:id/movements` · POST `/stock/:kind/:id/movements` {type: ENTRADA|SALIDA|AJUSTE, quantity, reason?} (AJUSTE = unidades contadas, motivo obligatorio; devuelve `affectedRepairs`) · PATCH `/stock/:kind/:id` {minimum?,location?} · POST `/stock/:kind/:id/active` {active}. Repuestos de una reparación: `POST /repairs/:id/spare-parts` acepta `sparePartId` + `quantity` (reserva y deja lo que falte solicitado); los repuestos de la lista solo admiten por `POST /spare-parts/:id/status` los estados INSTALADO y CANCELADO.

Pedidos a marcas (RN-46; permisos `brandorder:read|write`): GET `/brand-orders?status=A,B&brandId&q` · GET `/brand-orders/pending` (lo que falta y aún no está en ningún pedido) · POST `/brand-orders/sync` {brandId?} (consolida en borradores) · GET `/brand-orders/:id` · PATCH `/brand-orders/:id` {brandReference?,expectedAt?,notes?,status:"CONFIRMADO"?} · POST `/brand-orders/:id/send` (envía o reenvía; 409 `BRAND_EMAIL_MISSING`, 502 `EMAIL_FAILED`) · POST `/brand-orders/:id/cancel` · POST `/brand-orders/:id/receive` {lines:[{lineId,quantity}]} → {order,coveredRepairs,readyToRepair} · POST `/brand-orders/:id/lines` {sparePartId,quantity} · PATCH/DELETE `/brand-orders/:id/lines/:lineId` (solo en borrador) · GET `/brand-orders/brands` · PUT `/brand-orders/brands/:id/email` {orderEmail} (permiso `settings:update`). El dashboard añade el contador `partsReady`.

Despieces (RN-47). Mismo contrato en dos montajes: con sesión (cualquier rol) bajo `/api/diagram/*` y sin sesión bajo `/api/public/diagram/*` (apagado por defecto: 503 `GSIS_DISABLED`; límites por IP menores; solo documentos de tipo despiece, esquema eléctrico y manual). GET `/search?q=MODELO[&brand=]` → {query, variants[{id,brand,productNumber,type,market,status,live}]} (`q` 2–40 caracteres `A-Z 0-9 . _ - /`; sin resultados = lista vacía) · GET `/models/:id` → {id,brand,productNumber,type,market,status,description,category,parts[{itemNumber,quantity,status,partId,partType,partNumber,description,substitutedBy[]}],diagrams[{id,type,language,fileName,kind: image|pdf|other,hotspots}]} · GET `/parts/:id` → pieza (con `components` si es un conjunto) · GET `/documents/:id` → {id,type,language,fileName,kind,width,height,hotspots[{item,alias,x,y}]} (x,y en píxeles de la imagen) · GET `/documents/:id/image` (PNG) · GET `/documents/:id/file` (PDF `inline`; otros tipos `attachment`). Errores: 400 `VALIDATION`, 404 `GSIS_NOT_FOUND`, 503 `GSIS_UNAVAILABLE` (proveedor caído o tope diario) o `GSIS_DISABLED`, 413 `GSIS_TOO_LARGE`, 502 `GSIS_BAD_IMAGE`. Variables: `APIKEY_GSIS` (obligatoria para activar); parámetros de Sistema → Despieces (GSIS).

Clientes ampliados (RN-48 a RN-51; permisos `customer:read|update`, `customer:export` solo ADMIN). `GET /customers?search&status=active|inactive&tag=` (la búsqueda incluye contactos; cada fila añade `active` y `tags`) · `GET /customers/duplicates?name&phone&email&taxId&excludeId` → [{id,name,taxId,email,phone,active,reasons[name|phone|email|taxId]}] · `POST /customers` y `PATCH /customers/:id` aceptan `source`, `tags[]`, `marketingConsent`, `marketingConsentSource` y los de control `checkDuplicates`, `confirmDuplicate`, `duplicateReason` (≥ 5 caracteres) y, el PATCH, `version`; errores 409 `DUPLICATE_CANDIDATES` (`data.candidates`) y `STALE_VERSION` (`data.version`). La ficha (`GET /customers/:id`) añade `version`, `active`, `inactiveReason`, `inactiveAt`, `source`, `tags`, `marketingConsent*` y `contacts[]`. · `GET|POST /customers/:id/contacts` · `PATCH|DELETE /customers/:id/contacts/:contactId` ({name,role?,email?,phone?,purposes[GENERAL|BILLING|OPERATIONS|QUOTES],notes?}; email o teléfono obligatorio) · `POST /customers/:id/inactivate` {reason} (409 `HAS_OPEN_REPAIRS` con `data.repairs`, `ALREADY_INACTIVE`) · `POST /customers/:id/reactivate` {note?} (409 `ALREADY_ACTIVE`) · `GET /customers/:id/export` (JSON descargable). Con un cliente inactivo, recibir una reparación, pedirla desde el portal y confirmar un pedido web responden 409 `CUSTOMER_INACTIVE`. Los errores pueden traer `data` además de `details`.
