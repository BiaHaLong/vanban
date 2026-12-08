// Phát hành 1 NextAuth session token HỢP LỆ cho load test (danh tính TỔNG HỢP, chỉ ĐỌC).
// Dùng chính `encode` của next-auth trong node_modules + NEXTAUTH_SECRET của server → app chấp nhận.
// Session kiểu "Teams" (teams:true) ⇒ session.accessToken=undefined ⇒ read route dùng app-only token.
// KHÔNG hardcode secret. Ghi ra file .session.cookie (chmod 600, đã gitignore). KHÔNG in secret/token.
//
// Chạy (từ next-preview/):  node perf/mint-session.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { encode } from 'next-auth/jwt';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ENV = process.env.DMS_ENV_FILE || '/data/homelab/apps/vanban/next-preview/.env.production';

const env = {};
for (const line of fs.readFileSync(ENV, 'utf8').split('\n')) {
  if (line.trim().startsWith('#')) continue;
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (!m) continue;
  let v = m[2]; if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v;
}
const secret = env.NEXTAUTH_SECRET;
if (!secret) { console.error('❌ Không tìm thấy NEXTAUTH_SECRET trong', ENV); process.exit(1); }
const secure = (env.NEXTAUTH_URL || '').startsWith('https://');
const cookieName = (secure ? '__Secure-' : '') + 'next-auth.session-token';
const domain = '@' + ((env.ALLOWED_EMAIL_DOMAIN || '').trim().toLowerCase() || 'biahalong.com');
const email = `perf-test${domain}`;

const now = Math.floor(Date.now() / 1000);
const token = { name: 'PERF TEST (load)', email, sub: 'perf-test-loadtest', teams: true, iat: now, exp: now + 2 * 3600 };

const jwe = await encode({ token, secret });
const cookie = `${cookieName}=${jwe}`;
const out = path.join(__dir, '.session.cookie');
fs.writeFileSync(out, cookie, { mode: 0o600 });
fs.chmodSync(out, 0o600);
// Chỉ in thông tin AN TOÀN, KHÔNG in token/secret.
console.log(`✓ Đã phát hành session (email=${email}, teams=true, hết hạn sau 2h).`);
console.log(`✓ Cookie name: ${cookieName}`);
console.log(`✓ Ghi vào: ${out} (chmod 600, đã gitignore). Dùng: export DMS_COOKIE="$(cat ${out})"`);
