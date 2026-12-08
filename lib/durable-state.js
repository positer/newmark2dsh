import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Reload before each mutation: component disposal/reload must not overwrite newer state.
// Cache parsed snapshots in memory and validate via (mtimeMs, size) so hot-path reads avoid
// repeatedly parsing multi-hundred-KB JSON while external edits still take effect immediately.
export function durableState(file, initial, { compact = false } = {}) {
  let cached = null;
  const load = () => {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (error) {
      if (error.code === 'ENOENT') {
        cached = null;
        return null;
      }
      throw error;
    }
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.data;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      cached = { mtimeMs: stat.mtimeMs, size: stat.size, data: parsed };
      return parsed;
    } catch (error) {
      if (error.code === 'ENOENT') {
        cached = null;
        return null;
      }
      throw error;
    }
  };
  const peek = () => {
    const data = load();
    return data === null ? structuredClone(initial) : data;
  };
  const read = () => {
    const data = load();
    return data === null ? structuredClone(initial) : structuredClone(data);
  };
  return {
    peek,
    read,
    change(update) {
      const state = read();
      update(state);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      const encoded = compact ? JSON.stringify(state) : JSON.stringify(state, null, 2);
      const persisted = JSON.parse(encoded);
      fs.writeFileSync(temporary, encoded, { flag: 'wx' });
      const fd = fs.openSync(temporary, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temporary, file);
      try {
        const stat = fs.statSync(file);
        cached = { mtimeMs: stat.mtimeMs, size: stat.size, data: persisted };
      } catch {
        cached = null;
      }
      return structuredClone(persisted);
    },
  };
}
