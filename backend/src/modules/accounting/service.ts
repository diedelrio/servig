import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { audit } from '../../lib/audit.js';
import { HttpError } from '../../lib/http.js';
import { prisma } from '../../lib/prisma.js';
import * as storage from '../../lib/storage.js';
import { expeditionDate } from '../../lib/verifactu.js';
import { buildZip, type ZipEntry } from '../../lib/zip.js';
import { summaries } from '../invoices/payments.js';
import { summaries as purchaseSummaries } from '../purchases/service.js';

const D = Prisma.Decimal;
const num = (d: Prisma.Decimal | string | number) => Number(new D(d).toFixed(2));
const sumOf = (xs: (Prisma.Decimal | string | number)[]) => xs.reduce<Prisma.Decimal>((a, x) => a.add(new D(x)), new D(0));
/** dd-MM-aaaa (formato de la factura) → aaaa-MM-dd. */
const isoMadrid = (d: Date) => { const [dd, mm, yy] = expeditionDate(d).split('-'); return `${yy}-${mm}-${dd}`; };
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const PAY_STATUS: Record<string, string> = { PENDIENTE: 'Pendiente', PARCIAL: 'Cobro parcial', COBRADA: 'Cobrada', ANULADA: 'Anulada' };
const PUR_STATUS: Record<string, string> = { PENDIENTE: 'Pendiente', PARCIAL: 'Pago parcial', PAGADA: 'Pagada', ANULADA: 'Anulada' };
const METHOD: Record<string, string> = { EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', SEPA: 'Domiciliación SEPA', TRANSFERENCIA: 'Transferencia' };
const TYPE: Record<string, string> = { F1: 'Factura', F2: 'Simplificada', R1: 'Rectificativa' };
const fileSafe = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'x';

export function checkPeriod(from?: string, to?: string) {
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new HttpError(400, 'Indique el periodo (desde y hasta, AAAA-MM-DD)', 'INVALID_PERIOD');
  if (from > to) throw new HttpError(400, 'La fecha inicial es posterior a la final', 'INVALID_PERIOD');
  if ((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000 > 366) throw new HttpError(400, 'El periodo no puede superar un año', 'INVALID_PERIOD');
  return { from, to };
}

/** Todo lo que la gestoría necesita de un periodo: facturas emitidas y recibidas con su IVA, cobros y pagos. */
export async function dataset(from: string, to: string) {
  const wide = { gte: new Date(new Date(from).getTime() - 86_400_000), lte: new Date(new Date(to).getTime() + 2 * 86_400_000) };
  const issued = (await prisma.invoice.findMany({ where: { status: 'EMITIDA', issuedAt: wide }, orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }], include: { rectifies: { select: { fullNumber: true } }, customer: { select: { name: true, taxId: true } } } }))
    .filter((i) => { const d = isoMadrid(i.issuedAt!); return d >= from && d <= to; });
  const paySums = await summaries(prisma, issued);
  const purchases = await prisma.purchaseInvoice.findMany({ where: { voidedAt: null, issuedAt: { gte: new Date(from), lte: new Date(to) } }, orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }], include: { supplier: { select: { name: true, taxId: true } } } });
  const purSums = await purchaseSummaries(prisma, purchases);
  const incoming = await prisma.payment.findMany({ where: { voidedAt: null, paidAt: { gte: new Date(`${from}T00:00:00`), lte: new Date(`${to}T23:59:59.999`) } }, orderBy: [{ paidAt: 'asc' }, { id: 'asc' }], include: { invoice: { select: { fullNumber: true, recipient: true, customer: { select: { name: true } } } } } });
  const outgoing = await prisma.supplierPayment.findMany({ where: { voidedAt: null, paidAt: { gte: new Date(from), lte: new Date(to) } }, orderBy: [{ paidAt: 'asc' }, { id: 'asc' }], include: { purchaseInvoice: { select: { number: true, supplier: { select: { name: true } } } } } });

  const emitidas = issued.flatMap((i) => {
    const rec = i.recipient as { name?: string; taxId?: string } | null;
    const head = { number: i.fullNumber!, date: isoMadrid(i.issuedAt!), type: TYPE[i.type], customer: rec?.name ?? i.customer.name, taxId: rec?.taxId ?? '', rectifies: i.rectifies?.fullNumber ?? '', status: i.type === 'R1' ? '' : PAY_STATUS[paySums.get(i.id)?.status ?? ''] ?? '', hash: i.recordHash ?? '' };
    const breakdown = (i.taxBreakdown as { rate: string; base: string; tax: string }[] | null) ?? [];
    return breakdown.map((b, n) => ({ ...head, rate: Number(b.rate), base: num(b.base), tax: num(b.tax), total: n === 0 ? num(i.total) : null }));
  });
  const recibidas = purchases.map((p) => ({
    date: ymd(p.issuedAt), supplier: p.supplier.name, taxId: p.supplier.taxId ?? '', number: p.number, category: p.category ?? '', base: num(p.subtotal), tax: num(p.taxTotal), withholding: num(p.withholding), total: num(p.total),
    status: PUR_STATUS[purSums.get(p.id)?.status ?? ''] ?? '', hasDoc: !!p.docKey, id: p.id,
  }));
  const cobros = incoming.map((p) => ({ date: ymd(p.paidAt), invoice: p.invoice.fullNumber ?? '', customer: (p.invoice.recipient as { name?: string } | null)?.name ?? p.invoice.customer.name, method: METHOD[p.method], amount: num(p.amount), reference: p.reference ?? '' }));
  const pagos = outgoing.map((p) => ({ date: ymd(p.paidAt), invoice: p.purchaseInvoice.number, supplier: p.purchaseInvoice.supplier.name, method: METHOD[p.method], amount: num(p.amount), reference: p.reference ?? '' }));

  const byRate = new Map<number, { base: Prisma.Decimal; tax: Prisma.Decimal }>();
  for (const r of emitidas) { const c = byRate.get(r.rate) ?? { base: new D(0), tax: new D(0) }; byRate.set(r.rate, { base: c.base.add(r.base), tax: c.tax.add(r.tax) }); }
  const sumBy = (rows: { method: string; amount: number }[]) => Object.fromEntries([...new Set(rows.map((r) => r.method))].map((m) => [m, num(sumOf(rows.filter((r) => r.method === m).map((r) => r.amount)))]));
  const summary = {
    from, to,
    emitidas: { count: new Set(emitidas.map((r) => r.number)).size, base: num(sumOf(emitidas.map((r) => r.base))), tax: num(sumOf(emitidas.map((r) => r.tax))), total: num(sumOf(emitidas.map((r) => r.total ?? 0))), byRate: [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, v]) => ({ rate, base: num(v.base), tax: num(v.tax) })) },
    recibidas: { count: recibidas.length, base: num(sumOf(recibidas.map((r) => r.base))), tax: num(sumOf(recibidas.map((r) => r.tax))), withholding: num(sumOf(recibidas.map((r) => r.withholding))), total: num(sumOf(recibidas.map((r) => r.total))), withoutDocument: recibidas.filter((r) => !r.hasDoc).length },
    cobros: { count: cobros.length, total: num(sumOf(cobros.map((r) => r.amount))), byMethod: sumBy(cobros) },
    pagos: { count: pagos.length, total: num(sumOf(pagos.map((r) => r.amount))), byMethod: sumBy(pagos) },
  };
  return { emitidas, recibidas, cobros, pagos, summary };
}

