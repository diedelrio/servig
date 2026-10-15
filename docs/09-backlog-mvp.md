# 09 · Backlog MVP

Formato: EPIC → FEATURE → HISTORIA → TASKS. Prioridad MoSCoW. Criterios en Given/When/Then.

## EPIC 0 · Setup (Fase 0) — MUST
**HU-0.1** Como desarrollador quiero un monorepo con DB y mail locales para trabajar.
- Given Docker instalado, When `docker compose up -d`, Then PostgreSQL y Mailpit responden.
- Given `.env` configurado, When `npm run dev`, Then backend `/api/health` y frontend cargan.
- Tasks: git, compose, Prisma, Express, Vite, servicio de email base.

## EPIC 1 · Autenticación (Fase 1) — MUST
**HU-1.1 Registro.** Como visitante quiero crear una cuenta para usar el portal. Dep: HU-0.1.
- Given email nuevo y contraseña válida, When me registro, Then el usuario queda PENDING_EMAIL_VERIFICATION y recibo email.
- Given email existente, When me registro, Then respuesta genérica sin revelar existencia.
- Given contraseña débil, When me registro, Then error de validación.

**HU-1.2 Confirmación de email.**
- Given token válido, When abro el enlace, Then cuenta ACTIVE, token invalidado, `emailVerifiedAt` guardado.
- Given token vencido o usado, When abro el enlace, Then error y opción de reenvío.
- Given reenvío reciente (<60 s), When reenvío, Then rechazo por límite.

**HU-1.3 Login/Sesión.**
- Given cuenta ACTIVE y credenciales correctas, When inicio sesión, Then recibo access + refresh cookie.
- Given credenciales incorrectas o cuenta inexistente, Then mismo mensaje genérico.
- Given cuenta pendiente, Then no puedo iniciar sesión.

**HU-1.4 Recuperación/Cambio de contraseña.**
- Given cualquier email, When solicito recuperación, Then mensaje genérico.
- Given token válido, When defino nueva contraseña, Then se guarda Argon2id, token invalidado, sesiones revocadas, email de confirmación.

## EPIC 2 · Usuarios y roles (Fase 2) — MUST
**HU-2.1** Como ADMIN quiero crear usuarios de personal y asignar roles.
- Given soy ADMIN, When creo un TECNICO, Then recibe email de activación.
- Given no soy ADMIN, When intento gestionar usuarios, Then 403.

## EPIC 3 · Clientes y herramientas (Fase 3) — MUST
**HU-3.1** CRUD clientes (RECEPCION/ADMIN). **HU-3.2** CRUD herramientas con garantía.
- Given un cliente, When abro su ficha, Then veo herramientas, reparaciones, presupuestos, documentos.

## EPIC 4 · Recepción (Fase 4) — MUST
**HU-4.1** Crear reparación con número único y adjuntos. **HU-4.2** Resguardo imprimible/PDF.
- Given cliente y herramienta, When recepciono, Then número REP-AAAA-NNNNNN único, estado RECIBIDO, email "herramienta recibida".

## EPIC 5 · Workflow (Fase 5) — MUST
**HU-5.1** Transiciones validadas con historial inmutable.
- Given transición no permitida para mi rol/estado, Then 409/403.
- Given transición válida, Then se inserta historial y auditoría en una transacción.

## EPIC 6 · Diagnóstico y presupuestos (Fase 6) — MUST
**HU-6.1** Diagnóstico con visibilidad al cliente. **HU-6.2** Presupuesto con ítems, IVA, total, versionado.
- Given presupuesto ENVIADO, When lo edito, Then se crea nueva versión y la anterior queda intacta.

## EPIC 7 · Aprobación digital (Fase 7) — MUST
**HU-7.1** Cliente aprueba/rechaza por enlace o portal.
- Given requiresQuote y sin aprobación, When intento pasar a EN_REPARACION, Then el backend rechaza.
- Given enlace válido, When apruebo, Then se registra decisión, versión, fecha, IP, origen y estado PRESUPUESTO_APROBADO.

## EPIC 8 · Repuestos y reparación (Fase 8) — MUST
**HU-8.1** Gestionar repuestos por reparación con estados y fechas.

## EPIC 9 · Portal cliente (Fase 9) — MUST
**HU-9.1** Cliente ve sus reparaciones, timeline, presupuesto, documentos.
- Given soy CLIENTE, When pido una reparación ajena, Then 404.

## EPIC 10 · Emails, documentos y auditoría (Fase 10) — MUST
**HU-10.1** Todos los emails transaccionales con EmailLog y reintentos. **HU-10.2** Vista de auditoría (ADMIN).

## EPIC 11 · Dashboard y búsqueda (Fase 11)
**HU-11.1** Dashboard con contadores y atrasadas — MUST. **HU-11.2** Búsqueda — SHOULD. **HU-11.3** Job de vencimiento de presupuestos — SHOULD.

