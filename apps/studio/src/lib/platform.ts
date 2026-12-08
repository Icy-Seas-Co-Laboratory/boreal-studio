import { invoke, isTauri } from '@tauri-apps/api/core';
import { open, save, confirm } from '@tauri-apps/plugin-dialog';
import { fileStem, parseProject, serializeProject } from '../../../../packages/project';
import type { Project } from '../../../../packages/scene';

export const desktop = () => isTauri();
export const encoderStatus = () => desktop() ? invoke<{ available: boolean }>('encoder_status') : Promise.resolve({ available: false });
export const approveDiscard = (message: string) => desktop() ? confirm(message, { kind: 'warning' }) : Promise.resolve(window.confirm(message));
export async function openNativeProject(path?: string) {
  const input = path ?? await open({ multiple: false, filters: [{ name: 'Boreal Studio project', extensions: ['boreal'] }] });
  if (!input || Array.isArray(input)) return;
  const text = await invoke<string>('read_project', { path: input });
  return { project: parseProject(text), path: input };
}
export async function saveProject(project: Project, path?: string) {
  const text = serializeProject(project);
  const name = fileStem(project.name) + '.boreal';
  if (desktop()) {
    const destination = path ?? await save({ defaultPath: name, filters: [{ name: 'Boreal Studio project', extensions: ['boreal'] }] });
    if (!destination) return;
    await invoke('write_project', new TextEncoder().encode(text), { headers: { 'project-path': headerPath(destination) } });
    return { path: destination };
  }
  download(new Blob([text], { type: 'application/json' }), name);
  return { path: undefined };
}
export function headerPath(path: string) {
  return JSON.stringify(path).replace(/[^\x20-\x7e]/g, (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}
export function download(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const anchor = Object.assign(document.createElement('a'), { href, download: name });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