const EUR = '#,##0.00;[Red]-#,##0.00';
function sheet(wb: ExcelJS.Workbook, name: string, cols: { header: string; key: string; width: number; money?: boolean }[], rows: object[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.money ? { numFmt: EUR } : {} }));
  ws.addRows(rows);
  ws.getRow(1).font = { bold: true };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

export async function workbook(ds: Awaited<ReturnType<typeof dataset>>, docNames: Map<number, string>) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'servig';
  const s = ds.summary;
  const res = wb.addWorksheet('Resumen');
  res.columns = [{ width: 44 }, { width: 16 }, { width: 16 }, { width: 16 }];
  const line = (a: string, b?: string | number, c?: string | number, d?: string | number, bold = false) => { const r = res.addRow([a, b, c, d]); r.font = { bold }; [2, 3, 4].forEach((k) => { if (typeof r.getCell(k).value === 'number') r.getCell(k).numFmt = EUR; }); };
  line(`Periodo ${s.from} a ${s.to}`, undefined, undefined, undefined, true);
  res.addRow([]);
  line('FACTURAS EMITIDAS (IVA repercutido)', 'Base', 'Cuota', undefined, true);
  for (const r of s.emitidas.byRate) line(`IVA ${r.rate} %`, r.base, r.tax);
  line(`Total (${s.emitidas.count} facturas; las rectificativas restan)`, s.emitidas.base, s.emitidas.tax, undefined, true);
  res.addRow([]);
  line('FACTURAS RECIBIDAS (IVA soportado)', 'Base', 'Cuota', 'Retención IRPF', true);
  line(`Total (${s.recibidas.count} facturas)`, s.recibidas.base, s.recibidas.tax, s.recibidas.withholding, true);
  if (s.recibidas.withoutDocument) line(`Facturas recibidas sin archivo adjunto: ${s.recibidas.withoutDocument}`);
  res.addRow([]);
  line('COBROS Y PAGOS DEL PERIODO', 'Cobros', 'Pagos', undefined, true);
  for (const m of [...new Set([...Object.keys(s.cobros.byMethod), ...Object.keys(s.pagos.byMethod)])]) line(m, s.cobros.byMethod[m] ?? 0, s.pagos.byMethod[m] ?? 0);
  line('Total', s.cobros.total, s.pagos.total, undefined, true);
  res.addRow([]);
  line('Importes en euros. Las facturas emitidas son las del registro de facturación de servig; las recibidas, las registradas en Compras.');

  sheet(wb, 'Emitidas', [
    { header: 'Nº factura', key: 'number', width: 20 }, { header: 'Fecha', key: 'date', width: 12 }, { header: 'Tipo', key: 'type', width: 14 }, { header: 'Cliente', key: 'customer', width: 30 }, { header: 'NIF cliente', key: 'taxId', width: 14 },
    { header: 'Tipo IVA %', key: 'rate', width: 10 }, { header: 'Base imponible', key: 'base', width: 16, money: true }, { header: 'Cuota IVA', key: 'tax', width: 14, money: true }, { header: 'Total factura', key: 'total', width: 14, money: true },
    { header: 'Rectifica a', key: 'rectifies', width: 20 }, { header: 'Estado de cobro', key: 'status', width: 16 }, { header: 'Huella (registro de facturación)', key: 'hash', width: 40 },
  ], ds.emitidas);
  sheet(wb, 'Recibidas', [
    { header: 'Fecha', key: 'date', width: 12 }, { header: 'Proveedor', key: 'supplier', width: 30 }, { header: 'NIF proveedor', key: 'taxId', width: 14 }, { header: 'Nº factura', key: 'number', width: 20 }, { header: 'Categoría', key: 'category', width: 24 },
    { header: 'Base imponible', key: 'base', width: 16, money: true }, { header: 'Cuota IVA', key: 'tax', width: 14, money: true }, { header: 'Retención IRPF', key: 'withholding', width: 14, money: true }, { header: 'Total a pagar', key: 'total', width: 14, money: true },
    { header: 'Estado de pago', key: 'status', width: 16 }, { header: 'Archivo', key: 'file', width: 48 },
  ], ds.recibidas.map((r) => ({ ...r, file: docNames.get(r.id) ?? '' })));
  sheet(wb, 'Cobros', [{ header: 'Fecha', key: 'date', width: 12 }, { header: 'Factura', key: 'invoice', width: 20 }, { header: 'Cliente', key: 'customer', width: 30 }, { header: 'Forma de pago', key: 'method', width: 20 }, { header: 'Importe', key: 'amount', width: 14, money: true }, { header: 'Referencia', key: 'reference', width: 40 }], ds.cobros);
  sheet(wb, 'Pagos', [{ header: 'Fecha', key: 'date', width: 12 }, { header: 'Factura del proveedor', key: 'invoice', width: 20 }, { header: 'Proveedor', key: 'supplier', width: 30 }, { header: 'Forma de pago', key: 'method', width: 20 }, { header: 'Importe', key: 'amount', width: 14, money: true }, { header: 'Referencia', key: 'reference', width: 40 }], ds.pagos);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const streamToBuffer = async (s: AsyncIterable<Buffer | string>) => { const c: Buffer[] = []; for await (const x of s) c.push(Buffer.from(x)); return Buffer.concat(c); };

