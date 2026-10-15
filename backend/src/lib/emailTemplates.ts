import { env } from './env.js';

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const wrap = (body: string) => `<div style="font-family:sans-serif;max-width:480px">${body}</div>`;
const link = (path: string, token: string) => `${env.frontendUrl}${path}?token=${encodeURIComponent(token)}`;

export const verifyEmailMail = (name: string, token: string) => ({
  subject: 'Confirma tu cuenta',
  html: wrap(`<p>Hola ${esc(name)}, bienvenido. Para activar tu cuenta haz clic en el siguiente enlace:</p>
    <p><a href="${link('/verify-email', token)}">Activar cuenta</a></p><p>El enlace vence en 24 horas.</p>`),
});

export const resetPasswordMail = (name: string, token: string) => ({
  subject: 'Recupera tu contraseña',
  html: wrap(`<p>Hola ${esc(name)}, recibimos una solicitud para restablecer tu contraseña:</p>
    <p><a href="${link('/reset-password', token)}">Definir nueva contraseña</a></p>
    <p>El enlace vence en 1 hora. Si no fuiste tú, ignora este mensaje.</p>`),
});

export const inviteMail = (name: string, role: string, token: string) => ({
  subject: 'Te invitamos a Servig',
  html: wrap(`<p>Hola ${esc(name)}, se creó tu cuenta con el rol <b>${esc(role)}</b>. Define tu contraseña para activarla:</p>
    <p><a href="${link('/reset-password', token)}">Definir contraseña</a></p><p>El enlace vence en 72 horas.</p>`),
});

/** Párrafo que explica cómo hacernos llegar la herramienta, según la opción elegida (RN-41). Sin datos de entrega: el texto de siempre. */
export const deliveryHtml = (d?: { method: string; addressText?: string | null; shop: { name: string; address: string; phone: string; transportInfo: string } }) => {
  if (!d || d.method === 'SHOP') {
    const where = d?.shop.address ? `: <b>${esc(d.shop.address)}</b>` : '';
    const tel = d?.shop.phone ? ` (tel. ${esc(d.shop.phone)})` : '';
    return `<p>Traiga la herramienta al taller${where}${tel} para que la recibamos y la revisemos.</p>`;
  }
  if (d.method === 'PICKUP') {
    return `<p><b>Recogida a domicilio:</b> pasaremos a recoger la herramienta por <b>${esc(d.addressText ?? '')}</b>. Nos pondremos en contacto con usted para acordar el día y la hora.</p>`;
  }
  return `<p>Enviará la herramienta con un servicio de transporte. ${esc(d.shop.transportInfo)}${d.shop.address ? ` Dirección del taller: <b>${esc(d.shop.address)}</b>.` : ''}</p>`;
};

export const repairReceivedMail = (name: string, r: { number: string; tool: string; fault: string }) => ({
  subject: `Herramienta recibida · ${r.number}`,
  html: wrap(`<p>Hola ${esc(name)}, hemos recibido su herramienta para diagnóstico.</p>
    <p><b>Reparación:</b> ${r.number}<br><b>Herramienta:</b> ${esc(r.tool)}<br><b>Avería declarada:</b> ${esc(r.fault)}</p>
    <p>Le avisaremos cuando el presupuesto esté disponible. No se realizará ninguna reparación sin su aprobación.</p>`),
});

export const repairRequestedMail = (name: string, r: { number: string; tool: string; fault: string; delivery?: Parameters<typeof deliveryHtml>[0] }) => ({
  subject: `Solicitud de reparación registrada · ${r.number}`,
  html: wrap(`<p>Hola ${esc(name)}, hemos registrado su solicitud de reparación.</p>
    <p><b>Solicitud:</b> ${r.number}<br><b>Herramienta:</b> ${esc(r.tool)}<br><b>Avería indicada:</b> ${esc(r.fault)}</p>
    ${deliveryHtml(r.delivery)}
    <p>Le avisaremos cuando el presupuesto esté disponible; no se realizará ninguna reparación sin su aprobación.</p>`),
});

export const publicRequestConfirmMail = (name: string, token: string, hours: number) => ({
  subject: 'Confirme su solicitud de reparación',
  html: wrap(`<p>Hola ${esc(name)}, recibimos una solicitud de reparación con este correo. Para registrarla confirme que fue usted:</p>
    <p><a href="${link('/solicitud/confirmar', token)}">Confirmar mi solicitud</a></p>
    <p>El enlace vence en ${hours} horas. Si no fue usted, ignore este mensaje: no se registrará nada.</p>`),
});

export const repairStatusLinkMail = (
  name: string,
  r: { number: string; token: string; hours: number; welcome?: boolean; tool?: string; fault?: string; delivery?: Parameters<typeof deliveryHtml>[0] },
) => ({
  subject: r.welcome ? `Solicitud registrada · ${r.number}` : `Consulta de su reparación · ${r.number}`,
  html: wrap(`<p>Hola ${esc(name)}, ${r.welcome ? 'hemos registrado su solicitud de reparación.' : 'este es su enlace para consultar el estado de su reparación.'}</p>
    <p><b>Número de resguardo:</b> ${r.number}${r.tool ? `<br><b>Herramienta:</b> ${esc(r.tool)}` : ''}${r.fault ? `<br><b>Avería indicada:</b> ${esc(r.fault)}` : ''}</p>
    ${r.welcome ? deliveryHtml(r.delivery) : ''}
    <p><a href="${link('/consulta', r.token)}">Ver el estado de mi reparación</a></p>
    <p>El enlace es personal y vence en ${r.hours} horas; puede volver a pedir otro con su número de resguardo y este correo.</p>
    <p>Para aprobar o rechazar un presupuesto necesita un usuario: cree su cuenta con este mismo correo y verá todas sus reparaciones.</p>`),
});

