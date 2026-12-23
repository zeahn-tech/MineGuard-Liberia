// Downloads every storage object into <dir>/<bucket>/<path>. Read-only. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
const out = resolve(process.argv[2] ?? "backups/storage");
if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
const headers = { apikey: key, Authorization: `Bearer ${key}` };
async function call(path, body) {
  const res = await fetch(`${url}/storage/v1/${path}`, body ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers });
  if (!res.ok) throw new Error(`storage ${res.status} on ${path.split("/")[0]}`); // never log object names or the key
  return res;
}
let count = 0;
async function walk(bucket, prefix) {
  for (let offset = 0; ; offset += 100) {
    const items = await (await call(`object/list/${bucket}`, { prefix, limit: 100, offset, sortBy: { column: "name", order: "asc" } })).json();
    for (const item of items) {
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (!item.id) { await walk(bucket, name); continue; } // a folder
      const file = resolve(join(out, bucket, name));
      if (!file.startsWith(out + sep)) throw new Error("unsafe object name");
      const data = await (await call(`object/${bucket}/${name.split("/").map(encodeURIComponent).join("/")}`)).arrayBuffer();
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, Buffer.from(data));
      count++;
    }
    if (items.length < 100) return;
  }
}
await mkdir(out, { recursive: true });
for (const b of await (await call("bucket")).json()) await walk(b.id, "");
console.error(`[backup] ${count} storage files`);
