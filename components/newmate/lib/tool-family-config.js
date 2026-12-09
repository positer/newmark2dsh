import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const FAMILY_CONFIG_LIMIT = 64 * 1024;

// Compare stable member IDs against the shipped history, including entries the user removed.
export function syncToolFamilyConfig(file, { defaults, list, identity, legacy, validate, logger }) {
  let before = null;
  let stat;
  let temporary;
  try {
    try {
      stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > FAMILY_CONFIG_LIMIT) throw Error('配置须为不超过 64 KiB 的普通文件');
      before = fs.readFileSync(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    const plan = before === null ? defaults : JSON.parse(before.toString('utf8').replace(/^\uFEFF/, ''));
    validate(plan);
    const shipped = plan._shippedMembers ?? [];
    if (!Array.isArray(shipped) || shipped.some(id => typeof id !== 'string')) throw Error('_shippedMembers 格式无效');
    const seen = new Set([...legacy, ...shipped]);
    const current = defaults[list];
    const introduced = current.filter(entry => !seen.has(entry[identity]));
    if (before !== null && !introduced.length) return;
    const present = new Set(plan[list].map(entry => entry[identity]));
    const next = {
      ...plan,
      ...(before !== null && !plan[list].length && plan.enabled === undefined ? { enabled: false } : {}),
      [list]: before === null ? plan[list] : [...plan[list], ...introduced.filter(entry => !present.has(entry[identity]))],
      _shippedMembers: [...new Set([...seen, ...current.map(entry => entry[identity])])],
    };
    validate(next);
    const output = JSON.stringify(next, null, 2) + '\n';
    if (Buffer.byteLength(output) > FAMILY_CONFIG_LIMIT) throw Error('增补后将超出 64 KiB');

    fs.mkdirSync(path.dirname(file), { recursive: true });
    temporary = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(temporary, output, { flag: 'wx', mode: stat?.mode ?? 0o600, flush: true });
    if (before === null) {
      fs.linkSync(temporary, file);
    } else {
      if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(before)) throw Error('配置已被其他写入方修改');
      fs.renameSync(temporary, file);
    }
  } catch {
    logger?.warn?.('NewMate 未能增补 ' + path.basename(file) + '，已保留现有配置，将在下次挂载时重试');
  } finally {
    if (temporary) {
      try { fs.unlinkSync(temporary); } catch {}
    }
  }
}
