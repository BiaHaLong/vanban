# DMS / Văn bản điều hành — Kịch bản Performance Test (production)

> Nguyên tắc: **an toàn trước, đọc trước ghi sau, tăng tải từng bước, dừng khi lỗi >1% hoặc có 502/504.**
> Không sửa code nghiệp vụ. Upload dùng prefix `PERF_TEST_DMS` + có script dọn.

---

## 0. Baseline server (đo 02/07/2026)

| Hạng mục | Giá trị | Ghi chú |
|---|---|---|
| CPU / RAM máy | 24 core / 31 GB (load 0.12, ~22GB free) | Thừa tài nguyên hệ thống |
| **PM2 `vanban`** | **fork_mode, 1 instance, ~60MB, 1 restart/7 ngày** | 🔴 **Chỉ 1 process Node → trần ~1 core.** Đây là điểm nghẽn dự kiến |
| Frontend | Cloudflare Tunnel → nginx (root) → app :3004 | TTFB nền ~150ms qua CF+nginx |
| Write mode | `DMS_WRITE_ENABLED=true`, allowlist theo email | Upload test được, nhưng ghi SharePoint thật |

**Hệ quả:** system rảnh nhưng app 1-thread → khi tải tăng, **1 core sẽ bão hòa** (CPU process tới ~100%) trong khi 23 core còn lại nhàn. Ứng viên số 1 để tối ưu: **PM2 cluster (nhiều instance)**.

---

## 1. Luồng nghiệp vụ chính → endpoint

| # | Luồng | Endpoint | Graph? | Chi phí | Cache |
|---|---|---|---|---|---|
| 1 | Đăng nhập | NextAuth Azure AD (`/api/auth/*`) | có (token) | — | — |
| 2 | Dashboard trang chủ | `GET /api/dashboard` | dùng cache chung | TB | TTL 5' |
| 3 | Danh sách / phân trang | `GET /api/documents?page&pageSize` | miss→1 lần phân trang | TB | TTL 5' |
| 4 | **Tìm kiếm** | `GET /api/documents?q=` | **KHÔNG** (lọc in-memory trên cache) | rẻ (warm) | TTL 5' |
| 5 | Chi tiết văn bản | `GET /api/documents/[id]` | không (từ cache) | rẻ | TTL 5' |
| 6 | Văn bản liên quan/lịch sử/đính kèm | `/relations`, `/history`, `/attachments` | history/attachments: 1 Graph | TB | một phần |
| 7 | **PDF viewer/proxy** | `GET /api/documents/[id]/file`, `GET /api/files/pdf-preview?id=` | **1 Graph + stream mỗi lần** (retry 3x, timeout 15s) | **cao** | không (server) |
| 8 | Tải file | như (7) | như (7) | cao | — |
| 9 | Upload văn bản mới | `POST /api/documents/upload` (multipart) | 3–5 Graph ghi | cao | invalidate |
| 10 | AI metadata suggestion | `POST /api/ai/metadata-suggest` | rule-based=0 / Azure=1 | TB | rate-limit 30/60s/user/process |
| 11 | Thông báo | `GET /api/notifications`, `/unread-count`, `mark-*` | 1 Graph/req (SharePoint) | TB | không |

**Điểm nóng dưới tải:** (7) PDF proxy (luôn gọi SharePoint, có retry+timeout — dễ 429/504), (11) notifications (mỗi request đọc SharePoint), và refresh cache khi miss/`forceRefresh`.

---

## 2. Ma trận tải (chạy tuần tự, DỪNG sau mỗi mức để xét)

| Phase | Scenario | Mức VU | Mục tiêu |
|---|---|---|---|
| **A** | `read` (dashboard/list/search/detail — mix có trọng số) | 20 → 50 → 100 → 150 | Sức chứa đọc (chủ yếu CPU app + JSON, cache warm) |
| **B** | `pdf` (proxy/stream PDF) | 20 → 50 → 100 | SharePoint/Graph throughput + timeout/throttling |
| **C** | `upload` (GHI, prefix `PERF_TEST_DMS`) | 5 → 10 → 20 | Đường ghi + idempotency + invalidate cache |
| **D** | `ai` (metadata suggestion) — chạy RIÊNG | 5 → 10 | Rule-based/Azure + rate-limit |

**Đo mỗi phase:** P50/P95/P99, error-rate, throughput (req/s), phân bố HTTP (đặc biệt 429/500/502/504), CPU%/RAM process, PM2 restart, lỗi Graph/SharePoint trong log.

**Quy tắc dừng (bắt buộc):** nếu **error-rate > 1%** hoặc xuất hiện **502/504 hàng loạt** ở một mức → **KHÔNG tăng mức tiếp theo**, xuất báo cáo, phân tích. Harness còn có circuit-breaker tự ngắt tại chỗ (mặc định abort khi error>5% hoặc gateway>2%) để bảo vệ production.

---

## 3. Chuẩn bị xác thực (bắt buộc trước khi chạy production)

Mọi `/api/*` trả **401** nếu không có session. Cần **1 cookie phiên** của user đã đăng nhập:

1. Đăng nhập https://vanban.biahalong.com bằng trình duyệt (tài khoản @biahalong.com).
2. DevTools → Application → Cookies → copy cặp `__Secure-next-auth.session-token=<giá trị>`.
3. Xuất ra env (không đưa vào lệnh để tránh lộ trong history):
   ```bash
   export DMS_COOKIE='__Secure-next-auth.session-token=eyJ...'
   ```
