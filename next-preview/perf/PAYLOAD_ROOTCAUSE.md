# Root cause: payload Vanban quá lớn (tunnel chỉ khuếch đại) — so sánh định lượng Approval vs Vanban

> Kiểm chứng giả thuyết: "Tunnel là chất khuếch đại; root cause là payload list/search của Vanban quá lớn;
> Approval không lỗi vì request nhỏ hơn, KHÔNG phải vì không qua tunnel." → **XÁC NHẬN.**

## Bằng chứng quyết định (A/B cùng app, cùng tunnel, cùng edge HKG, 100 VU domain)
| 100 VU qua domain | Payload LỚN (search full dataset) | Payload NHỎ (search `pageSize=20`) |
|---|---:|---:|
| Throughput | 27.7 rps | **89.4 rps** (×3.2) |
| P95 / P99 | 10086 / 10441 ms | **1296 / 2410 ms** |
| Error rate | 8.27% | **0.03%** |
| 502/504 | 0 | 0 |
| QUIC churn/error MỚI (metrics delta) | có (gãy) | **0** (195→195, 59→59) |

→ Chỉ đổi payload (không đụng tunnel), cùng 100 VU: **FAIL → PASS**. Tunnel là amplifier, không phải root cause.

## Trả lời 8 câu hỏi
1. **Cùng tunnel/edge/thời điểm:** cả hai qua tunnel `089a2f88…`, edge HKG. ✔
2. **Payload TB/req (wire, br):** Vanban list mặc định **~132KB** · Approval list **~15KB** → Vanban **~9× lớn hơn** (raw: 1613KB vs 77KB → ~21×).
3. **Endpoint Approval:** `GET /api/approval/requests` — **phân trang cứng** (mặc định pageSize=20, **max 50**, >50 → 400). raw **77KB** / br **15KB**. `dashboard-summary`: 202B/116B.
4. **Endpoint Vanban `/api/documents`:** KHÔNG phân trang mặc định → **raw 1,613KB / br 132KB**. Có `?pageSize=20` → **raw 40KB / br 5KB** (~26× nhỏ hơn). `/api/dashboard` (aggregate): 25KB/4KB. detail: 2.3KB/1KB.
5. **Tỉ lệ stream/file/PDF:** Vanban có **PDF proxy** (`/api/documents/[id]/file`, `/api/files/pdf-preview`) stream file lớn; read path chính (list/search) ship cả dataset. Approval list là JSON phân trang thuần (file xử lý riêng). → Vanban nặng byte hơn ở cả list lẫn file.
6. **Cache-Control / gzip / brotli:** **GIỐNG NHAU** — cả hai `cf-cache-status: DYNAMIC` (không cache), `content-encoding: br`. → **KHÔNG phải yếu tố khác biệt.**
7. **Connection / neterr / QUIC churn:** Vanban payload lớn 100VU → neterr 8.27% + churn QUIC. Vanban payload nhỏ 100VU → neterr 0.03%, **0 churn mới**. (Approval ~15KB hành xử như nhánh "nhỏ".) Biến duy nhất = payload.
8. **Vanban có endpoint trả toàn bộ dataset không phân trang?** **CÓ.** `/api/documents` khi thiếu `page/pageSize` → `docs = result.documents` trả **nguyên** (route.ts dòng 37–53, phân trang chỉ chạy `if (hasPaging)`). **Frontend gọi KHÔNG kèm phân trang ở 5 nơi**: `DashboardPage`, `SearchCenterPage`, `ReplacePage`, `useAllDocs`, `ReplaceTargetPicker` → mỗi lần mở dashboard/search tải ~1.6MB (132KB br).

## Vì sao Approval "không lỗi"
Không phải vì tránh tunnel (cùng tunnel). Vì **request Approval nhỏ ~9×** (phân trang cứng max 50) → không làm bão hòa đường edge. Vanban ship cả dataset → khuếch đại qua tunnel thành tường ~10s.

## Khuyến nghị (ưu tiên APP trước, chưa đụng tunnel) — cần duyệt để sửa code
1. **`/api/documents` phân trang MẶC ĐỊNH** (giống Approval: default 20–50, cap cứng ≤50–100). Search `q` cũng phải phân trang server-side.
2. **Frontend**: 5 caller chuyển sang phân trang / dùng `/api/dashboard` (aggregate) cho trang chủ; SearchCenter dùng search phân trang thay vì tải hết rồi lọc client.
3. Trả **field tối thiểu** cho list (bỏ field nặng không dùng ở bảng danh sách).
4. Sau khi giảm payload → chạy lại Phase A domain (kỳ vọng 100 VU PASS như test A/B). **Chưa cần** đổi `ha-connections`/tách tunnel; để dành nếu vẫn cần thêm biên độ.
5. Cache CF cho `/api/documents`: vẫn KHÔNG khuyến nghị khi còn auth-gate (rủi ro lộ dữ liệu) — xem `EDGE_TUNNEL_AUDIT.md` mục 5.
