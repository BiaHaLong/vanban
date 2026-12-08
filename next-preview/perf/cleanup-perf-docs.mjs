// Dọn dữ liệu test upload (prefix PERF_TEST_DMS) khỏi DMS Library.
// MẶC ĐỊNH: DRY-RUN (chỉ liệt kê). Xóa thật: thêm --delete --confirm.
// Chỉ match item có SoVanBan HOẶC tên file bắt đầu bằng "PERF_TEST_DMS" → an toàn, không đụng văn bản thật.
// Chạy trên máy production (đọc .env.production để lấy app-only token, quyền Sites.ReadWrite.All).
import fs from 'fs';
const ENV = process.env.DMS_ENV_FILE || '/data/homelab/apps/vanban/next-preview/.env.production';
const DO_DELETE = process.argv.includes('--delete') && process.argv.includes('--confirm');
const PREFIX = 'PERF_TEST_DMS';

const env = {};
for (const line of fs.readFileSync(ENV, 'utf8').split('\n')) {
  if (line.trim().startsWith('#')) continue;
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (!m) continue;
  let v = m[2]; if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v;
}
const G = 'https://graph.microsoft.com/v1.0';
async function token() {
  const body = new URLSearchParams({ client_id: env.AZURE_AD_CLIENT_ID, client_secret: env.AZURE_AD_CLIENT_SECRET, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' });
  const r = await fetch(`https://login.microsoftonline.com/${env.AZURE_AD_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json(); if (!j.access_token) throw new Error('token: ' + JSON.stringify(j).slice(0, 200)); return j.access_token;
}
async function g(pathU, tok, opts = {}) { const r = await fetch(pathU.startsWith('http') ? pathU : G + pathU, { ...opts, headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json', ...(opts.headers || {}) } }); if (!r.ok && r.status !== 204) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200)); return r.status === 204 ? {} : r.json().catch(() => ({})); }

const tok = await token();
const HOST = env.SHAREPOINT_HOSTNAME || 'biahalong.sharepoint.com';
const SITE_PATH = env.SHAREPOINT_SITE_PATH || '/sites/vanbandieuhanh';
const site = await g(env.SHAREPOINT_SITE_ID ? `/sites/${env.SHAREPOINT_SITE_ID}?$select=id` : `/sites/${HOST}:${SITE_PATH}?$select=id`, tok);
const libs = (await g(`/sites/${site.id}/lists?$select=id,displayName,name,list&$top=200`, tok)).value.filter(l => l.list?.template === 'documentLibrary');
const norm = s => (s || '').trim().toLowerCase();
let list; for (const w of [env.SHAREPOINT_LIBRARY_NAME || 'DMS Library', 'DMS', 'Documents', 'Shared Documents']) { list = libs.find(l => norm(l.displayName) === norm(w) || norm(l.name) === norm(w)); if (list) break; }
if (!list) throw new Error('no library');

let next = `/sites/${site.id}/lists/${list.id}/items?$expand=fields,driveItem($select=id,name)&$top=200`;
const hits = [];
while (next) { const p = await g(next, tok); for (const it of (p.value || [])) { const sv = it.fields?.SoVanBan || ''; const nm = it.driveItem?.name || ''; if (sv.startsWith(PREFIX) || nm.startsWith(PREFIX)) hits.push({ id: it.id, sv, nm }); } next = p['@odata.nextLink']; }

console.log(`Tìm thấy ${hits.length} item khớp prefix "${PREFIX}" trong "${list.displayName}":`);
for (const h of hits) console.log(`  id=${h.id}  SoVanBan=${h.sv || '-'}  file=${h.nm}`);
if (!hits.length) { console.log('→ Không có gì để dọn.'); process.exit(0); }
if (!DO_DELETE) { console.log('\n(DRY-RUN) Để xóa thật: node cleanup-perf-docs.mjs --delete --confirm'); process.exit(0); }

let ok = 0, fail = 0;
for (const h of hits) { try { await g(`/sites/${site.id}/lists/${list.id}/items/${h.id}`, tok, { method: 'DELETE' }); ok++; console.log(`  ✓ xóa id=${h.id}`); } catch (e) { fail++; console.log(`  ✗ id=${h.id}: ${e.message}`); } }
console.log(`\nĐã xóa ${ok}, lỗi ${fail}. Nhớ gọi /api/documents?forceRefresh=1 để làm mới cache.`);