- Phase C (upload) cần user này nằm trong `DMS_WRITE_ALLOWED_EMAILS` (kiểm tra: `GET /api/dms/write-status` phải trả `canWrite:true` khi kèm cookie).
- Tất cả VU dùng chung 1 phiên (1 user) — hợp lệ cho test đọc; riêng phase D sẽ chạm rate-limit 30/60s/process (xem §6).

---

## 4. Cách chạy (đặt trên MÁY PRODUCTION để đo được CPU/RAM/PM2)

Smoke/dry-run local đã PASS (harness kiểm thử qua mock server). Trên production, mỗi phase:

```bash
cd perf
export DMS_COOKIE='__Secure-next-auth.session-token=...'

# PHASE A — read
./run-phase.sh read 20 60 10     # xét báo cáo → nếu ổn:
./run-phase.sh read 50 60 10
./run-phase.sh read 100 90 15
./run-phase.sh read 150 90 15

# PHASE B — pdf
./run-phase.sh pdf 20 60 10
./run-phase.sh pdf 50 60 10
./run-phase.sh pdf 100 90 15

# PHASE C — upload (GHI thật) — bắt buộc EXTRA_ARGS xác nhận
EXTRA_ARGS='--allow-upload' ./run-phase.sh upload 5 40 5
EXTRA_ARGS='--allow-upload' ./run-phase.sh upload 10 40 5
EXTRA_ARGS='--allow-upload' ./run-phase.sh upload 20 40 5
node cleanup-perf-docs.mjs                 # DRY-RUN xem danh sách
node cleanup-perf-docs.mjs --delete --confirm   # xóa PERF_TEST_DMS
curl -s 'https://vanban.biahalong.com/api/documents?forceRefresh=1' -H "Cookie: $DMS_COOKIE" >/dev/null

# PHASE D — ai (chạy riêng)
./run-phase.sh ai 5 40 5
./run-phase.sh ai 10 40 5
```

`run-phase.sh` tự: chạy sampler tài nguyên nền + harness, rồi trích lỗi Graph/SharePoint từ `pm2 logs`. Kết quả JSON/CSV lưu ở `perf/results/`.

---

## 5. Chỉ số & tiêu chí đạt

- **PASS** một mức: error-rate ≤ 1% **và** không có 502/503/504 **và** PM2 không restart **và** P95 trong ngưỡng chấp nhận (đọc/detail < ~800ms; PDF tuỳ kích thước file).
- Cảnh báo/điều tra: 429 (throttling SharePoint), CPU process ~100% (bão hòa 1 core), P99 tăng vọt so với P50 (queueing).

---

## 6. Ràng buộc đã biết (đọc trước khi diễn giải kết quả)

1. **App 1 process (fork):** đọc/search/detail chủ yếu tốn CPU (serialize mảng docs). 1 core bão hòa trước khi RAM/hệ thống hết → throughput trần ~ 1 core. → xem khuyến nghị cluster.
2. **Search rẻ khi cache warm** (lọc in-memory). Chi phí Graph chỉ khi cache miss (mỗi 5') hoặc `forceRefresh`. Đừng dùng `forceRefresh` trong tải để tránh đập Graph.
3. **PDF proxy** không cache ở server, luôn stream từ SharePoint; retry 3x + timeout 15s → dưới tải cao dễ 429/504. File lớn (tới 100MB) kéo dài kết nối.
4. **AI rate-limit 30 req/60s/user/PROCESS.** 1 user + 1 process → phase D sẽ 429 sau ~30 req/phút. Đây là hành vi đúng; để đo concurrency thật cần nhiều user hoặc tạm nâng `DMS_AI_RATE_LIMIT_PER_MIN`. Rule-based là mặc định (không gọi Azure).
5. **Cloudflare/nginx timeout:** proxy có giới hạn thời gian (thường 100s CF); PDF chậm/agg có thể bị cắt ở tầng proxy trước cả app.
6. **Upload ghi thật** → chỉ prefix `PERF_TEST_DMS`, mức thấp, dọn ngay sau test.

---

## 7. Khung báo cáo cuối (điền sau khi chạy)

- App có đạt không (theo từng phase & mức VU).
- Điểm nghẽn chính (dự kiến: CPU 1 core do fork; SharePoint throttling ở PDF).
- Có cần nâng server không (dự kiến: **không cần thêm phần cứng**; cần **PM2 cluster** để dùng nhiều core sẵn có).
- Khuyến nghị tối ưu:
  - **PM2:** `instances: max` (hoặc N=4–8) cluster mode → tận dụng 24 core. Lưu ý: cache tài liệu & AI rate-limit đang **per-process** → cluster làm giảm hiệu quả cache và nhân rate-limit; cân nhắc cache/店 chia sẻ (Redis) nếu bật cluster.
  - **PDF proxy:** thêm cache ngắn (ETag/edge cache Cloudflare cho file tĩnh), hạ timeout hợp lý, giới hạn kích thước.
  - **Graph:** giữ cache TTL, cân nhắc cache chia sẻ; theo dõi 429 để backoff.
  - **Search/pagination:** hiện in-memory OK ở quy mô ~2000 doc; nếu tăng quy mô → chuyển index/DB.
  - **Notifications:** mỗi request đọc SharePoint → thêm cache ngắn / gộp.
