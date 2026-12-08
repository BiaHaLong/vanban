# perf/ — Load test cho DMS / Văn bản điều hành

Bộ test hiệu năng **an toàn, có kiểm soát** cho app `vanban`. Chỉ là file test — **không** đụng code nghiệp vụ.
Xem kế hoạch đầy đủ (luồng nghiệp vụ → endpoint, ma trận tải, khung báo cáo) trong [`PERF_TEST_PLAN.md`](./PERF_TEST_PLAN.md).

## Nguyên tắc an toàn
- **Đọc trước, ghi sau.** Vòng đầu chỉ chạy phase **A (read)** và **B (pdf)**. Upload/AI chạy riêng về sau.
- **Tăng tải từng bước**, DỪNG sau mỗi mức để xét. Có circuit-breaker tự ngắt khi lỗi vượt ngưỡng.
- **Cookie KHÔNG hardcode** — luôn truyền qua biến môi trường `DMS_COOKIE` (xem dưới).
- Chạy trên **chính host production** để sampler đọc được CPU/RAM/PM2 của process `vanban`.

## Yêu cầu
- Node ≥ 18 (đã test trên v20). Không cần cài thêm package.
- Quyền chạy `pm2 jlist` (sampler tài nguyên) và đọc `pm2 logs` (trích lỗi Graph).

## Biến môi trường
| Biến | Bắt buộc | Ý nghĩa |
|---|---|---|
| `DMS_COOKIE` | ✅ | Session cookie sau khi đăng nhập: `__Secure-next-auth.session-token=...`. **Không hardcode, không commit.** |
| `DMS_BASE` | – | URL gốc (mặc định `https://vanban.biahalong.com`) |
| `PM2_APP` | – | Tên process pm2 (mặc định `vanban`) |
| `EXTRA_ARGS` | – | Cờ thêm cho harness (vd `--allow-upload` cho phase upload) |
| `DMS_ENV_FILE` | – | (cleanup) đường dẫn `.env.production` để lấy app-only token |

## Lấy cookie (không lưu vào lịch sử/hội thoại)
1. Đăng nhập https://vanban.biahalong.com bằng tài khoản `@biahalong.com`.
2. DevTools → Application → Cookies → copy `__Secure-next-auth.session-token`.
3. `export DMS_COOKIE='__Secure-next-auth.session-token=eyJ...'`

## Chạy 1 phase
```bash
cd next-preview/perf
export DMS_COOKIE='__Secure-next-auth.session-token=...'

# Phase A — read/search/detail
./run-phase.sh read 20 60 10        # scenario  VU  duration(s)  ramp(s)
# xét báo cáo → nếu PASS mới tăng:
./run-phase.sh read 50 60 10
./run-phase.sh read 100 90 15
./run-phase.sh read 150 90 15

# Phase B — PDF proxy/viewer
./run-phase.sh pdf 20 60 10
./run-phase.sh pdf 50 60 10
./run-phase.sh pdf 100 90 15
```
`run-phase.sh` = sampler tài nguyên (nền) + harness + trích lỗi Graph/SharePoint từ `pm2 logs`.
Kết quả lưu ở `perf/results/` (đã gitignore).

## Dry-run local (không chạm production)
```bash
node mock.mjs &                     # mock server :8899
DMS_COOKIE='dummy=1' node dms-loadtest.mjs --scenario read --vus 5 --duration 3 --ramp 1 --base http://127.0.0.1:8899
kill %1
```

## Phase upload & AI (CHẠY RIÊNG, chưa dùng ở vòng đầu)
- Upload GHI SharePoint thật, prefix `PERF_TEST_DMS`. Cần user trong `DMS_WRITE_ALLOWED_EMAILS` (`/api/dms/write-status` → `canWrite:true`).
  ```bash
  EXTRA_ARGS='--allow-upload' ./run-phase.sh upload 5 40 5
  node cleanup-perf-docs.mjs                     # DRY-RUN: liệt kê PERF_TEST_DMS
  node cleanup-perf-docs.mjs --delete --confirm  # xóa thật
  ```
- AI: `./run-phase.sh ai 5 40 5` — lưu ý rate-limit 30 req/60s/user/process.

## Quy tắc DỪNG (bắt buộc)
Nếu một mức có **error-rate > 1%**, **502/504 hàng loạt**, **PM2 restart**, hoặc **CPU/RAM bất thường** → **KHÔNG tăng mức tiếp theo**, xuất báo cáo, phân tích.

## Kết quả
`perf/results/*.json` (metrics harness) và `perf/results/*.csv` (tài nguyên). Đã `.gitignore` — để ngoài repo.
