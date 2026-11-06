import { createHash } from 'node:crypto';

/**
 * Registro de facturación al estilo Verifactu (RD 1007/2023): cada factura emitida genera un registro con una huella
 * SHA-256 que encadena la del registro anterior, de modo que alterar o quitar una factura rompe la cadena.
 * La huella se calcula con los campos y el orden de la especificación técnica de la AEAT para el registro de alta.
 * Este módulo solo prepara y comprueba la cadena; el envío a la AEAT y el certificado se añadirán antes de usarlo en real.
 */
const TZ = 'Europe/Madrid';

const parts = (d: Date) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' })
      .formatToParts(d).map((p) => [p.type, p.value]),
  ) as Record<string, string>;

/** Fecha de expedición en España, dd-MM-aaaa. */
export function expeditionDate(d: Date) {
  const p = parts(d);
  return `${p.day}-${p.month}-${p.year}`;
}

/** Instante con huso horario (aaaa-MM-ddTHH:mm:ss+01:00), como exige FechaHoraHusoGenRegistro. */
export function madridTimestamp(d: Date) {
  const p = parts(d);
  const off = p.timeZoneName.replace('GMT', '') || '+00:00';
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off}`;
}

export type RecordFields = {
  issuerTaxId: string; fullNumber: string; issuedOn: string; type: string; taxTotal: string; total: string; previousHash: string | null; recordTimestamp: string;
};

export function recordHash(f: RecordFields) {
  const raw = [
    `IDEmisorFactura=${f.issuerTaxId}`, `NumSerieFactura=${f.fullNumber}`, `FechaExpedicionFactura=${f.issuedOn}`, `TipoFactura=${f.type}`,
    `CuotaTotal=${f.taxTotal}`, `ImporteTotal=${f.total}`, `Huella=${f.previousHash ?? ''}`, `FechaHoraHusoGenRegistro=${f.recordTimestamp}`,
  ].join('&');
  return createHash('sha256').update(raw, 'utf8').digest('hex').toUpperCase();
}

/** Dirección que codifica el QR impreso en la factura para que el cliente la cruce con la AEAT. */
export function verificationUrl(f: { issuerTaxId: string; fullNumber: string; issuedOn: string; total: string }, production: boolean) {
  const host = production ? 'www2.agenciatributaria.gob.es' : 'prewww2.aeat.es';
  const q = new URLSearchParams({ nif: f.issuerTaxId, numserie: f.fullNumber, fecha: f.issuedOn, importe: f.total });
  return `https://${host}/wlpl/TIKE-CONT/ValidarQR?${q}`;
}
