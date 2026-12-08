# Audit & tối ưu tầng biên — Cloudflare Tunnel cho vanban.biahalong.com

> Bối cảnh: Phase A chứng minh app đọc tốt qua `localhost:3004` (184 rps @ P95 6ms, 0 lỗi) nhưng qua domain
> gãy ở ~100 VU (P95 10s, 8% lỗi). Nghẽn ở **Cloudflare Tunnel/edge**, không phải Next.js/nginx/server.
> Tài liệu này CHỈ audit + đề xuất. **Chưa đổi config, chưa restart cloudflared.**

## 1. Config cloudflared hiện tại
- Service: systemd `cloudflared`, `ExecStart=/usr/bin/cloudflared --no-autoupdate --config /etc/cloudflared/config.yml tunnel run`.
- Version **2026.6.0**. Metrics bật ở `http://127.0.0.1:20241/metrics`.
- `config.yml`: **chỉ có `ingress` mapping, KHÔNG có bất kỳ tuning nào** → toàn bộ **mặc định**:
  - `protocol` = quic (mặc định), `ha-connections` = **4**, `edge-ip-version` mặc định.
  - `originRequest` mặc định: `connectTimeout=30s`, `keepAliveConnections=100`, `keepAliveTimeout=1m30s`, `tcpKeepAlive=30s`.
- Origin của vanban = **`http://localhost:3004`** (HTTP thuần, không TLS).

## 2. Tunnel nào & dùng chung với app nào
- Tunnel ID: **`089a2f88-d45d-40c1-9de8-e85974b1d923`** (1 tunnel duy nhất).
- **4 kết nối QUIC HA** tới edge **HKG** (hkg01/08/10/11/12) — gánh **TẤT CẢ** hostname bên dưới:

| Hostname | Origin | Ghi chú |
|---|---|---|
| n8n.zlab.io.vn | :5678 | automation (có thể tải nặng) |
| ai.zlab.io.vn | :3000 | |
| dauthau.zlab.io.vn | :3001 | |
| approval / pheduyet.biahalong.com | :3003 | Approval BHL |
| **vanban.biahalong.com** | **:3004** | **DMS (app này)** |
| nhansu.biahalong.com | :8000 | |
| she.biahalong.com | :3002 | |
| mes-dma / mes-bhl.biahalong.com | :8077 / :8088 | MES (có thể tải nặng) |

→ **vanban đi thẳng tunnel → :3004 (KHÔNG qua nginx/NPM).** 11 hostname **chia nhau 4 đường QUIC** ⇒ vanban cạnh tranh băng thông/stream với MES/n8n. Metrics: `quic_client_closed_connections=59`, `request_errors=193`, `502=19` (tích lũy toàn tunnel) — dấu hiệu churn/nghẽn dưới tải.

## 3. Đề xuất originRequest (an toàn) — leg cloudflared → origin
> LƯU Ý QUAN TRỌNG: leg này chạy tới **loopback (localhost)** và Phase A đã chứng minh **KHÔNG nghẽn**.
> Vì vậy originRequest chỉ là **vệ sinh cấu hình, tác động thấp**. Nghẽn thật ở leg **edge (mục 4)**.

| Tham số | Hiện tại | Đề xuất | Lý do |
|---|---|---|---|
| `http2Origin` | (off) | **KHÔNG set** | Chỉ dùng khi origin là HTTPS/h2. Origin vanban là `http://localhost` → không áp dụng. |
| `noTLSVerify` | (n/a) | **KHÔNG set** | Chỉ cho origin HTTPS self-signed. Origin HTTP → vô nghĩa. |
| `tlsTimeout` | 10s | **KHÔNG set** | Chỉ cho origin TLS. |
| `connectTimeout` | 30s | **10s** | Origin loopback: không connect trong 10s là hỏng → fail nhanh, không giữ stream. |
| `tcpKeepAlive` | 30s | **15s** | Giữ kết nối origin gọn hơn. |
| `keepAliveConnections` | 100 | **128** | Dư cho tải hiện tại; nâng nếu sau này bật PM2 cluster. |
| `keepAliveTimeout` | 1m30s | giữ | OK. |

## 4. Có nên tách tunnel riêng cho vanban? — CÓ (theo bậc rủi ro)
**Nguyên nhân gốc = 4 QUIC HA connections dùng chung cho 11 app.** Hai hướng, làm từ ít rủi ro:

