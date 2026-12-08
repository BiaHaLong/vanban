# Kế hoạch giảm payload /api/documents (CHƯA CODE — chờ duyệt)

Mục tiêu: giảm payload đọc, backward-compatible tối đa, không phá Dashboard/Search/Replace/Detail, không đụng Cloudflare Tunnel.
Căn cứ: A/B đã chứng minh payload nhỏ (pageSize=20) → 100 VU domain PASS (P95 1.3s, 0.03% lỗi, 0 QUIC churn) trong khi full-list FAIL (P95 10s, 8.3%).

---

## 1. Audit 5 caller frontend gọi `/api/documents` KHÔNG phân trang

| # | File:line | Dùng làm gì | Vì sao đang cần "full" | Payload hiện tại |
|---|---|---|---|---|
| 1 | `components/dashboard/DashboardPage.tsx:58` | Tải full → tính client `computeKpis`, `distribution` (byType/byDept/byYear), `recentDocuments` | Tổng hợp số liệu client-side trên toàn kho | ~132KB br/lần |
| 2 | `components/search/SearchCenterPage.tsx:157` (`loadDocs`) | Tải full vào `raw` → **toàn bộ** search/score/facet/sort/filter **client-side** (`scoreDocument`, `FACET_DEFS`, `sortDocuments`) | Facet-count + relevance cần **toàn corpus** | ~132KB br/lần |
| 3 | `components/replace/ReplacePage.tsx:69` | Tải full → `toSearchDoc` → `DocumentPicker` chọn văn bản cũ; preset theo `?old=` | Picker tìm/chọn 1 văn bản bất kỳ trong kho | ~132KB br/lần |
| 4 | `components/upload/ReplaceTargetPicker.tsx:26` | Tải full → `toSearchDoc` → `DocumentPicker` chọn "văn bản thay thế" | Như (3) | ~132KB br/lần |
| 5 | `components/document-detail/useAllDocs.ts:14` | Tải full (cache module TTL 5') → `toSearchDoc`; nuôi picker tab Liên quan/Thay thế + resolve `SoVanBan → doc` | Resolve mã + typeahead picker | ~132KB br/lần (1 lần/5') |

> Ghi chú: 3,4,5 đều là **picker** (tìm→chọn 1 văn bản). 1 là **aggregate**. 2 là **search UX giàu client-side** — khó nhất.

---

## 2. Đề xuất sửa từng caller

### (1) DashboardPage → dùng `/api/dashboard` (aggregate)
- `/api/dashboard` đã trả: `totals, kpis, recentDocuments, expiringDocuments, storageStats, storageFolders`.
- **Thiếu**: `byType`, `byDept`, `byYear` (DashboardPage đang tự tính từ full list qua `distribution/yearDistribution`).
- **Việc cần làm**: thêm 3 phân bố này vào `/api/dashboard` (tính server bằng `lib/dms/derive.ts`, tái dùng `dashboardTypes` logic) → DashboardPage chỉ đọc aggregate, **bỏ hẳn** fetch `/api/documents`.
- Payload dashboard: **132KB → ~5–6KB br**.

### (2) SearchCenterPage → search/facet/sort/paginate SERVER-SIDE
- Đây là thay đổi lớn nhất. Chuyển logic thuần trong `searchTypes.ts` (`scoreDocument`, `FACET_DEFS`, `sortDocuments`, `compareFacetItems`, `MIN_RELEVANCE`, `normalizeVi`) sang chạy **server** trên cache documents (đã có in-memory).
- API trả: `{ documents: <trang lite>, total, page, pageSize, facets: { key: [{value,count}] } }`.
- Client giữ nguyên UI (FilterPanel/DocumentList/CardGrid/PreviewPane), chỉ đổi nguồn: gọi `/api/documents?q=&<facet>=&sort=&page=&pageSize=&fields=lite` (debounce sẵn có 300ms).
- Điều kiện: `searchTypes.ts` phải **server-safe** (không `window`/DOM). → task: kiểm tra & tách hàm thuần ra `lib/dms/searchCore.ts` dùng chung server+client.
- Payload search: **132KB → ~5–8KB br/trang** + facet counts nhỏ.
- **Phương án giảm rủi ro (tùy chọn interim)**: nếu chưa kịp server-side facet, bước đệm dùng `fields=lite` full-list (~40KB br) để cắt ~70% payload mà giữ nguyên logic client — nhưng **mục tiêu cuối là server-side**.

