export const normalizeIban = (v: string) => v.replace(/\s+/g, '').toUpperCase();

/** IBAN válido por estructura y dígitos de control (módulo 97); para España exige además sus 24 caracteres. */
export function isValidIban(raw: string): boolean {
  const iban = normalizeIban(raw);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith('ES') && iban.length !== 24) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) rem = Number(`${rem}${/\d/.test(ch) ? ch : ch.charCodeAt(0) - 55}`) % 97;
  return rem === 1;
}

/** Hasta el último cuarteto, para mostrar la cuenta sin enseñarla entera. */
export const maskIban = (iban: string) => `${iban.slice(0, 4)} •••• •••• ${iban.slice(-4)}`;
