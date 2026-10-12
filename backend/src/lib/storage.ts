import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { env } from './env.js';
import { HttpError } from './http.js';

/**
 * Interfaz mínima de almacenamiento. Hoy usa disco; para S3/R2 se reemplazan estas
 * dos funciones (la clave que devuelve save() es lo único que se guarda en la BD).
 */
const root = () => resolve(env.uploadDir);

export async function save(data: Buffer, ext: string): Promise<string> {
  const key = `${new Date().getFullYear()}/${randomUUID()}.${ext}`;
  const path = join(root(), key);
  await mkdir(join(root(), key.split('/')[0]), { recursive: true });
  await writeFile(path, data);
  return key;
}

/** Borra un archivo; si ya no existe no es un error (p. ej. el volumen se restauró sin él). */
export async function remove(key: string) {
  const path = resolve(root(), key);
  if (!path.startsWith(root())) throw new Error('Ruta de almacenamiento inválida');
  await unlink(path).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; });
}

export async function read(key: string) {
  const path = resolve(root(), key);
  if (!path.startsWith(root())) throw new Error('Ruta de almacenamiento inválida'); // defensa ante claves manipuladas
  // Si el registro existe pero el archivo no (disco restaurado a medias, volumen sin montar…) se responde 404 en vez de fallar a mitad.
  try {
    await access(path);
  } catch {
    throw new HttpError(404, 'El archivo no está disponible', 'FILE_MISSING');
  }
  return createReadStream(path);
}