### (3)(4) ReplacePage + ReplaceTargetPicker → picker server-side
- Thay "tải full rồi lọc client" bằng **typeahead**: `DocumentPicker` gọi `/api/documents?q=<gõ>&pageSize=20&fields=lite` (debounce).
- Preset `?old=<id>` (ReplacePage): resolve bằng `/api/documents/<id>` (detail, ~1KB) thay vì tìm trong full list.
- Gộp: tạo hook dùng chung `useDocSearch(term)` cho cả 2 (và (5)).

### (5) useAllDocs → đổi tên/thu hẹp phạm vi
- Đổi thành **`useDocSearch`** (typeahead) + hàm `resolveBySoVanBan(code)` gọi `/api/documents?q=<code>&pageSize=5&fields=lite`.
- Không còn tải toàn kho. Các tab Liên quan/Thay thế ở Detail dùng typeahead + resolve.
- Giữ `invalidateAllDocs()` API (đổi tên `invalidateDocSearchCache`) để không vỡ caller.

---

## 3. Thay đổi `/api/documents` (route.ts)

| Hạng mục | Hiện tại | Đề xuất |
|---|---|---|
| Phân trang | chỉ khi có `page/pageSize` (mặc định trả FULL) | **Mặc định phân trang bắt buộc**: `pageSize` default **50** (có thể 20), cap cứng **100** |
| Full dataset | mặc định | chỉ khi `all=1` (nội bộ/admin) — log cảnh báo + (tùy) chặn theo allowlist |
| Search `q` | in-memory, trả tất cả match | in-memory trên cache **+ phân trang** + (tùy) relevance/sort server-side |
| Facets | không | (Phase 2) trả `facets{value,count}` khi `?facets=1` |
| Field | full IDocument (~2.2KB/doc) | `fields=lite` (mặc định cho list/search) trả **tập tối thiểu**; `fields=full` khi cần |
| Response shape | `{documents,total,count,...}` | **giữ nguyên** + luôn có `page,pageSize,totalPages` (additive) |

**Tập field `lite` đề xuất** (xác nhận lại theo `searchTypes.toSearchDoc`/`scoreDocument`/`FACET_DEFS` khi code):
`id, soVanBan, trichYeu, ngayBanHanh, namBanHanh, loaiVanBan, loaiVanBanKey, loaiTaiLieu, nhomTaiLieu, loaiVanBanPhapLy, chuDeNghiepVu, donViPhatHanh, donViSoHuu, donViCode, nguoiKy, trangThai, mucDoBaoMat, fileKind, metadataConfidence, nguonMetadata, hasEditableSource(bool), tags`
**Loại khỏi lite** (nguồn phình payload): `serverRelativeUrl, folderUrl, webUrl, editableSource(object), fileName dài, author/editor/created/modified` (các field `(doc as any)`), `vanBanLienQuan/vanBanThayThe` (chỉ cần ở detail).

> Ước tính: lite + pageSize=50 → ~**8–12KB br/req** (so 132KB). pageSize=20 → ~5KB.

---

## 4. Kiểm tra tương thích (compatibility)

