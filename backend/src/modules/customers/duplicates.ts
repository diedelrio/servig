import { prisma } from '../../lib/prisma.js';
import { HttpError } from '../../lib/http.js';

/**
 * Posibles duplicados de un cliente (RN-48). Se compara por nombre (sin tildes ni mayúsculas y sin importar el orden de las palabras),
 * teléfono (últimos 9 dígitos, así «+34 600…» y «600…» coinciden), email y NIF/CIF, tanto con la ficha como con sus contactos.
 * Solo avisa: la decisión de si es el mismo cliente es de la persona; nunca se fusiona nada solo.
 * Se compara en memoria: un taller tiene miles de fichas como mucho y así no hace falta guardar columnas normalizadas que se desincronicen.
 */
const MAX_ROWS = 50_000;
const MAX_RESULTS = 10;

export type DuplicateReason = 'name' | 'phone' | 'email' | 'taxId';
export type DuplicateCandidate = { id: number; name: string; taxId: string | null; email: string | null; phone: string | null; active: boolean; reasons: DuplicateReason[] };

const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
export const nameKey = (n?: string | null) => (n ? strip(n).split(' ').filter(Boolean).sort().join(' ') : '');
export const phoneKey = (p?: string | null) => {
  const d = (p ?? '').replace(/\D/g, '');
  return d.length < 6 ? '' : d.length > 9 ? d.slice(-9) : d;
};
const emailKey = (e?: string | null) => (e ?? '').trim().toLowerCase();
const taxKey = (t?: string | null) => (t ?? '').replace(/[\s.-]/g, '').toUpperCase();

export type DuplicateProbe = { name?: string | null; phone?: string | null; email?: string | null; taxId?: string | null };

export async function findDuplicates(probe: DuplicateProbe, excludeId?: number): Promise<DuplicateCandidate[]> {
  const nk = nameKey(probe.name).length >= 4 ? nameKey(probe.name) : ''; // un nombre de una o dos letras no dice nada
  const pk = phoneKey(probe.phone);
  const ek = emailKey(probe.email);
  const tk = taxKey(probe.taxId);
  if (!nk && !pk && !ek && !tk) return [];

  const [customers, contacts] = await Promise.all([
    prisma.customer.findMany({ select: { id: true, name: true, taxId: true, email: true, phone: true, active: true }, take: MAX_ROWS }),
    prisma.customerContact.findMany({ select: { customerId: true, email: true, phone: true }, take: MAX_ROWS }),
  ]);
  const byCustomer = new Map<number, { emails: Set<string>; phones: Set<string> }>();
  for (const c of contacts) {
    const e = byCustomer.get(c.customerId) ?? { emails: new Set<string>(), phones: new Set<string>() };
    if (emailKey(c.email)) e.emails.add(emailKey(c.email));
    if (phoneKey(c.phone)) e.phones.add(phoneKey(c.phone));
    byCustomer.set(c.customerId, e);
  }

  const out: DuplicateCandidate[] = [];
  for (const c of customers) {
    if (c.id === excludeId) continue;
    const extra = byCustomer.get(c.id);
    const reasons: DuplicateReason[] = [];
    if (nk && nameKey(c.name) === nk) reasons.push('name');
    if (pk && (phoneKey(c.phone) === pk || extra?.phones.has(pk))) reasons.push('phone');
    if (ek && (emailKey(c.email) === ek || extra?.emails.has(ek))) reasons.push('email');
    if (tk && taxKey(c.taxId) === tk) reasons.push('taxId');
    if (reasons.length) out.push({ ...c, reasons });
  }
  return out.sort((a, b) => b.reasons.length - a.reasons.length || a.name.localeCompare(b.name)).slice(0, MAX_RESULTS);
}

export type DuplicateDecision = { confirmDuplicate?: boolean; duplicateReason?: string };

/**
 * Impide crear o cambiar una ficha que parece repetida salvo que quien lo hace confirme y explique por qué es otro cliente.
 * El NIF/CIF repetido no se evalúa aquí: ya lo rechaza la base de datos (409 DUPLICATE_TAXID). Devuelve los candidatos revisados, para dejarlos en la auditoría.
 */
export async function guardDuplicates(probe: DuplicateProbe, decision: DuplicateDecision, excludeId?: number) {
  const found = (await findDuplicates({ ...probe, taxId: null }, excludeId));
  if (!found.length) return null;
  const reason = decision.duplicateReason?.trim() ?? '';
  if (decision.confirmDuplicate && reason.length >= 5) return { reason, candidates: found.map((c) => c.id) };
  throw Object.assign(new HttpError(409, 'Hay clientes que podrían ser el mismo. Revíselos o confirme que es otro cliente.', 'DUPLICATE_CANDIDATES'), { data: { candidates: found } });
}
