// Descubrimiento (uso puntual): lista TODOS los puntos de los dos controladores y lo publica
// cifrado con DATA_KEY en web/data/discovery.enc.json. En el registro solo se imprimen recuentos,
// porque los registros de Actions de un repo público son visibles.
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSession, listPath, parsePointRows } from './sources/controller.mjs';
import { encrypt } from './crypto.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'data', 'discovery.enc.json');
const env = process.env;
const cfg = { host: env.CONTROLLER_HOST, user: env.CONTROLLER_USER, password: env.CONTROLLER_PASSWORD };
const cut = (s) => (s.length > 250000 ? s.slice(0, 250000) : s);

const out = { at: Math.floor(Date.now() / 1000), controllers: {} };
for (const source of ['water', 'air']) {
  try {
    out.controllers[source] = await withSession(source, cfg, async ({ get, home, def }) => {
      const list0 = await get(listPath(def, 0));
      const list1 = await get(listPath(def, 1)).catch((e) => `ERROR ${e.message}`);
      return { port: def.port, objectId: def.objectId, rows: parsePointRows(list0), rows_named: parsePointRows(list1), raw: { home: cut(home), list0: cut(list0), list1: cut(list1) } };
    });
    console.log(`[${source}] ${out.controllers[source].rows.length} puntos`);
  } catch (e) {
    out.controllers[source] = { error: e.message };
    console.log(`[${source}] error: ${e.message}`);
  }
}
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(encrypt(out, env.DATA_KEY)));
console.log('Descubrimiento publicado cifrado en data/discovery.enc.json');
