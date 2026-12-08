import { invoke } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { Zip, ZipPassThrough } from 'fflate';
import { fileStem } from '../../../../packages/project';
import { projectedRenderer } from '../../../../packages/renderer';
import { uid, type FeatureCollection, type Shot } from '../../../../packages/scene';
import { desktop, download, headerPath } from './platform';

export type Format = 'png' | 'png-sequence' | 'prores4444' | 'h264';
type Options = {
  format: Format;
  shot: Shot;
  sources: Map<string, FeatureCollection>;
  frame: number;
  first: number;
  last: number;
  pass?: string;
  signal: AbortSignal;
  progress: (done: number, total: number, encoding?: boolean) => void;
};
const png = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob((image) => image ? resolve(image) : reject(new Error('The output canvas could not encode PNG.')), 'image/png');
});
const yieldFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
export async function exportShot(options: Options) {
  const { signal, progress, sources, pass, format } = options;
  const shot = structuredClone(options.shot);
  const native = desktop();
  const stem = fileStem(shot.name);
  const extension = ({ png: 'png', 'png-sequence': 'png-sequence', prores4444: 'mov', h264: 'mp4' })[format];
  const isStill = format === 'png';
  const frames = isStill ? 1 : options.last - options.first + 1;
  if (frames < 1) throw new Error('The export range is empty.');
  const destination = native ? await save({
    defaultPath: stem + '.' + extension, filters: [{ name: 'Export destination', extensions: [extension] }]
  }) : null;
  if (native && !destination) return false;
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  canvas.width = shot.width;
  canvas.height = shot.height;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) throw new Error('The requested composition size exceeds the canvas limit.');
  ctx.fillRect(shot.width - 1, shot.height - 1, 1, 1);
  if (ctx.getImageData(shot.width - 1, shot.height - 1, 1, 1).data[3] !== 255) {
    throw new Error('This WebView cannot render a canvas at the requested resolution.');
  }
  await document.fonts.load('500 16px "Inter Variable"');
  await document.fonts.ready;
  const renderer = projectedRenderer(sources);
  const id = uid();
  const zipped: ArrayBuffer[] = [];
  let archive: Zip | undefined;
  let archiveBytes = 0;
  let nativeStarted = false;
  const cancel = () => { if (nativeStarted) void invoke('cancel_render', { id }).catch(() => undefined); };
  signal.addEventListener('abort', cancel);
  try {
    if (native && !isStill) {
      await invoke('start_render', { settings: { id, destination, format, width: shot.width, height: shot.height, ...shot.rate, frames, firstFrame: options.first } });
      nativeStarted = true;
    } else if (!isStill) {
      archive = new Zip((error, bytes) => {
        if (error) throw error;
        archiveBytes += bytes.length;
        if (archiveBytes > 512 * 1024 * 1024) throw new Error('The browser sequence exceeds the 512 MiB archive limit. Shorten the range or use the desktop build.');
        zipped.push(bytes.slice().buffer);
      });
    }
    progress(0, frames);
    for (let i = 0; i < frames; i++) {
      signal.throwIfAborted();
      const frame = isStill ? options.frame : options.first + i;
      renderer.render(ctx, shot.width, shot.height, shot, frame, { pass });
      if (format === 'h264') {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#0c141e';
        ctx.fillRect(0, 0, shot.width, shot.height);
        ctx.restore();
      }
      const image = await png(canvas);
      signal.throwIfAborted();
      if (isStill) {
        if (native) {
          await invoke('write_png', await image.arrayBuffer(), { headers: { 'project-path': headerPath(destination!) } });
        } else download(image, stem + '.png');
      } else {
        const bytes = await image.arrayBuffer();
        if (native) await invoke('push_frame', bytes, { headers: { 'frame-job': id, 'frame-index': String(i) } });
        else zipFile(archive!, 'frame_' + String(i).padStart(6, '0') + '.png', new Uint8Array(bytes));
      }
      progress(i + 1, frames);
      await yieldFrame();
    }
    signal.throwIfAborted();
    if (nativeStarted) {
      progress(frames, frames, true);
      await invoke('finish_render', { id });
      nativeStarted = false;
    }
    if (archive) {
      zipFile(archive, 'sequence.json', new TextEncoder().encode(JSON.stringify({
        firstFrame: options.first, frameCount: frames, width: shot.width, height: shot.height, frameRate: shot.rate,
        alpha: 'straight, where present'
      }, null, 2)));
      archive.end();
      download(new Blob(zipped, { type: 'application/zip' }), stem + ' PNG sequence.zip');
    }
    return true;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (nativeStarted) await invoke('cancel_render', { id }).catch(() => undefined);
    archive?.terminate();
    canvas.width = canvas.height = 1;
  }
}
function zipFile(zip: Zip, name: string, bytes: Uint8Array) {
  const file = new ZipPassThrough(name);
  zip.add(file);
  file.push(bytes, true);
}
