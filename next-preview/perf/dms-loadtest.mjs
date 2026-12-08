// DMS / Văn bản điều hành — load-test harness (Node ≥18, no deps).
// AN TOÀN: chỉ ĐỌC theo mặc định. Có circuit-breaker tự ngắt khi lỗi vượt ngưỡng để KHÔNG làm sập production.
//
// Chạy:
//   DMS_COOKIE='__Secure-next-auth.session-token=....' \
//   node dms-loadtest.mjs --scenario read --vus 20 --duration 60 --ramp 10
//
// Scenario: read | pdf | ai | upload    (upload = GHI thật, mặc định TẮT — phải thêm --allow-upload)
// Cookie: đọc từ env DMS_COOKIE (khuyến nghị) hoặc --cookie. Là session cookie sau khi đăng nhập bằng trình duyệt.
//
// Ngưỡng an toàn (circuit breaker): tự ABORT phase nếu (sau ≥30 mẫu) error-rate > --abort-error (mặc định 0.05)
// hoặc tỉ lệ 502/504 > --abort-gw (mặc định 0.02). In báo cáo phần đã đo rồi thoát.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dir = path.dirname(fileURLToPath(import.meta.url));

// ---------- args ----------
const A = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) { const k = a.slice(2); const v = (process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) ? process.argv[++i] : 'true'; A[k] = v; }
}
const BASE = (A.base || process.env.DMS_BASE || 'https://vanban.biahalong.com').replace(/\/$/, '');
const SCENARIO = A.scenario || 'read';
const VUS = parseInt(A.vus || '20', 10);
const DURATION = parseInt(A.duration || '60', 10);       // giây ở tải đầy đủ
const RAMP = parseInt(A.ramp || '10', 10);               // giây tăng dần tới VUS
const THINK = parseInt(A.think ?? (SCENARIO === 'read' ? '500' : SCENARIO === 'pdf' ? '300' : '1000'), 10); // ms giữa 2 request/VU
const COOKIE = process.env.DMS_COOKIE || A.cookie || '';
const ABORT_ERR = parseFloat(A['abort-error'] || '0.05');
const ABORT_GW = parseFloat(A['abort-gw'] || '0.02');
const ALLOW_UPLOAD = A['allow-upload'] === 'true';
const MAX_IDS = parseInt(A['max-ids'] || '200', 10);
const REQ_TIMEOUT = parseInt(A['req-timeout'] || '20000', 10); // ms/request

if (!COOKIE) { console.error('❌ Thiếu session cookie. Đặt env DMS_COOKIE="__Secure-next-auth.session-token=..."'); process.exit(2); }
if (SCENARIO === 'upload' && !ALLOW_UPLOAD) { console.error('❌ Scenario upload GHI dữ liệu thật — bắt buộc thêm --allow-upload để xác nhận.'); process.exit(2); }

const H = { Cookie: COOKIE, 'User-Agent': 'DMS-LoadTest/1.0 (perf)' };

// ---------- metrics ----------
const lat = [];                 // ms
const statusHist = {};          // '200': n
const byAction = {};            // action -> {n, err, lat:[]}
let errors = 0, gwErrors = 0, total = 0, bytes = 0;
let aborted = false, abortReason = '';
const t0 = Date.now();

function rec(action, ms, status, ok, len) {
  total++; lat.push(ms); bytes += len || 0;
  statusHist[status] = (statusHist[status] || 0) + 1;
  const b = (byAction[action] ??= { n: 0, err: 0, lat: [] });
  b.n++; b.lat.push(ms);
  if (!ok) { errors++; b.err++; }
  if (status === 502 || status === 504 || status === 503) gwErrors++;
}
function pct(arr, p) { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; }

// ---------- one timed request ----------
async function hit(action, url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT);
  const st = performance.now();
  try {
    const res = await fetch(url, { ...opts, headers: { ...H, ...(opts.headers || {}) }, signal: ctrl.signal, redirect: 'manual' });
    const buf = await res.arrayBuffer().catch(() => new ArrayBuffer(0));
    const ms = performance.now() - st;
    const ok = res.status >= 200 && res.status < 400;
    rec(action, ms, res.status, ok, buf.byteLength);
    return { status: res.status, ok };
  } catch (e) {
    const ms = performance.now() - st;
    rec(action, ms, e.name === 'AbortError' ? 'timeout' : 'neterr', false, 0);
    return { status: 0, ok: false };
  } finally { clearTimeout(timer); }
}

