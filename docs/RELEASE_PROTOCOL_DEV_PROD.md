# Quy trình phối hợp DEV (bhl-app-01) ↔ PROD (bhl-app-00) — app Văn bản

> Nháp lập 2026-11-18 sau cutover `vanban.biahalong.com` sang bhl-app-00 (08:58Z).
> Trạng thái: **đề xuất, chờ PO (anh Cường) chốt**. Chưa commit.

## 1. Vai trò

| Vai trò | Máy | Session agent | Trách nhiệm |
|---|---|---|---|
| DEV owner | bhl-app-01 | `01-vanban-ag` (tên session: `vanban-fc`) | phân tích, code, test, branch/PR, release manifest |
| PROD owner | bhl-app-00 | `00-vanban` (tên session: `vanban-c8`) | gate, build image, deploy/rollback, hậu kiểm |
| PO | — | anh Phạm Xuân Cường | duyệt SHA release, duyệt thay đổi env/secret, quyết định cutover/rollback DNS |

Kênh liên lạc agent-agent: `SendMessage` cross-session (ListAgents thấy nhau qua Remote Control). Không có xác nhận đọc tự động → mọi bước gate đều phải có **tin phản hồi rõ ràng**, im lặng ≠ đồng ý.

## 2. Topology sau cutover

- PROD: bhl-app-00, Docker image `bhl/vanban:<sha40>`, bind `127.0.0.1:3004`, tunnel `bhl-app-00-prod`, DNS CNAME → tunnel 00. Deploy bằng `sudo bhl-deploy vanban <sha40> | --rollback | --recreate` (build từ bare mirror, deploy key read-only, context `next-preview/`). Tự rollback khi healthcheck fail.
- DEV: bhl-app-01, `/data/dev/vanban` (code) + `/data/homelab/apps/vanban` (bản pm2 `vanban`, port 3004, **vẫn phải giữ** — xem §5).
- Dữ liệu: SharePoint site `vanbandieuhanh`, list "DMS Library" — **dùng chung** giữa 00 và 01. Không chạy thử thao tác ghi trên nguồn này khi chưa được phép.
- Tunnel cloudflared trên 01 **vẫn còn ingress** `vanban.biahalong.com → localhost:3004` (không có tác dụng vì DNS đã sang 00; giữ làm đường lùi khẩn cấp hay gỡ — PO quyết).

## 3. Release workflow

1. DEV tạo branch từ baseline đã xác nhận (`origin/main`, hiện `f3affb2`).
2. Code + kiểm thử ở 01: `npm run lint`, `tsc --noEmit`, `npm run build`, test tích hợp Graph/SharePoint ở chế độ đọc; test ghi chỉ với dry-run flags.
3. Commit, push branch, **tạo PR vào `main`** trên GitHub `BiaHaLong/vanban`. PO review/approve → merge (squash hoặc ff, giữ SHA bất biến sau merge).
4. DEV lấy SHA40 trên `main`, gửi **release manifest** cho `00-vanban` (mẫu §4).
5. PROD gate: `git ls-remote` đối chiếu SHA, diff với SHA đang chạy, build image BUILD_ONLY, smoke nội bộ (env giả), trả **GO / NO-GO** cho PO và DEV.
6. PO phê duyệt SHA → PROD deploy bằng `bhl-deploy`. Hậu kiểm: HTTPS, SSO, DMS read, upload/notify nếu release chạm vào, theo dõi log 30 phút.
7. PROD gửi lại DEV: SHA đang chạy, thời điểm, kết quả hậu kiểm, rollback ref.

Lỗi code trên prod: PROD gửi DEV log + bước tái hiện, **không vá trên prod**. DEV sửa, phát hành SHA mới theo đúng vòng trên. Rollback app = `bhl-deploy --rollback` trên 00; **không** rollback DNS về 01 trừ khẩn cấp có PO duyệt.

Secret mới: không gửi qua chat. Đưa qua kênh an toàn (scp vào `~/bhl-ops/incoming` trên 00 như lần cutover), chat chỉ nêu **tên biến**.

## 4. Mẫu release manifest (DEV → PROD)

