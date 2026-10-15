/**
 * DNI, NIE y CIF/NIF de empresas (España), con su dígito o letra de control. Sirve para los datos fiscales que el cliente completa
 * en su perfil (RN-43); en el alta hecha por el personal sigue valiendo cualquier identificador (clientes extranjeros, casos especiales).
 */
const DNI_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';

/** Sin espacios, puntos ni guiones y en mayúsculas (igual que se guarda en la ficha). */
export const normalizeTaxId = (v: string) => v.replace(/[\s.-]/g, '').toUpperCase();

export function isValidSpanishTaxId(raw: string): boolean {
  const v = normalizeTaxId(raw);
  // DNI: 8 cifras + letra (resto de dividir por 23)
  if (/^[0-9]{8}[A-Z]$/.test(v)) return DNI_LETTERS[Number(v.slice(0, 8)) % 23] === v[8];
  // NIE: X/Y/Z (0/1/2) + 7 cifras + letra
  if (/^[XYZ][0-9]{7}[A-Z]$/.test(v)) return DNI_LETTERS[Number('XYZ'.indexOf(v[0]) + v.slice(1, 8)) % 23] === v[8];
  // CIF: tipo de entidad + 7 cifras + control (cifra o letra según el tipo)
  const m = /^([ABCDEFGHJNPQRSUVW])([0-9]{7})([0-9A-J])$/.exec(v);
  if (!m) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = Number(m[2][i]);
    if (i % 2 === 0) { const x = d * 2; sum += Math.floor(x / 10) + (x % 10); } else sum += d;
  }
  const control = (10 - (sum % 10)) % 10;
  const letter = 'JABCDEFGHI'[control];
  if ('PQRSNW'.includes(m[1])) return m[3] === letter; // entidades públicas, extranjeras y asociaciones: letra
  if ('ABEH'.includes(m[1])) return m[3] === String(control); // sociedades, comunidades…: cifra
  return m[3] === letter || m[3] === String(control);
}