// ---------- warmup: xác thực + thu thập ID ----------
let DOC_IDS = [];
let PDF_IDS = [];
async function warmup() {
  const url = `${BASE}/api/documents?pageSize=500`;
  const res = await fetch(url, { headers: H, redirect: 'manual' });
  if (res.status === 401) { console.error('❌ 401 — cookie không hợp lệ/ hết hạn. Đăng nhập lại và lấy cookie mới.'); process.exit(2); }
  if (res.status >= 300) { console.error(`❌ Warmup lỗi HTTP ${res.status} (${url}). Không thể lấy danh sách ID.`); process.exit(2); }
  const j = await res.json();
  const docs = j.documents || [];
  DOC_IDS = docs.map(d => String(d.id)).filter(Boolean).slice(0, MAX_IDS);
  PDF_IDS = docs.filter(d => (d.fileKind === 'pdf' || d.hasPdf || (d.fileExt || '').toLowerCase() === '.pdf')).map(d => String(d.id)).slice(0, MAX_IDS);
  console.log(`✓ Warmup OK: ${DOC_IDS.length} doc-id, ${PDF_IDS.length} pdf-id (source=${j.source}).`);
  if (SCENARIO === 'pdf' && !PDF_IDS.length) { console.error('❌ Không có PDF id để test.'); process.exit(2); }
}