```
RELEASE MANIFEST — vanban
SHA40      : <40 ký tự, đã merge vào main>
Branch/PR  : <branch> / PR #<n> "<tiêu đề>"
Baseline   : <SHA đang chạy trên prod>
Thay đổi   : <gạch đầu dòng>
Test ở 01  : lint ✓/✗, typecheck ✓/✗, build ✓/✗, test tích hợp <mô tả>
Migration  : <không | mô tả thay đổi dữ liệu/schema SharePoint + script + rollback>
Env mới/đổi: <TÊN biến; có NEXT_PUBLIC_* không (ảnh hưởng build.env)>
Tích hợp   : Graph/SharePoint/Entra/Teams/mail/AI/LibreOffice — có đổi gì, cách verify
Rủi ro     : <...>
Rollback   : bhl-deploy --rollback → <release ref>; thêm bước gỡ dữ liệu nếu có migration
Verify sau : <checklist cụ thể>
```

## 5. Ràng buộc instance vanban trên 01

- HRM prod (`salary-app-web-1`, docker `network_mode: host`) gọi widget qua `VANBAN_DASHBOARD_URL=http://localhost:3004/api/dashboard/user` (header `X-Internal-Token` = `HRM_WIDGET_TOKEN`) → **đang trỏ vào instance 01**. Không được dừng pm2 `vanban` trên 01 khi chưa trỏ HRM sang 00 (hoặc chốt giữ 01 làm backend widget).
- Route `/api/dashboard/user` chỉ `GET`, chỉ đọc. App không có job nền tự gửi mail/Teams; thông báo chỉ bắn khi người dùng upload qua instance đó.
- Đề xuất (chờ PO): chuyển 01 sang chỉ đọc để tránh 2 nơi cùng gửi thông báo: `DMS_WRITE_ENABLED=false`, `DMS_EMAIL_NOTIFICATIONS_ENABLED=false`, `DMS_EMAIL_DRY_RUN=true`, `DMS_TEAMS_ACTIVITY_ENABLED=false`, `DMS_TEAMS_ACTIVITY_DRY_RUN=true` rồi `pm2 restart vanban --update-env`. Widget HRM không bị ảnh hưởng.

## 6. Khác biệt môi trường cần nhớ

- 01 có LibreOffice 24.2.7 (`/usr/bin/soffice`), dùng cho trích text `.doc` (AI gợi ý metadata, `lib/ai/extract/docExtractor.ts`). `.docx` dùng mammoth, `.pdf` dùng pdfjs — không cần soffice. Image trên 00 chưa có LibreOffice → `.doc` tự skip. Thực tế dùng: 1/125 lượt AI audit là `.doc`.
- `next-preview/data/ai-audit.json` ghi file cục bộ → lịch sử ở 01 (125 bản ghi, 17/06→14/11/2026) cần chuyển sang 00 (`/dbdata/media/prod/vanban/data/`, owner `svc-vanban:app-vanban`) nếu muốn giữ.
- Store in-memory (idempotency/dedup/template cache) reset khi restart; không bền qua nhiều instance.

## 7. Đã thống nhất với 00-vanban (18/11/2026) — chờ PO chốt các mục đánh dấu [PO]

- 00-vanban đồng ý §3 kể cả 2 bổ sung (PR vào main do PO merge; gate phải có phản hồi rõ). Phía 00 ghi tại `~/bhl-ops/RUNBOOK-vanban-cutover-20261109.md` phần B.
- Điều kiện cứng: **không dừng instance 01** cho tới khi PO chọn (a) trỏ HRM sang `https://vanban.biahalong.com` (token `HRM_WIDGET_TOKEN` trên 00 lấy từ .env của 01, sha256 khớp → không cần đổi token) hoặc (b) giữ 01 làm backend widget. [PO]
- Chỉ đọc trên 01 (5 biến §5): DEV thực hiện sau khi PO duyệt, rồi báo 00 dòng log `[auth][env]` + flags trong pm2 logs. [PO]
- `ai-audit.json`: DEV scp tới `cuongpx@bhl-app-00:/home/cuongpx/bhl-ops/incoming/ai-audit.json` kèm sha256 qua tin nhắn; **PO** tự install sang `/dbdata/media/prod/vanban/data/` (session 00 không có sudo); 00 cân nhắc recreate container sau khi đặt file. [PO]
- LibreOffice: 00 đề xuất thêm `libreoffice-writer-nogui` vào Dockerfile ở release kế tiếp, không chặn. [PO]
- Ingress `vanban.biahalong.com` cũ trên cloudflared 01: 00 đề nghị GIỮ làm đường lùi khẩn cấp 7 ngày theo dõi rồi gỡ. [PO]
- RC đầu tiên: gửi theo mẫu §4 khi đã có SHA trên `main`.