/** El enlace de aprobación (Fase 7) se pasa en approvalUrl; sin él, el correo es solo informativo. */
export const quoteAvailableMail = (name: string, q: { number: string; tool: string; total: string; validUntil: Date; approvalUrl?: string }) => ({
  subject: `Presupuesto disponible · ${q.number}`,
  html: wrap(`<p>Hola ${esc(name)}, ya está disponible el presupuesto de su ${esc(q.tool)} (${esc(q.number)}).</p>
    <p><b>Total (IVA incluido):</b> ${esc(q.total)} €<br><b>Válido hasta:</b> ${q.validUntil.toLocaleDateString('es-ES')}</p>
    ${q.approvalUrl ? `<p><a href="${q.approvalUrl}">Ver el presupuesto</a></p><p>Para aprobarlo o rechazarlo debe iniciar sesión con su usuario (si aún no tiene, cree la cuenta con este mismo email).</p>` : ''}
    <p>No se realizará ninguna reparación sin su aprobación expresa.</p>`),
});

type Decision = 'APROBADO' | 'RECHAZADO';

/** Confirmación al cliente de la decisión que acaba de registrar. */
export const quoteDecisionMail = (name: string, q: { number: string; tool: string; total: string; decision: Decision }) => ({
  subject: `Presupuesto ${q.decision === 'APROBADO' ? 'aprobado' : 'rechazado'} · ${q.number}`,
  html: wrap(
    q.decision === 'APROBADO'
      ? `<p>Hola ${esc(name)}, hemos registrado su aprobación del presupuesto de ${esc(q.tool)} (${esc(q.number)}) por ${esc(q.total)} €.</p>
         <p>Comenzaremos la reparación y le avisaremos cuando esté lista.</p>`
      : `<p>Hola ${esc(name)}, hemos registrado que rechaza el presupuesto de ${esc(q.tool)} (${esc(q.number)}).</p>
         <p>No se realizará ninguna reparación. Nos pondremos en contacto con usted para los siguientes pasos.</p>`,
  ),
});

/** Aviso interno al técnico que envió el presupuesto. */
export const staffQuoteDecisionMail = (name: string, q: { number: string; customer: string; total: string; decision: Decision; comment?: string | null }) => ({
  subject: `El cliente ${q.decision === 'APROBADO' ? 'aprobó' : 'rechazó'} el presupuesto · ${q.number}`,
  html: wrap(`<p>Hola ${esc(name)}, ${esc(q.customer)} ${q.decision === 'APROBADO' ? 'aprobó' : 'rechazó'} el presupuesto de ${esc(q.number)} (${esc(q.total)} €).</p>
    ${q.comment ? `<p>Comentario del cliente: ${esc(q.comment)}</p>` : ''}`),
});

export const repairFinishedMail =(name: string, r: { number: string; tool: string }) => ({
  subject: `Reparación finalizada · ${r.number}`,
  html: wrap(`<p>Hola ${esc(name)}, la reparación de su ${esc(r.tool)} (${esc(r.number)}) ha finalizado.</p>
    <p>En breve le avisaremos cuando esté lista para retirar.</p>`),
});

export const repairReadyMail = (name: string, r: { number: string; tool: string }) => ({
  subject: `Lista para retirar · ${r.number}`,
  html: wrap(`<p>Hola ${esc(name)}, su ${esc(r.tool)} (${esc(r.number)}) está lista para retirar.</p>
    <p>Recuerde traer el resguardo de recepción.</p>`),
});

export const passwordChangedMail =(name: string) => ({
  subject: 'Tu contraseña fue cambiada',
  html: wrap(`<p>Hola ${esc(name)}, tu contraseña se cambió correctamente. Si no fuiste tú, contacta con el taller.</p>`),
});

/** Pedido consolidado de repuestos a una marca (RN-46). No lleva datos de clientes: solo lo que la marca necesita para servirlo. */
export const brandOrderMail = (o: {
  number: string; brand: string; shop: { name: string; address: string; phone: string }; notes?: string | null
  lines: { material: string; ean?: string | null; description: string; quantity: number }[]
}) => ({
  subject: `Pedido de repuestos ${o.number} · ${o.shop.name}`,
  html: `<div style="font-family:sans-serif;max-width:640px">
    <p>Buenos días,</p>
    <p>Les enviamos el pedido <strong>${esc(o.number)}</strong> de repuestos ${esc(o.brand)}. Rogamos confirmen recepción y fecha prevista de entrega, indicando su número de pedido.</p>
    <table style="border-collapse:collapse;width:100%;font-size:14px">
      <thead><tr>${['Material', 'EAN', 'Descripción', 'Cant.'].map((h, i) => `<th style="text-align:${i === 3 ? 'right' : 'left'};border-bottom:2px solid #1d4e89;padding:6px 8px">${h}</th>`).join('')}</tr></thead>
      <tbody>${o.lines.map((l) => `<tr><td style="border-bottom:1px solid #ddd;padding:6px 8px"><strong>${esc(l.material)}</strong></td><td style="border-bottom:1px solid #ddd;padding:6px 8px">${esc(l.ean ?? '')}</td><td style="border-bottom:1px solid #ddd;padding:6px 8px">${esc(l.description)}</td><td style="border-bottom:1px solid #ddd;padding:6px 8px;text-align:right">${l.quantity}</td></tr>`).join('')}</tbody>
    </table>
    ${o.notes ? `<p><strong>Observaciones:</strong> ${esc(o.notes)}</p>` : ''}
    <p>Gracias.<br>${esc(o.shop.name)}${o.shop.phone ? `<br>Tel. ${esc(o.shop.phone)}` : ''}${o.shop.address ? `<br>${esc(o.shop.address)}` : ''}</p>
  </div>`,
});
