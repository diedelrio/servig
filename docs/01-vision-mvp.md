# 01 · Visión del MVP

Aplicación web para que un taller gestione reparaciones de herramientas (en y fuera de garantía) con trazabilidad completa:

Cliente → Herramienta → Recepción → Resguardo → Diagnóstico → Presupuesto → Aprobación/Rechazo → Repuestos → Reparación → Listo para retirar → Entrega.

## Principios
Simplicidad, seguridad, trazabilidad, bajo coste. Monolito modular, sin microservicios.

## Dentro del MVP (MUST)
Auth completa, roles, clientes, herramientas, recepción + resguardo imprimible, workflow con historial inmutable, diagnóstico, presupuestos versionados, aprobación digital, repuestos, portal cliente, emails con log, auditoría, dashboard.

## Ampliaciones posteriores al MVP
Pedido de reparación desde el portal y desde la web pública (sin cuenta, confirmado por correo y embebible en la web del taller), consulta del estado sin cuenta, garantía declarada con fecha de compra y factura de la herramienta, nº de resguardo del sistema contable, catálogos de marcas/tipos/modelos y parámetros editables desde Configuración. Detalle en `02-requisitos-funcionales.md` (RF-20 a RF-27) y `03-reglas-negocio.md` (RN-31 a RN-40).

## Fuera del MVP
Pagos/facturación, stock real, SMS/WhatsApp, multi-sucursal, firma manuscrita, 2FA, UI de edición de permisos.

## Localización
Español, EUR, IVA 21% configurable por línea.
