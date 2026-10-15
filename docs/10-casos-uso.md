# 10 · Casos de uso

**CU-01 Registrarse y activar cuenta** (Visitante): registro → email → enlace → ACTIVE → login.

**CU-02 Recuperar contraseña** (Usuario): email → mensaje genérico → enlace → nueva contraseña → sesiones revocadas.

**CU-03 Recepcionar herramienta** (RECEPCION): buscar/crear cliente → buscar/crear herramienta → declarar avería, estado, accesorios, fotos → generar REP-… → imprimir resguardo → email al cliente.

**CU-04 Diagnosticar y presupuestar** (TECNICO): EN_REVISION → diagnóstico → presupuesto BORRADOR → enviar → PRESUPUESTO_PENDIENTE_APROBACION → email con enlace.

**CU-05 Decidir presupuesto** (CLIENTE): abrir enlace o portal → ver detalle → aprobar/rechazar → se registra decisión, IP, origen → notifica al taller.

**CU-06 Reparar** (TECNICO): aprobado → (pedir repuestos → recibir) → EN_REPARACION → REPARADO → LISTO_PARA_RETIRAR → email.

**CU-07 Entregar** (RECEPCION): LISTO_PARA_RETIRAR → ENTREGADO con comentario.

**CU-08 Consultar estado** (CLIENTE): portal con timeline y documentos.

**CU-09 Administrar usuarios** (ADMIN): crear personal, asignar rol, desactivar.

**CU-10 Operar el taller** (todos los de personal): dashboard y búsqueda.

**CU-11 Pedir una reparación desde el portal** (CLIENTE): elegir o dar de alta una herramienta propia → describir la avería → queda `SOLICITADA` con presupuesto obligatorio → correo de confirmación; puede cancelarla mientras siga así. Al traer la herramienta, RECEPCION registra la recepción (→ RECIBIDO).

**CU-12 Pedir una reparación desde la web, sin cuenta** (Visitante, también dentro de un iframe de la web del taller): paso 1 nombre o razón social, email y teléfono (obligatorios) → paso 2 herramienta (marca, tipo, modelo, serie) y, si está en garantía, fecha de compra y copia de la factura, con la leyenda de que el personal revisará la documentación y la validará con la marca → paso 3 avería y observaciones → correo con enlace → al confirmar se crea la ficha, la herramienta (con su factura) y la reparación `SOLICITADA`, y llega el enlace de consulta. Se puede volver a cualquier paso anterior sin perder lo escrito.

**CU-13 Consultar una reparación sin cuenta** (Visitante, también embebido): nº de resguardo + email → mensaje genérico → correo con un enlace temporal de solo lectura (estado, herramienta y seguimiento, sin importes ni documentos). Si hay presupuesto pendiente, avisa de que se decide con usuario.

**CU-14 Validar la garantía declarada** (RECEPCION/TECNICO/ADMIN): en el detalle de la reparación ven "garantía declarada por el cliente (pendiente de validar con la marca)", la fecha de compra y la factura; revisan la documentación y lo confirman con la marca. *Hoy la confirmación es manual: el sistema aún no tiene una acción para pasar de «declarada» a «validada».*

**CU-15 Adjuntar la factura de compra** (RECEPCION/ADMIN): al registrar o editar una herramienta (en la recepción o en la ficha del cliente) se adjunta la factura; queda visible en la herramienta, la ficha del cliente, el detalle de la reparación y el portal del cliente dueño.

**CU-16 Configurar el taller** (ADMIN): catálogos de marcas/tipos/modelos, parámetros del negocio y del sistema.

**CU-17 Elegir cómo llega la herramienta** (Visitante o CLIENTE): en la web pública, el interruptor «¿Quiere que recojamos la herramienta?» del paso 1 (con domicilio) o, sin recogida, el servicio de transporte y la dirección del taller; en el portal, al pedir la reparación confirma si la recogemos en su dirección predeterminada, en otra de su libreta o en una nueva, si la envía con un transporte o si la lleva al taller.

**CU-18 Recoger una herramienta a domicilio** (RECEPCION/ADMIN): ve el contador «Recogidas a domicilio por hacer» → abre el pedido → contacta con el cliente para acordar día y hora → recoge → registra la recepción (SOLICITADA → RECIBIDO).

**CU-20 Autogestionar el perfil** (CLIENTE): en «Mi perfil» corrige su nombre y teléfono, completa sus datos fiscales (razón social, NIF/CIF, domicilio fiscal), administra sus direcciones, consulta sus herramientas con su garantía y factura (corrige serie y fecha de compra, adjunta la factura) y pide una reparación con la herramienta ya elegida; cambia su contraseña por correo.

**CU-19 Gestionar las direcciones de un cliente** (RECEPCION/ADMIN en la ficha; CLIENTE en su perfil): agregar, editar, marcar la predeterminada y eliminar. Al escribir el código postal se completan la provincia y la localidad (o se ofrecen los municipios si el código sirve a varios).

**CU-21 Actualizar la lista de precios** (ADMIN): Administración → Lista de precios → Importar desde Excel → elige Repuestos o Productos → sube el archivo → **Simular** para ver cuántos registros se crean, cambian o fallan → **Importar**. El sistema guarda antes una copia de la lista vigente, actualiza lo que cambió e inserta lo nuevo; las filas con error se listan para corregirlas.

**CU-22 Presupuestar con repuestos de la lista** (TECNICO): en el presupuesto elige «+ Repuesto (lista de precios)» o «+ Producto», busca por material, nombre o EAN y lo elige; ve el PVP y el stock disponible y si faltan unidades se le avisa de que se pedirán a la marca.

**CU-23 Aprobación con y sin repuestos en stock** (sistema): el cliente aprueba → se reservan los repuestos; si todo está en stock la reparación queda lista para empezar; si falta alguno pasa sola a «pedido de repuestos a la marca» y lo que falta entra en el próximo pedido.

**CU-24 Pedir a la marca y recibir** (RECEPCION/ADMIN): cada día se consolida y se envía por correo un pedido por marca (o «Generar pedidos ahora»); se anota la confirmación de la marca; al llegar la mercancía «Recibir mercancía» (total o parcial) suma al stock y asigna los repuestos a las reparaciones que esperaban, que ya se pueden poner a reparar.

**CU-25 Gestionar el stock** (RECEPCION/ADMIN): ingresar lo que llega, retirar, corregir tras un inventario, fijar mínimo y ubicación e inactivar lo que ya no se vende.