- **Bậc 1 (ít rủi ro, làm trước): tăng HA connections.** Thêm `ha-connections: 8` (hoặc 8→N) vào config → nhiều đường QUIC tới edge hơn cho toàn bộ tunnel. Chỉ cần restart cloudflared (ảnh hưởng ~vài giây tới mọi hostname).
- **Bậc 2 (cô lập triệt để): tách tunnel riêng cho vanban.** Chạy thêm 1 cloudflared instance + tunnel mới, trỏ DNS `vanban.biahalong.com` (CNAME) sang tunnel mới. vanban có 4 QUIC riêng, không cạnh tranh MES/n8n. Chi phí: thêm process + cred + đổi DNS route (thao tác có kiểm soát, có thể rollback).

→ Khuyến nghị: **thử Bậc 1 trước** (rẻ, nhanh), đo lại; nếu vanban vẫn cạnh tranh với MES lúc cao điểm → **Bậc 2**.

## 5. Cache Cloudflare cho GET /api/documents — CẨN TRỌNG, KHÔNG bật như hiện trạng
- **Nội dung**: dữ liệu list là **chung toàn org** (mọi user Read giống nhau) → *về mặt nội dung* là cache được.
- **NHƯNG endpoint bị auth-gate bằng cookie session** (không cookie → 401). Hiện `cf-cache-status: DYNAMIC` (CF không cache khi có cookie).
- **Rủi ro bảo mật nếu bật cache edge ngây thơ**: CF trả bản cache cho request **không có cookie hợp lệ** ⇒ **lộ metadata nội bộ cho người chưa đăng nhập**. Nếu đưa cookie vào Cache Key ⇒ mỗi user 1 key ⇒ **không chia sẻ được** ⇒ vô ích.
- **Khuyến nghị**:
  1. **KHÔNG** bật CF cache trực tiếp cho `/api/documents` khi nó còn auth-gate.
  2. Muốn tận dụng edge cache thì phải **thiết kế lại**: tách một endpoint đọc **public, chỉ metadata không nhạy cảm** + Cache Rule `s-maxage`; hoặc dùng **signed/token cache key**. → cần thay đổi code (ngoài phạm vi hiện tại).
  3. Đòn bẩy an toàn thay thế (không đụng bảo mật): **giảm payload** (phân trang + field tối thiểu) — giảm byte qua tunnel; app đã có micro-cache TTL 5' sẵn.

## 6. Trình tự đề xuất (chưa thực thi — chờ duyệt)
1. **Re-test từ máy NGOÀI** (không hairpin) để có số liệu người dùng thật + tách latency client→edge khỏi trần tunnel. *(Test hiện tại bắn từ chính server → hairpin VN↔HKG nhiều lần → latency bi quan; nhưng trần đồng thời do 4 QUIC là thật.)*
2. Áp **Bậc 1** (`ha-connections: 8` + originRequest như mục 3) → restart cloudflared (cửa sổ bảo trì, ảnh hưởng mọi hostname vài giây) → chạy lại Phase A domain 20→50→100.
3. Nếu chưa đạt → **Bậc 2** (tách tunnel riêng cho vanban).
4. Song song (khi được phép sửa code): **giảm payload** `/api/documents`; cân nhắc redesign để cache edge an toàn.
5. Sau khi domain đạt → mới quyết **Phase B PDF**.

## Snippet config đề xuất (THAM KHẢO — chưa áp dụng)
```yaml
tunnel: 089a2f88-d45d-40c1-9de8-e85974b1d923
credentials-file: /etc/cloudflared/089a2f88-d45d-40c1-9de8-e85974b1d923.json

protocol: quic
ha-connections: 8          # 4 -> 8 (Bậc 1)
edge-ip-version: auto

originRequest:              # áp cho mọi ingress; leg -> origin loopback
  connectTimeout: 10s
  tcpKeepAlive: 15s
  keepAliveConnections: 128
  keepAliveTimeout: 90s
  # KHÔNG set http2Origin / noTLSVerify / tlsTimeout (origin là http://localhost)

ingress:
  - hostname: vanban.biahalong.com
    service: http://localhost:3004
  # ... giữ nguyên các hostname khác ...
  - service: http_status:404
```
> Áp dụng = sửa `/etc/cloudflared/config.yml` (root) + `systemctl restart cloudflared` → **ảnh hưởng TẤT CẢ hostname vài giây**. Cần bạn xác nhận + chọn cửa sổ bảo trì.