| Rủi ro | Kiểm chứng |
|---|---|
| **Detail phụ thuộc full list?** | Detail dùng `/api/documents/[id]` (cache lookup) — KHÔNG cần full. `useAllDocs` (tab liên quan) → chuyển typeahead + resolve. ✔ cần test tab Liên quan/Thay thế. |
| **Dashboard số liệu sai?** | Server `derive.ts` phải cho **cùng kết quả** như client `dashboardTypes` (KPIs, byType/byDept/byYear, recent). → test đối chiếu số liệu trước/sau. |
| **Search filter đúng?** | `scoreDocument`/facet/sort chuyển server phải **byte-identical** logic → tách `searchCore.ts` dùng chung, thêm unit test so client cũ vs server mới trên vài query. |
| **Replace tìm được văn bản cũ?** | Typeahead phải tìm theo `soVanBan`+`trichYeu`; preset `?old=` resolve theo id. → test chọn + preset. |
| **Caller khác /api/documents?** | grep xác nhận chỉ 5 caller (+ route). Thêm `all=1` cho công cụ nội bộ/admin nếu có. → grep lại toàn repo trước khi đổi default. |
| **`fields=lite` thiếu field nào UI đang đọc?** | Đối chiếu `toSearchDoc` (search + replace variant) + `DocumentList` row + `PreviewPane`. |

---

## 5. Test bắt buộc (sau khi code)

1. `npx tsc --noEmit` (typecheck) + `npm run build`.
2. **Thủ công** (đăng nhập thật): Dashboard (KPIs/biểu đồ/recent đúng số), Search (gõ từ khoá, facet, sort, phân trang, preview, mở detail), Detail (tab Liên quan/Thay thế/preview PDF), Replace (chọn cũ + preset `?old=`, ReplaceTargetPicker trong Upload wizard).
3. **Đối chiếu số liệu** Dashboard trước/sau (KPIs, tổng, phân bố) = nhau.
4. **Performance retest Phase A domain** 20/50/**100** (dùng `perf/run-phase.sh`), kỳ vọng 100 VU **PASS** (~như A/B: P95 <1.5s, lỗi <1%, 0 churn). So báo cáo cũ.
5. Kiểm payload: `br` của `/api/documents` (list/search) < ~15KB.

---

## 6. Rủi ro & Rollback

**Rủi ro chính**
- Đổi **default → paginated** là thay đổi hành vi API: caller ngoài dự kiến (nếu có) sẽ chỉ nhận trang đầu. → giảm bằng `all=1` + grep toàn repo trước.
- Chuyển search server-side có thể lệch nhẹ kết quả relevance/facet nếu port sai. → tách `searchCore.ts` + unit test đối chiếu.
- Dashboard aggregate server có thể lệch nếu `derive.ts` khác `dashboardTypes`. → test đối chiếu số.

**Rollback (an toàn, theo lớp)**
- Mã đi theo **feature flag** hoặc theo commit tách nhỏ (Dashboard / API pagination / Search / Pickers riêng) → revert từng phần.
- API giữ `all=1` → nếu frontend lỗi, tạm trỏ caller về `all=1` (khôi phục hành vi cũ) trong khi vá.
- Không đụng SharePoint/Graph/tunnel → rollback chỉ là `git revert` + `npm run build` + `pm2 restart` (đã có quy trình).
- Cache & dữ liệu không đổi cấu trúc → không cần migration, không rủi ro dữ liệu.

---

## Thứ tự triển khai đề xuất (tách commit để rollback dễ)
1. **API**: thêm `pageSize` default + cap 100 + `fields=lite` + `all=1` (giữ `all=1`=hành vi cũ để chưa vỡ caller). *(chưa đổi default)*
2. **Dashboard**: mở rộng `/api/dashboard` (byType/byDept/byYear) + DashboardPage đổi nguồn.
3. **Pickers** (Replace, ReplaceTargetPicker, useAllDocs→useDocSearch): typeahead server-side.
4. **SearchCenter**: server-side search/facet/sort/paginate (tách `searchCore.ts`).
5. **Đổi default `/api/documents` → paginated** (sau khi cả 5 caller đã chuyển) + grep xác nhận không còn caller full.
6. Retest Phase A domain 100 VU → chốt.

> Mỗi bước build/tsc xanh + test màn liên quan trước khi sang bước sau. Bước 1–3 đã cắt phần lớn payload; bước 4–5 hoàn tất.
