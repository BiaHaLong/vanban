# BÀN GIAO SESSION — BHL DMS "Quản lý văn bản" (01-vanban)

> Ngày bàn giao: 2026-11-09. Doc này để session mới tiếp quản không mất context.
> Repo: `https://github.com/BiaHaLong/vanban.git` (đã transfer từ `cuongpham1201` → org `BiaHaLong`).

---

## 1. Sản phẩm & kiến trúc tổng quát

- **App**: DMS "Quản lý văn bản" — Next.js 14 App Router, TypeScript, NextAuth (Azure AD/M365), Microsoft Graph, SharePoint Online. Có tích hợp Teams (SSO, Activity Feed, deep link) + AI gợi ý metadata (Azure OpenAI gpt-4o-mini).
- **Domain prod**: `https://vanban.biahalong.com`
- **Nguồn dữ liệu văn bản**: SharePoint list **"DMS Library"** tại site `vanbandieuhanh`.
  - 1 văn bản chính = 1 file **PDF**. File `.docx/.doc` cùng tên (cùng folder) = "bản mềm" đính kèm.
  - Cấp 1 folder trong library = "cấp lưu trữ" (vd `[16] Phòng Hành Chính - Nhân Sự`).

## 2. Deploy topology & QUY TẮC LÀM VIỆC (bắt buộc tuân thủ)

- **DEV**: `/data/dev/vanban` — branch `feature/dms-softcopy-phase-v2`. Code + build + test ở đây.
- **PROD**: `/data/homelab/apps/vanban` — branch `main`, chạy pm2 process **`vanban`** (PORT 3004). App code nằm trong subfolder **`next-preview/`**.
- **Remote**: `origin = github.com/BiaHaLong/vanban.git`. Credential helper = `store` (token github.com đã cache; fetch/push đều OK sau transfer).
- **Deploy = promote-to-main**:
  1. DEV: `git add <đúng file> && git commit && git push origin HEAD:main`
  2. PROD: `cd /data/homelab/apps/vanban && git pull --ff-only origin main`
  3. PROD: `cd next-preview && npm run build` (phải exit 0)
  4. PROD: `pm2 restart vanban --update-env`
  5. Smoke: `curl -s -o /dev/null -w '%{http_code}' localhost:3004/` → 307; check pm2 online + logs.
- **KHÔNG tự ý** push/pull/deploy/restart production khi chưa có duyệt rõ ràng của user.
- **CHỈ commit đúng các file đã nêu**. KHÔNG commit: `perf/`, `ai-audit.json`, `.env*`, file test/harness, `public/icons/*` thử nghiệm, `teams/*.zip`, `teams/manifest.json` (đang sửa dở, chưa chốt).
- Báo cáo cho user bằng **code block tiếng Việt**; audit trước, chờ duyệt mới code/commit/deploy.
- KHÔNG tạo văn bản test / gửi email/Teams test trên production.

## 3. Trạng thái hiện tại (tại thời điểm bàn giao)

- DEV HEAD = PROD HEAD = `origin/main` = **`f3affb2`** (đồng bộ sạch, pm2 online).
- 2 commit gần nhất của session này (đã deploy prod):
  - `2f8121b` fix(dms): resolve new-document 404 — raise cache cap + direct-by-id fallback
  - `f3affb2` feat(dms): search toggle to include orphan Word (.docx) documents

## 4. Việc đã làm trong session này

### 4.1 Fix bug "văn bản mới upload → 404 / không hiện ở Search" (commit `2f8121b`)
- **Root cause**: `lib/dms/documentsCache.ts` nạp item theo id tăng dần (cũ trước) rồi dừng ở `SAFETY_MAX=2000`; library đã >2000 item → VB mới nhất bị rớt khỏi cache.
- **Fix**: nâng `SAFETY_MAX` 2000→5000 + cảnh báo `[CACHE][WARN]` khi còn chạm trần; thêm `fetchDocumentByIdDirect()` (đọc trực tiếp 1 item theo id). `GET /api/documents/[id]` fallback direct-by-id khi cache miss. Upload read-back dùng direct-by-id + rebuild cache nền.

### 4.2 Nút tick "Tìm cả bản Word (.docx)" ở Search (commit `f3affb2`)
- Kho có ~267 file Word mồ côi PDF (MTCV cấp chức danh) bị `pairDocuments` ẩn.
- **Thêm**: `collectOrphanWordDocs()` (pairDocuments.ts) → `CachedDocs.orphanDocs[]` (để riêng). `GET /api/documents?includeDocx=1` gộp thêm. Checkbox ở `SearchSubBar` (nhớ qua localStorage). Mặc định TẮT → hành vi cũ giữ nguyên. Kết quả .docx có icon "DOC"; mở qua fallback direct-by-id + thẻ "tải/mở file gốc SharePoint".
- Log prod xác nhận: `orphanWord=267`.

### 4.3 Thao tác SharePoint qua Graph (KHÔNG đụng code — chỉ data/schema)
Dùng **app-only token** (client_credentials) đọc `.env.production`, roles có: `Sites.Manage.All`, `Sites.ReadWrite.All`, `Files.ReadWrite.All` → đủ quyền tạo/đổi folder + sửa cột choice + sửa item. Đã thực hiện:
- Đổi `[28] Văn Bản Đến` → **`[30] Văn Bản Đến`** (folder + choice DonViSoHuu + migrate 8 văn bản).
- Tạo folder **`[28] Phòng Công nghệ thông tin`** + thêm vào choice `DonViSoHuu`.
- (User tự thêm trước đó) folder + choice **`Công đoàn`** (lưu ý: CHƯA có tiền tố `[NN]` — đề xuất chuẩn hoá thành `[21]` hoặc `[23]` nếu user muốn).
- Thêm **`CNTT - Phòng Công nghệ thông tin`** vào cột **`DonViPhatHanh`** (hiện 40 giá trị).

