# 02 · Requisitos funcionales

| ID | Requisito | Prioridad |
|---|---|---|
| RF-01 | Registro (nombre, apellido, email único, contraseña + confirmación) | MUST |
| RF-02 | Confirmación de email con token de un solo uso y vencimiento; reenvío con límite | MUST |
| RF-03 | Login genérico en errores; sesión access+refresh | MUST |
| RF-04 | Recuperación y cambio de contraseña; invalida sesiones | MUST |
| RF-05 | Administración de usuarios y roles (solo ADMIN) | MUST |
| RF-06 | CRUD clientes con vista de herramientas, reparaciones, presupuestos, documentos | MUST |
| RF-07 | CRUD herramientas con fecha de compra, garantía, vencimiento y copia de la factura de compra (RN-40) | MUST |
| RF-08 | Recepción: reparación con número REP-AAAA-NNNNNN, adjuntos, resguardo imprimible | MUST |
| RF-09 | Workflow de estados con historial inmutable | MUST |
| RF-10 | Diagnóstico (con flag visible al cliente) | MUST |
| RF-11 | Presupuestos con ítems, impuestos, total y versionado | MUST |
| RF-12 | Aprobación/rechazo del presupuesto solo por el cliente **con su usuario** en el portal (el enlace del correo solo permite verlo), con IP y origen (RN-35) | MUST |
| RF-13 | Repuestos por reparación con estados | MUST |
| RF-14 | Portal cliente (estado, timeline, presupuesto, documentos) | MUST |
| RF-15 | Emails transaccionales (auth + reparaciones) con EmailLog | MUST |
| RF-16 | Auditoría de operaciones importantes | MUST |
| RF-17 | Dashboard del taller con contadores y atrasadas | MUST |
| RF-18 | Búsqueda de reparaciones/clientes | SHOULD |
| RF-19 | Vencimiento automático de presupuestos (job) | SHOULD |
| RF-20 | Pedido de reparación desde el portal del cliente (estado `SOLICITADA`; el cliente puede cancelarlo; recepción lo pasa a `RECIBIDO`) (RN-33) | MUST |
| RF-21 | Pedido de reparación desde la web pública, sin cuenta, en 3 pasos navegables (1 datos de contacto con teléfono obligatorio · 2 herramienta, garantía, fecha de compra y factura · 3 avería); nada se crea hasta que el dueño del email confirma desde su correo; embebible en un iframe de la web del taller (RN-36, RN-39) | MUST |
| RF-22 | Consulta del estado sin cuenta: nº de resguardo + email → enlace temporal de solo lectura por correo; embebible en un iframe (RN-37) | MUST |
| RF-23 | Garantía declarada por el cliente con fecha de compra y copia de la factura; leyenda de que el personal revisará la documentación y validará con la marca; la validez la confirma el personal (RN-40) | MUST |
| RF-24 | Nº de resguardo del sistema contable cargado a mano por el personal, buscable y auditado (RN-38) | SHOULD |
| RF-25 | Catálogos administrables de marcas, tipos de herramienta y modelos (RN-31) | SHOULD |
| RF-26 | Configuración editable por el ADMIN: parámetros del negocio y del sistema, con restablecer y auditoría (RN-30, RN-32) | SHOULD |
| RF-27 | Inicio del portal del cliente con contadores que llevan a la grilla filtrada (RN-34) | SHOULD |
| RF-28 | Elegir cómo llega la herramienta: recogida a domicilio (con dirección), envío por transporte o entrega en el taller; en el pedido web, en el paso 1 con un interruptor; en el portal, confirmando la opción y la dirección (RN-41) | MUST |
| RF-30 | Perfil del cliente: sus datos, datos fiscales (razón social, NIF/CIF validado y domicilio fiscal), direcciones, herramientas (corregir serie, fecha y descripción, adjuntar factura) y seguridad (RN-43) | MUST |
| RF-29 | Direcciones del cliente: varias, una predeterminada; al dar de alta al cliente, en su ficha y en su perfil del portal (RN-42) | MUST |
| RF-31 | Lista de precios de repuestos y de productos: consulta, alta/edición/inactivación, e importación desde Excel/CSV con formato por lista, simulación previa, copia de seguridad antes de cada importación y actualización solo de lo que cambia (RN-44) | MUST |
| RF-32 | Presupuesto con repuestos y productos elegidos de la lista: precio vigente tomado del servidor y validación de existencias (RN-44) | MUST |
| RF-33 | Stock de repuestos y productos: consulta, ingresos, salidas, inventario, mínimo, inactivación y movimientos; reserva al aprobar el presupuesto y paso automático a «pedido de repuestos» si falta alguno (RN-45) | MUST |
| RF-34 | Pedidos a las marcas: consolidación diaria por marca, envío por correo, seguimiento por estados, recepción total o parcial que actualiza el stock y las reparaciones (RN-46) | MUST |
