# 11 · Criterios de aceptación globales

El MVP se acepta cuando:

1. Un cliente nuevo se registra, confirma email y entra al portal.
2. Un flujo completo RECIBIDO → ENTREGADO se ejecuta con los tres roles de personal y un cliente.
3. **Ninguna** llamada directa a la API consigue pasar a EN_REPARACION sin presupuesto aprobado (si `requiresQuote`).
4. El historial de estados y las decisiones de aprobación son consultables y no modificables.
5. Todos los emails de `docs/05` y de reparaciones se envían y quedan en EmailLog (con error si falló).
6. Login y recuperación no revelan si un email existe.
7. Un CLIENTE no puede ver datos de otros clientes.
8. Contraseñas con Argon2id; tokens solo como hash; sin secretos en el repo.
9. El resguardo se imprime/guarda como PDF desde el navegador.
10. Dashboard muestra los contadores definidos.
11. Tests automáticos cubren: workflow, regla RN-01, tokens de un solo uso, autorización por rol.

## Cómo se verifica cada criterio

El recorrido integrado está en `backend/tests/acceptance.test.ts` (un relato de punta a punta); el detalle está en las pruebas por módulo.

| # | Criterio | Dónde se comprueba |
|---|---|---|
| 1 | Registro, confirmación y portal | `acceptance` (1-2), `auth`, `portal` |
| 2 | Flujo RECIBIDO → ENTREGADO con los tres roles y un cliente | `acceptance` (2), `workflow` |
| 3 | Imposible reparar sin aprobación | `acceptance` (3), `workflow` (121 pares de estados), `approval`, `quotes` |
| 4 | Historial y decisiones consultables y no modificables | `acceptance` (4), `workflow`, `audit` |
| 5 | Todos los correos se envían y quedan en `EmailLog` | `acceptance` (5), `emails` |
| 6 | Login y recuperación no revelan si un email existe | `acceptance` (6-8), `auth`, `security` |
| 7 | Un cliente no ve datos de otro | `acceptance`, `portal` |
| 8 | Argon2id, tokens solo como hash, sin secretos en el repo | `acceptance`, `security` |
| 9 | Resguardo imprimible | datos en `acceptance` (9); la impresión se prueba a mano desde el navegador |
| 10 | Dashboard con los contadores | `acceptance`, `dashboard` |
| 11 | Pruebas de workflow, RN-01, tokens y roles | `acceptance` (11) + toda la batería |

## Ampliaciones posteriores al MVP

| Criterio | Dónde se comprueba |
|---|---|
| Aprobar o rechazar un presupuesto exige iniciar sesión; el enlace del correo solo permite verlo (RN-35) | `approval`, `quotes`, `portal` |
| Un pedido (portal o web) entra como `SOLICITADA`, con presupuesto obligatorio, y solo RECEPCION/ADMIN lo pasan a `RECIBIDO` (RN-33) | `requests`, `workflow` |
| El pedido web no crea nada hasta confirmar desde el correo; el teléfono es obligatorio; defensas anti-abuso; respuestas idénticas exista o no el email (RN-36, RN-39) | `public` |
| Con garantía declarada son obligatorias la fecha de compra (no futura) y una factura JPG/PNG/WebP/PDF real de hasta 5 MB; la garantía declarada no exime del presupuesto (RN-40) | `public` |
| La factura es privada: personal y cliente dueño la ven; otro cliente y la consulta sin cuenta, no (RN-40) | `public`, `customers` |
| Las solicitudes web sin confirmar se purgan con su factura; las confirmadas no se tocan (RN-40) | `public` |
| Solo `/solicitar` y `/consulta` se pueden incrustar en un iframe, y solo desde los orígenes autorizados (RN-39) | `security` |
| La consulta sin cuenta no revela qué reparaciones existen (RN-37) | `public` |
| Resguardo contable: se guarda, se busca y se audita (RN-38) | `public` |
| La recogida exige la dirección completa; el pedido guarda una copia que no cambia al editar o borrar la libreta; una dirección ajena responde 404; la consulta sin cuenta no muestra la dirección (RN-41) | `requests`, `public` |
| Sin recogida, el correo y las pantallas indican el servicio de transporte y la dirección del taller, o dónde traerla (RN-41) | `requests`, `public` |
| Varias direcciones por cliente, una sola predeterminada, relevo al borrarla, permisos y aislamiento (RN-42) | `customers`, `requests` |
| Perfil del cliente: ve y edita sus datos; el NIF/NIE/CIF se valida con su control, vacío lo quita y repetido da 409 sin revelar de quién; no cambia email, notas, marca ni garantía; domicilio fiscal único; herramienta ajena 404; factura propia que ve el taller (RN-43) | `profile` |
| El código postal da la provincia exacta (52 provincias), los municipios del listado y un 404 limpio si no es español; el listado es coherente (RN-42) | `postal` |
| Catálogos y parámetros editables, con validación y auditoría (RN-30 a RN-32) | `catalogs`, `config` |
| Importar la lista: toma «PVP 2026», guarda copia antes, actualiza lo que cambia, inserta lo nuevo, no toca lo igual, informa filas con error, simula sin cambiar nada, acepta xlsx y csv, rechaza otro formato y permisos (RN-44) | `pricelist` |
| Stock: entradas, salidas, inventario, reservas concurrentes sin duplicar unidades, restricciones de la base, asignación por orden al entrar stock, liberación al bajar por inventario, inactivar (RN-45) | `stock` |
| Presupuesto con la lista: precio y descripción del servidor, producto sin stock bloquea, repuesto sin stock avisa, IVA incluido en el PVP, aprobación que reserva y pasa sola a «pedido de repuestos», instalar/cancelar/entregar, cancelar libera, agregar a mano (RN-44, RN-45) | `catalogQuote` |
| Pedidos a marcas: consolidación por marca idempotente, envío (sin correo, fallo, reenvío), seguimiento, recepción parcial y total que cubre reparaciones, cancelaciones que ajustan el borrador, trabajo diario una vez al día y permisos (RN-46) | `brandOrders` |

**Pendiente de verificación manual (no automatizable aquí):** el aspecto y el comportamiento de las pantallas en un móvil real y en distintos navegadores, la impresión/«Guardar como PDF» del resguardo y del presupuesto, y el formulario incrustado en la web real del taller (con `EMBED_ORIGINS` del dominio definitivo). El recorrido de punta a punta del pedido web con garantía y factura se comprobó en Chrome (iframe de 602 × 644 y móvil de 360 px).
