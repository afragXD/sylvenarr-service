import { mkdir, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

import { config } from '../config';

const ALLOWED_EXT = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif', '.avif']);

/**
 * Корень volume (прод: `/app/static`, локально: `./static`).
 */
export function staticRoot(): string {
  return config.STATIC_ROOT;
}

/**
 * Безопасное имя файла: только [a-z0-9._-], без path traversal.
 */
export function sanitizeImageFileName(originalName: string): string | null {
  const base = originalName.split(/[/\\]/).pop() ?? '';
  const ext = extname(base).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    return null;
  }
  const stem = base
    .slice(0, base.length - ext.length)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  if (!stem || !/[a-z0-9]/.test(stem)) {
    return null;
  }
  return `${stem}${ext}`;
}

export type SaveStaticImageOptions = {
  /** Относительно STATIC_ROOT, например `images/scenes` */
  readonly subdir: string;
  /** Публичный префикс URL, например `/static/images/scenes` */
  readonly urlPrefix: string;
  readonly maxBytes: number;
  /** Опциональное сжатие в WebP через `cwebp` (например, для аватаров). */
  readonly compressWebp?: {
    readonly maxWidth: number;
    readonly quality?: number;
  };
};

async function tryCompressToWebp(
  inputPath: string,
  outputPath: string,
  maxWidth: number,
  quality: number
): Promise<boolean> {
  try {
    const proc = Bun.spawn(
      [
        'cwebp',
        '-quiet',
        '-q',
        String(quality),
        '-m',
        '4',
        '-resize',
        String(maxWidth),
        '0',
        inputPath,
        '-o',
        outputPath,
      ],
      { stdout: 'ignore', stderr: 'ignore' }
    );
    const code = await proc.exited;
    if (code !== 0) {
      await rm(outputPath, { force: true }).catch(() => undefined);
      return false;
    }
    const outFile = Bun.file(outputPath);
    if ((await outFile.exists()) && outFile.size > 0) {
      return true;
    }
    await rm(outputPath, { force: true }).catch(() => undefined);
    return false;
  } catch {
    await rm(outputPath, { force: true }).catch(() => undefined);
    return false;
  }
}

/**
 * Пишет картинку на volume. Возвращает публичный путь.
 */
export async function saveStaticImage(
  file: File,
  options: SaveStaticImageOptions
): Promise<{ ok: true; url: string; fileName: string } | { ok: false; message: string }> {
  if (file.size <= 0) {
    return { ok: false, message: 'Пустой файл' };
  }
  if (file.size > options.maxBytes) {
    const mb = Math.round(options.maxBytes / (1024 * 1024));
    return { ok: false, message: `Файл больше ${mb} МБ` };
  }
  const type = file.type || '';
  if (type && !type.startsWith('image/')) {
    return { ok: false, message: 'Нужен файл изображения' };
  }
  const safeName = sanitizeImageFileName(file.name);
  if (!safeName) {
    return { ok: false, message: 'Недопустимое имя или расширение (webp/png/jpg/gif/avif)' };
  }
  const stamp = Date.now().toString(36);
  let fileName = `${stamp}-${safeName}`;
  const dir = join(staticRoot(), ...options.subdir.split('/').filter(Boolean));
  await mkdir(dir, { recursive: true });
  const bytes = Buffer.from(await file.arrayBuffer());
  const rawPath = join(dir, fileName);
  await writeFile(rawPath, bytes);

  const ext = extname(fileName).toLowerCase();
  if (options.compressWebp && ext !== '.gif') {
    const stem = fileName.slice(0, fileName.length - ext.length);
    const webpName = `${stem}.webp`;
    const webpPath = join(dir, webpName);
    const tmpOut = ext === '.webp' ? join(dir, `${stem}.opt.webp`) : webpPath;
    const ok = await tryCompressToWebp(
      rawPath,
      tmpOut,
      options.compressWebp.maxWidth,
      options.compressWebp.quality ?? 82
    );
    if (ok) {
      if (tmpOut !== rawPath) {
        const compressedBytes = await Bun.file(tmpOut).arrayBuffer();
        await rm(rawPath, { force: true }).catch(() => undefined);
        await writeFile(webpPath, Buffer.from(compressedBytes));
        if (tmpOut !== webpPath) {
          await rm(tmpOut, { force: true }).catch(() => undefined);
        }
      }
      fileName = webpName;
    }
  }

  const prefix = options.urlPrefix.replace(/\/$/, '');
  return {
    ok: true,
    url: `${prefix}/${fileName}`,
    fileName,
  };
}
