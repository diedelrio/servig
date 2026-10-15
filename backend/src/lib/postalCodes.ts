import postalData from '../data/postal-es.json' with { type: 'json' };

/**
 * Autocompletado de direcciones: del código postal a la provincia y los municipios.
 *  - Provincia: se deduce EXACTAMENTE de las dos primeras cifras del código postal (códigos de provincia del INE); no depende de ningún dato externo.
 *  - Municipios: del listado de GeoNames empaquetado en src/data (ver POSTAL-ES-NOTICE.md; CC BY 4.0). Un código puede servir a varios.
 * Todo se resuelve en el propio servidor: sin servicios de terceros, sin enviar nada fuera y sin necesitar red.
 */
const PROVINCES: Record<string, string> = {
  '01': 'Álava', '02': 'Albacete', '03': 'Alicante', '04': 'Almería', '05': 'Ávila', '06': 'Badajoz', '07': 'Baleares', '08': 'Barcelona',
  '09': 'Burgos', '10': 'Cáceres', '11': 'Cádiz', '12': 'Castellón', '13': 'Ciudad Real', '14': 'Córdoba', '15': 'A Coruña', '16': 'Cuenca',
  '17': 'Girona', '18': 'Granada', '19': 'Guadalajara', '20': 'Guipúzcoa', '21': 'Huelva', '22': 'Huesca', '23': 'Jaén', '24': 'León',
  '25': 'Lleida', '26': 'La Rioja', '27': 'Lugo', '28': 'Madrid', '29': 'Málaga', '30': 'Murcia', '31': 'Navarra', '32': 'Ourense',
  '33': 'Asturias', '34': 'Palencia', '35': 'Las Palmas', '36': 'Pontevedra', '37': 'Salamanca', '38': 'Santa Cruz de Tenerife', '39': 'Cantabria',
  '40': 'Segovia', '41': 'Sevilla', '42': 'Soria', '43': 'Tarragona', '44': 'Teruel', '45': 'Toledo', '46': 'Valencia', '47': 'Valladolid',
  '48': 'Vizcaya', '49': 'Zamora', '50': 'Zaragoza', '51': 'Ceuta', '52': 'Melilla',
};

const CITIES = postalData as Record<string, string[]>;

export type PostalInfo = { postalCode: string; province: string; cities: string[] };

/** null si no es un código postal español válido (5 cifras y provincia 01–52). Un código válido que no figura en el listado devuelve la provincia y ninguna localidad. */
export function lookupPostalCode(code: string): PostalInfo | null {
  if (!/^\d{5}$/.test(code)) return null;
  const province = PROVINCES[code.slice(0, 2)];
  if (!province) return null;
  return { postalCode: code, province, cities: CITIES[code] ?? [] };
}

export const provinceCount = () => Object.keys(PROVINCES).length;
export const knownPostalCodes = () => Object.keys(CITIES);