## 5. Kiến thức then chốt về metadata "cấp lưu trữ" (DỄ NHẦM — đọc kỹ)

- App có **2 khái niệm "Cấp lưu trữ" từ 2 nguồn**:
  - **Upload** (`/api/dms/metadata-choices` → `listStorageFolders()`): đọc **folder thật live** (Graph `/drives/{DMS}/root/children`). Route `force-dynamic`, không cache server; client chỉ fetch 1 lần lúc mở trang → sửa SharePoint xong phải **F5** trang Upload mới thấy.
  - **Dashboard / Search facet / Chi tiết**: tính từ **metadata `DonViSoHuu`** của các VB đã có (`computeStorageFolders`, `FACET_DEFS donViSoHuu`). Folder RỖNG không hiện tới khi có ≥1 VB gắn giá trị đó. Cache documents TTL 5 phút (stale-while-revalidate).
- **Cột `DonViSoHuu` là CHOICE** (danh sách cố định, dạng `[NN] Tên`). Khi lưu VB, `coerceFields` **BỎ QUA** giá trị không nằm trong choice → muốn 1 cấp lưu trữ mới dùng được phải **thêm vào choice `DonViSoHuu`** trước (và tạo folder thật cho dropdown Upload).
- **NHẦM CỘT thường gặp**: nhãn form **"Đơn vị soạn thảo"** thực chất gắn cột **`DonViPhatHanh`** (KHÔNG phải `DonViSoanThao`). Thêm giá trị phải thêm vào `DonViPhatHanh`.
- `getListColumns` cache theo **instance** (mỗi request tạo instance mới) → không cần restart app khi đổi schema; chỉ cần client F5.

## 6. Cách chạy thao tác SharePoint admin qua Graph (mẫu, read-only an toàn)

Chạy từ `/data/homelab/apps/vanban/next-preview` (có `.env.production`). Mẫu lấy token + đọc:
```js
// node .mjs — đọc .env.production, lấy app-only token, gọi Graph
const env={}; for (const l of fs.readFileSync('.env.production','utf8').split('\n')){const m=l.match(/^([A-Z0-9_]+)=(.*)$/); if(m) env[m[1]]=m[2].replace(/^["']|["']$/g,'');}
const tok = await fetch(`https://login.microsoftonline.com/${env.AZURE_AD_TENANT_ID}/oauth2/v2.0/token`,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:env.AZURE_AD_CLIENT_ID,client_secret:env.AZURE_AD_CLIENT_SECRET,scope:'https://graph.microsoft.com/.default',grant_type:'client_credentials'})}).then(r=>r.json());
// site: /sites/${env.SP_SITE_HOSTNAME}:${env.SP_SITE_PATH}  | list: tìm theo SP_DMS_LIBRARY_NAME
```
- Site/list IDs: `DMS Library` list id = `6afccd49-600e-4a86-8988-9a656688e360`.
- **Luôn viết script vào scratchpad, chạy, rồi XÓA** (tránh để lộ secret / rác).
- Thao tác GHI (tạo folder/sửa choice/sửa item) chỉ làm khi user duyệt rõ; làm theo thứ tự an toàn (thêm choice mới → migrate item → gỡ choice cũ → đổi tên folder).

## 7. Việc còn treo / đề xuất tiếp theo

1. **Chuẩn hoá folder "Công đoàn"** → `[21] Công đoàn` hoặc `[23] Công đoàn` (số trống) + cập nhật choice `DonViSoHuu` tương ứng. (Chờ user chốt số.)
2. **Teams manifest v1.0.19** (`teams/manifest.json`, uncommitted): đã thêm `staticTab.websiteUrl` cho "Go to website". Packet `teams/vanbandieuhanh-teams-app-v1.0.19.zip` đã gửi user upload Teams Admin. Chưa quyết commit manifest.
3. **Bell notification đang TẮT trên UI** (`components/shell/AppBar.tsx` — comment 2 dòng). Khôi phục = bỏ comment import + `<NotificationBell/>`.
4. **getUserReadIds chưa tối ưu** (`$top=1000`, không `$filter`/pagination trên DMSNotificationReads ~1800 rows) → nguồn gây Graph 429 + mark-all-read không bền. Đề xuất: server-side `$filter` theo UserEmail + pagination. (Đã audit, chưa làm.)
5. **Thông báo "quá nhiều / nội dung rút gọn"** (đã chẩn đoán, chưa sửa): mỗi VB bắn 2 kênh (email everyone@ + Teams Activity); previewText Teams mặc định `{{donViSoHuu}} · {{loaiTaiLieu}} · {{ngayBanHanh}}` dễ ra "—" khi loaiTaiLieu trống. Cân nhắc đổi previewText sang `{{soVanBan}} - {{trichYeu}}` (sửa ở Template Manager, không cần deploy) hoặc tắt bớt 1 kênh.

## 8. Ràng buộc kỹ thuật cần nhớ

- Notifications phải **fire-and-forget** (KHÔNG await trong route ghi) — Teams fan-out ~240 user tuần tự 200ms → nếu await sẽ 504/duplicate. Xem `app/api/documents/upload/route.ts` (đã `void notifyNewDocument(...)`).
- Store in-memory (idempotency/dedup/template cache) **reset khi pm2 restart** — không bền qua nhiều instance.
- `instrumentation.ts` có hook ipv4-first DNS (egress IPv6 hỏng) + prewarm documents cache lúc boot.