/** Libros en una hoja de cálculo (xlsx) o, con `zip`, el mismo libro más las facturas recibidas en PDF/imagen. */
export async function exportPeriod(userId: number, from: string, to: string, format: 'xlsx' | 'zip') {
  const ds = await dataset(from, to);
  const docNames = new Map<number, string>();
  const entries: ZipEntry[] = [];
  if (format === 'zip') {
    const docs = await prisma.purchaseInvoice.findMany({ where: { id: { in: ds.recibidas.filter((r) => r.hasDoc).map((r) => r.id) } }, select: { id: true, docKey: true, docName: true, docMime: true, issuedAt: true, number: true, supplier: { select: { name: true } } } });
    for (const d of docs) {
      const ext = d.docMime === 'application/pdf' ? 'pdf' : d.docMime === 'image/png' ? 'png' : d.docMime === 'image/webp' ? 'webp' : 'jpg';
      const name = `recibidas/${ymd(d.issuedAt)}_${fileSafe(d.supplier.name)}_${fileSafe(d.number)}.${ext}`;
      try { entries.push({ name, data: await streamToBuffer(await storage.read(d.docKey!)) }); docNames.set(d.id, name); } catch { /* el archivo no está en el disco: queda sin ruta en la hoja */ }
    }
  }
  const book = await workbook(ds, docNames);
  await audit('ACCOUNTING_EXPORTED', 'Accounting', `${from}_${to}`, userId, { format, emitidas: ds.summary.emitidas.count, recibidas: ds.summary.recibidas.count });
  const base = `gestoria_${from}_${to}`;
  if (format === 'xlsx') return { filename: `${base}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: book };
  return { filename: `${base}.zip`, mime: 'application/zip', data: buildZip([{ name: `${base}.xlsx`, data: book }, ...entries]) };
}
