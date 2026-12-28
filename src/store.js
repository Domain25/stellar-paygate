import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Tiny JSON-file store, so paid invoices survive a restart. Pass no file for in-memory. */
export function createStore(file) {
  let items = {};
  if (file) {
    try {
      items = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return {
    get: (id) => (Object.hasOwn(items, id) ? items[id] : undefined),
    save(invoice) {
      items[invoice.id] = invoice;
      if (!file) return;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify(items, null, 2));
      renameSync(`${file}.tmp`, file);
    },
  };
}
