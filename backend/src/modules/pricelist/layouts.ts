/**
 * Formatos (layouts) de los archivos de lista de precios (RN-44). Cada lista tiene el suyo; al importar se elige cuál.
 * Para cambiar de año (p. ej. «PVP 2027») basta editar el encabezado y el campo en estas definiciones: el resto del código no lo sabe.
 */
export type Kind = 'PARTS' | 'PRODUCTS';
export type ColType = 'text' | 'money';
export type Column = {
  /** Encabezado esperado en la primera fila del archivo (sin distinguir mayúsculas, acentos ni espacios de más). */
  header: string
  /** Campo de la base de datos que rellena. */
  field: string
  type: ColType
  /** El encabezado debe existir y la celda no puede estar vacía. */
  required: boolean
  max?: number
  /** Otros encabezados que se aceptan para la misma columna. */
  aliases?: string[]
};
export type Layout = {
  kind: Kind
  label: string
  /** Campo que identifica la fila (clave de la lista). */
  keyField: 'material' | 'code'
  /** Campo del que sale el precio que se usa en los presupuestos. */
  priceField: 'price'
  /** Nombre del campo «descriptivo» que se muestra en los informes. */
  nameField: 'nameEs' | 'name'
  columns: Column[]
};

export const LAYOUTS: Record<Kind, Layout> = {
  // Repuestos: Material, ES, PT, EN, EAN, Brand, PVP 2025, Bandprice 2026, PVP 2026. El precio es la columna «PVP 2026».
  PARTS: {
    kind: 'PARTS', label: 'Repuestos', keyField: 'material', priceField: 'price', nameField: 'nameEs',
    columns: [
      { header: 'Material', field: 'material', type: 'text', required: true, max: 60 },
      { header: 'ES', field: 'nameEs', type: 'text', required: true, max: 300 },
      { header: 'PT', field: 'namePt', type: 'text', required: false, max: 300 },
      { header: 'EN', field: 'nameEn', type: 'text', required: false, max: 300 },
      { header: 'EAN', field: 'ean', type: 'text', required: false, max: 20 },
      { header: 'Brand', field: 'brandName', type: 'text', required: true, max: 80 },
      { header: 'PVP 2025', field: 'pricePrev', type: 'money', required: false },
      { header: 'Bandprice 2026', field: 'bandPrice', type: 'money', required: false },
      { header: 'PVP 2026', field: 'price', type: 'money', required: true },
    ],
  },
  // Productos (definido por el taller): Código, Descripción, Marca, Categoría, EAN, Coste, PVP. El precio es la columna «PVP».
  PRODUCTS: {
    kind: 'PRODUCTS', label: 'Productos', keyField: 'code', priceField: 'price', nameField: 'name',
    columns: [
      { header: 'Código', field: 'code', type: 'text', required: true, max: 60, aliases: ['Codigo', 'SKU', 'Referencia'] },
      { header: 'Descripción', field: 'name', type: 'text', required: true, max: 300, aliases: ['Descripcion', 'Nombre'] },
      { header: 'Marca', field: 'brandName', type: 'text', required: true, max: 80, aliases: ['Brand'] },
      { header: 'Categoría', field: 'category', type: 'text', required: false, max: 80, aliases: ['Categoria', 'Familia'] },
      { header: 'EAN', field: 'ean', type: 'text', required: false, max: 20 },
      { header: 'Coste', field: 'cost', type: 'money', required: false, aliases: ['Costo', 'Precio de compra'] },
      { header: 'PVP', field: 'price', type: 'money', required: true, aliases: ['Precio', 'PVP 2026'] },
    ],
  },
};

export const KIND_BY_SLUG: Record<string, Kind> = { parts: 'PARTS', products: 'PRODUCTS' };

/** Sin acentos, en minúscula y con un solo espacio entre palabras: «Código  Material» ≈ «codigo material». */
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Campos que se guardan por lista (sin los de control: id, active, fechas). */
export const DATA_FIELDS: Record<Kind, { text: string[]; money: string[] }> = {
  PARTS: { text: ['material', 'nameEs', 'namePt', 'nameEn', 'ean', 'brandName'], money: ['pricePrev', 'bandPrice', 'price'] },
  PRODUCTS: { text: ['code', 'name', 'ean', 'brandName', 'category'], money: ['cost', 'price'] },
};