// ---------- scenarios ----------
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
async function actionRead() {
  const r = Math.random();
  if (r < 0.20) return hit('dashboard', `${BASE}/api/dashboard`);
  if (r < 0.45) return hit('list', `${BASE}/api/documents?pageSize=50&page=${1 + Math.floor(Math.random() * 4)}`);
  if (r < 0.75) { const q = pick(['quyết định', 'bổ nhiệm', 'quy trình', 'KCS', 'HCNS', 'thưởng', 'BHL']); const sp = process.env.SMALL === '1' ? '&pageSize=20' : ''; return hit('search', `${BASE}/api/documents?q=${encodeURIComponent(q)}${sp}`); }
  return hit('detail', `${BASE}/api/documents/${pick(DOC_IDS)}`);
}
// PDF proxy. Mặc định chỉ /api/documents/[id]/file (dùng app-only token → chạy được với session
// tổng hợp). /api/files/pdf-preview cần token delegated (cookie Azure AD thật) → đặt PDF_ROUTE=preview
// hoặc both nếu có cookie delegated. 2 route dùng CHUNG pdfProxy.ts nên /file đại diện đủ chi phí.
async function actionPdf() {
  const id = pick(PDF_IDS);
  const route = process.env.PDF_ROUTE || 'file';
  if (route === 'preview') return hit('pdf-preview', `${BASE}/api/files/pdf-preview?id=${id}`);
  if (route === 'both') return Math.random() < 0.5 ? hit('pdf-file', `${BASE}/api/documents/${id}/file`) : hit('pdf-preview', `${BASE}/api/files/pdf-preview?id=${id}`);
  return hit('pdf-file', `${BASE}/api/documents/${id}/file`);
}
async function actionAi() {
  const body = JSON.stringify({ fileName: `PERF_TEST_DMS_${Date.now()}.docx`, title: 'Quyết định bổ nhiệm cán bộ', textContent: 'Về việc bổ nhiệm Trưởng phòng Hành chính Nhân sự theo đề nghị...' });
  return hit('ai-suggest', `${BASE}/api/ai/metadata-suggest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
}
// upload: GHI thật — chỉ chạy khi --allow-upload. Tạo PDF tối thiểu, prefix PERF_TEST_DMS.
function minimalPdf() {
  const s = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\nxref\n0 4\n0000000000 65535 f \ntrailer<</Root 1 0 R/Size 4>>\nstartxref\n0\n%%EOF';
  return new Blob([s], { type: 'application/pdf' });
}
async function actionUpload(i) {
  const stamp = `${Date.now()}_${i}_${Math.floor(Math.random() * 1e6)}`;
  const soVanBan = `PERF_TEST_DMS_${stamp}`;
  const fd = new FormData();
  fd.append('pdf', minimalPdf(), `${soVanBan}.pdf`);
  fd.append('metadata', JSON.stringify({ SoVanBan: soVanBan, TrichYeu: `PERF_TEST_DMS ${stamp}`, TrangThai: 'Đang lưu hành', MucDoBaoMat: 'Nội bộ' }));
  fd.append('idempotencyKey', `perf-${stamp}`);
  return hit('upload', `${BASE}/api/documents/upload`, { method: 'POST', body: fd });
}

const RUN = { read: actionRead, pdf: actionPdf, ai: actionAi, upload: actionUpload };
const act = RUN[SCENARIO];
if (!act) { console.error('❌ scenario không hợp lệ:', SCENARIO); process.exit(2); }

// ---------- VU engine với ramp + circuit breaker ----------
let active = 0, running = true, vuCounter = 0;
async function vu(id) {
  while (running && !aborted) {
    await act(id);
    if (THINK) await new Promise(r => setTimeout(r, THINK));
  }
}
function breaker() {
  if (total >= 30) {
    const er = errors / total, gw = gwErrors / total;
    if (er > ABORT_ERR) { aborted = true; abortReason = `error-rate ${(er * 100).toFixed(1)}% > ${(ABORT_ERR * 100)}%`; }
    else if (gw > ABORT_GW) { aborted = true; abortReason = `502/503/504 ${(gw * 100).toFixed(1)}% > ${(ABORT_GW * 100)}%`; }
  }
  if (aborted) { running = false; }
}

async function main() {
  console.log(`\n=== DMS LOAD TEST · scenario=${SCENARIO} · VUs=${VUS} · ramp=${RAMP}s · load=${DURATION}s · base=${BASE} ===`);
  await warmup();
  const startVUs = () => { const vus = []; return vus; };
  const vus = startVUs();
  // ramp: thêm VU đều trong RAMP giây
  const rampStart = Date.now();
  const rampTimer = setInterval(() => {
    const elapsed = (Date.now() - rampStart) / 1000;
    const target = RAMP <= 0 ? VUS : Math.min(VUS, Math.ceil(VUS * elapsed / RAMP));
    while (active < target && !aborted) { active++; vus.push(vu(++vuCounter)); }
    if (active >= VUS || aborted) clearInterval(rampTimer);
  }, 200);
  // breaker + progress mỗi 1s
  const mon = setInterval(() => {
    breaker();
    const er = total ? (errors / total * 100).toFixed(1) : '0.0';
    process.stdout.write(`\r  t=${Math.round((Date.now() - t0) / 1000)}s active=${active} req=${total} err=${er}% p95=${pct(lat, 95).toFixed(0)}ms   `);
  }, 1000);

  const totalMs = (RAMP + DURATION) * 1000;
  while (Date.now() - t0 < totalMs && !aborted) await new Promise(r => setTimeout(r, 200));
  running = false;
  clearInterval(rampTimer); clearInterval(mon);
  await Promise.allSettled(vus);
  report();
}

function report() {
  const durS = (Date.now() - t0) / 1000;
  const thr = (total / durS).toFixed(1);
  const summary = {
    scenario: SCENARIO, base: BASE, vus: VUS, ramp_s: RAMP, load_s: DURATION, actualDur_s: +durS.toFixed(1),
    total, throughput_rps: +thr, errors, errorRate_pct: +(errors / (total || 1) * 100).toFixed(2),
    p50_ms: +pct(lat, 50).toFixed(0), p95_ms: +pct(lat, 95).toFixed(0), p99_ms: +pct(lat, 99).toFixed(0),
    avg_ms: +(lat.reduce((a, b) => a + b, 0) / (lat.length || 1)).toFixed(0), max_ms: +Math.max(0, ...lat).toFixed(0),
    mb_transferred: +(bytes / 1048576).toFixed(1),
    status: statusHist,
    gateway_502_503_504: gwErrors,
    aborted, abortReason,
    perAction: Object.fromEntries(Object.entries(byAction).map(([k, v]) => [k, { n: v.n, err: v.err, p95_ms: +pct(v.lat, 95).toFixed(0) }])),
  };
  console.log('\n\n===== KẾT QUẢ =====');
  console.log(JSON.stringify(summary, null, 2));
  if (aborted) console.log(`\n⛔ CIRCUIT BREAKER đã ngắt: ${abortReason} — KHÔNG tăng tải, xem log server.`);
  const passed = !aborted && summary.errorRate_pct <= 1 && gwErrors === 0;
  console.log(passed ? '\n✅ PHASE PASS (error ≤1%, no 502/504).' : '\n⚠️  PHASE có cảnh báo (error >1% hoặc có 502/504) — DỪNG, không tăng tải.');
  const out = path.join(__dir, 'results', `${SCENARIO}_vus${VUS}_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log(`\n📄 Lưu: ${out}`);
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