## EPIC 12 · Calidad y despliegue (Fase 12) — MUST
Tests de reglas críticas, revisión de seguridad, guía de despliegue.

## COULD (futuro)
Stock real, WhatsApp/SMS, firma manuscrita, 2FA, UI de permisos, reportes.


## Ampliaciones posteriores al MVP (implementadas)
## EPIC 13 · Pedidos del cliente — MUST
**HU-13.1** Pedir una reparación desde el portal (SOLICITADA, RN-33). **HU-13.2** Pedido público sin cuenta en 3 pasos, con confirmación por correo y embebible (RN-36, RN-39). **HU-13.3** Consulta sin cuenta por enlace temporal (RN-37).
- Given un visitante sin cuenta, When envía el pedido, Then no se crea nada hasta que confirma desde su correo.
- Given el paso 1 sin teléfono o el paso 2 sin herramienta, When pulsa «Siguiente», Then no avanza y se marca el campo.

## EPIC 14 · Garantía y factura — MUST
**HU-14.1** Declarar garantía con fecha de compra y copia de la factura en el pedido web (RN-40). **HU-14.2** Adjuntar la factura al registrar o editar una herramienta. **HU-14.3** Ver la factura siempre que se consulte la herramienta.
- Given garantía declarada, When envía sin fecha o sin factura, Then 400 y vuelve al paso 2.
- Given una herramienta con factura, When la consulta el personal o su cliente dueño, Then puede abrirla; otro cliente no.

## EPIC 15 · Administración — SHOULD
**HU-15.1** Catálogos de marcas, tipos y modelos (RN-31). **HU-15.2** Parámetros del negocio y del sistema editables (RN-30, RN-32). **HU-15.3** Nº de resguardo del sistema contable (RN-38). **HU-15.4** Inicio del portal con contadores (RN-34).

## Pendiente
Acción «Validar garantía» (pasar la garantía de declarada a validada, con la marca), pedido con garantía y factura desde el portal del cliente, varios impuestos con nombre.

## EPIC 16 · Recogida y direcciones — MUST
**HU-16.1** Pedir la recogida a domicilio desde la web pública (interruptor en el paso 1) (RN-41). **HU-16.2** Confirmar cómo llega la herramienta al pedir desde el portal. **HU-16.3** Varias direcciones por cliente (alta, ficha y perfil) (RN-42). **HU-16.4** Ver y filtrar las recogidas por hacer (personal).
- Given recogida sin dirección completa, When envío el pedido, Then 400 y vuelve al paso 1.
- Given un pedido con recogida, When el cliente edita su libreta, Then el pedido conserva la dirección acordada.
- Given que no pido recogida, Then veo el servicio de transporte recomendado y la dirección del taller.

Pendiente: zonas de recogida (limitar por código postal), franja horaria elegible, estado propio «Recogida programada» y aviso al cliente cuando se programa.

## EPIC 17 · Perfil del cliente — MUST
**HU-17.1** Completar y corregir mis datos de cuenta y contacto. **HU-17.2** Completar mis datos fiscales (razón social, NIF/CIF, domicilio fiscal). **HU-17.3** Ver y corregir mis herramientas y adjuntar su factura. **HU-17.4** Todo en un solo sitio, con enlaces directos a cada sección.
- Given un NIF con la letra de control errónea, When lo guardo, Then se rechaza y se señala el campo.
- Given una herramienta de otro cliente, When intento editarla o ver su factura, Then 404.
- Given que quiero cambiar mi email, Then el perfil me indica que lo gestiona el taller.

Pendiente: descargar mis datos (portabilidad), preferencias de avisos por correo, cambio de email con verificación, baja de la cuenta.

**HU-18.1** Mantener la lista de precios de repuestos y productos e importarla desde Excel con copia de seguridad previa. **HU-18.2** Presupuestar con repuestos y productos de la lista, con su precio y stock. **HU-18.3** Controlar el stock (ingresos, salidas, inventario, mínimos, inactivar). **HU-18.4** Que al aprobar el cliente se reserve el stock y, si falta algo, se pida a la marca. **HU-18.5** Pedidos consolidados diarios por marca, con seguimiento y recepción.
- Given una lista importada, When vuelvo a importar el mismo archivo, Then no hay cambios y se guarda igualmente una copia.
- Given un repuesto sin stock en un presupuesto aprobado, When se aprueba, Then la reparación pasa a «pedido de repuestos» y el repuesto entra en el pedido del día a su marca.
- Given un pedido recibido, When registro la recepción, Then el stock sube y las reparaciones que lo esperaban quedan listas para reparar.

Pendiente: restaurar la lista desde una copia de seguridad (hoy la copia se conserva en base de datos pero no hay pantalla para restaurarla), precios por cliente o descuentos, coste real en los repuestos de las reparaciones, y reparto de un pedido entre varios proveedores de una marca.
