// Lấy mẫu tài nguyên server trong lúc chạy load test (chạy song song trên MÁY PRODUCTION).
// Đo: CPU% + RAM của process pm2 `vanban`, số restart, loadavg hệ thống. Ghi CSV + in đỉnh (peak).
// Chạy:  node dms-sampler.mjs [durationSeconds] [label]
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const __dir = path.dirname(fileURLToPath(import.meta.url));

const DUR = parseInt(process.argv[2] || '90', 10);
const LABEL = process.argv[3] || 'phase';
const APP = process.env.PM2_APP || 'vanban';
const INTERVAL = 2000;

let PID = null;
function pm2snap() {
  try {
    const j = JSON.parse(execSync('pm2 jlist', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    const p = j.find(x => x.name === APP);
    if (!p) return null;
    PID = p.pid || PID;
    return { pid: p.pid, memMB: Math.round((p.monit?.memory || 0) / 1048576), restarts: p.pm2_env?.restart_time ?? 0, unstable: p.pm2_env?.unstable_restarts ?? 0, status: p.pm2_env?.status };
  } catch { return null; }
}
// CPU% chính xác qua /proc/<pid>/stat (utime+stime delta). 100% = 1 core đầy. Có thể >100 nếu dùng threadpool.
const HZ = 100; // USER_HZ trên Linux
let _prevTicks = null, _prevMs = null;
function procCpuPct(pid) {
  try {
    // LƯU Ý: comm (field 2) nằm trong ngoặc và có thể chứa dấu cách → phải cắt sau ')' cuối.
    const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = raw.slice(raw.lastIndexOf(')') + 2).split(' '); // rest[0]=state(field3)
    const ticks = Number(rest[11]) + Number(rest[12]); // utime(field14)+stime(field15)
    const nowMs = Date.now();
    let pct = 0;
    if (_prevTicks != null && _prevMs != null && pid === _prevTicks.pid) {
      const dTicks = ticks - _prevTicks.v; const dSec = (nowMs - _prevMs) / 1000;
      if (dSec > 0) pct = (dTicks / HZ) / dSec * 100;
    }
    _prevTicks = { pid, v: ticks }; _prevMs = nowMs;
    return Math.max(0, Math.round(pct));
  } catch { return 0; }
}
function loadavg() { try { return parseFloat(fs.readFileSync('/proc/loadavg', 'utf8').split(' ')[0]); } catch { return 0; } }

const rows = [];
const start = pm2snap();
const restartsAtStart = start?.restarts ?? 0;
let peakCpu = 0, peakMem = 0, peakLoad = 0;
console.log(`[sampler] ${LABEL}: lấy mẫu ${DUR}s, app=${APP}, restart lúc đầu=${restartsAtStart}`);

const t0 = Date.now();
const iv = setInterval(() => {
  const s = pm2snap(); const la = loadavg();
  if (s) {
    const cpu = procCpuPct(s.pid); // % của 1 core (qua /proc)
    peakCpu = Math.max(peakCpu, cpu); peakMem = Math.max(peakMem, s.memMB); peakLoad = Math.max(peakLoad, la);
    rows.push({ t: Math.round((Date.now() - t0) / 1000), cpu, memMB: s.memMB, load: la, restarts: s.restarts, status: s.status });
    process.stdout.write(`\r[sampler] t=${rows.at(-1).t}s cpu=${cpu}%(1core=100) mem=${s.memMB}MB load=${la} restarts=${s.restarts}   `);
  }
  if (Date.now() - t0 >= DUR * 1000) finish();
}, INTERVAL);

function finish() {
  clearInterval(iv);
  const end = pm2snap();
  const restarted = (end?.restarts ?? restartsAtStart) - restartsAtStart;
  const csv = 't_s,cpu_pct,mem_MB,loadavg,restarts,status\n' + rows.map(r => `${r.t},${r.cpu},${r.memMB},${r.load},${r.restarts},${r.status}`).join('\n');
  const out = path.join(__dir, 'results', `resources_${LABEL}_${new Date().toISOString().replace(/[:.]/g, '-')}.csv`);
  fs.writeFileSync(out, csv);
  console.log(`\n[sampler] PEAK cpu=${peakCpu}% mem=${peakMem}MB load=${peakLoad} · PM2 restart trong phase=${restarted} ${restarted > 0 ? '⛔ CÓ RESTART!' : '✓'}`);
  console.log(`[sampler] CSV: ${out}`);
  process.exit(0);
}
