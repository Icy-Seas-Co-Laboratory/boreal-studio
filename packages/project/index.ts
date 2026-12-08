import { projectSchema, type Project } from '../scene';

export const projectLimit = 50 * 1024 * 1024;
export function parseProject(text: string): Project {
  if (new Blob([text]).size > projectLimit) throw new Error('Project exceeds the 50 MiB size limit.');
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('This file does not contain valid project JSON.'); }
  const result = projectSchema.safeParse(migrate(raw));
  if (!result.success) {
    throw new Error(result.error.issues.slice(0, 4).map((issue) => issue.path.join('.') + ' — ' + issue.message).join('\n'));
  }
  return result.data;
}
function migrate(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || !('schemaVersion' in raw)) return raw;
  if (raw.schemaVersion === 1) return raw;
  if (raw.schemaVersion === 0 && 'shot' in raw && raw.shot && typeof raw.shot === 'object' && 'id' in raw.shot) {
    return { ...raw, schemaVersion: 1, activeShot: raw.shot.id, shots: [raw.shot] };
  }
  throw new Error('Unsupported project schema version: ' + String(raw.schemaVersion));
}
export function serializeProject(project: Project) {
  return JSON.stringify(projectSchema.parse(project), null, 2);
}
export const fileStem = (name: string) => name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'Boreal Studio';
