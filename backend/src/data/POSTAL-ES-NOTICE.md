# Códigos postales de España (autocompletado de direcciones)

`postal-es.json` relaciona cada código postal con los municipios que lo usan. Se genera con `scripts/build-postal-es.mjs`
a partir del listado de códigos postales de **GeoNames** (https://www.geonames.org/, https://download.geonames.org/export/zip/ES.zip),
descargado el 15-oct-2026 (37.867 filas → 11.150 códigos postales).

- **Licencia:** Creative Commons Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/). Atribución: «Datos de códigos
  postales: GeoNames (geonames.org), CC BY 4.0».
- **Garantía:** los datos se publican «tal cual», sin garantía de exactitud ni de que estén al día. El autocompletado es una
  ayuda: la persona siempre puede corregir el municipio y la provincia a mano.
- **Provincia:** no sale de este archivo; se deduce de las dos primeras cifras del código postal (códigos de provincia del INE),
  ver `src/lib/postalCodes.ts`.
- **Actualizar:** descargar y descomprimir `ES.zip` y ejecutar `node scripts/build-postal-es.mjs ruta/a/ES.txt`.

Correos (operador postal) no ofrece una API pública y gratuita para esta consulta: distribuye estos datos bajo licencia de pago.
