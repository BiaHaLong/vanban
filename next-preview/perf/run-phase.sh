#!/usr/bin/env bash
# Chạy 1 phase: bật sampler tài nguyên (nền) + harness load, rồi trích lỗi Graph/SharePoint từ pm2 log trong cửa sổ chạy.
# Dùng:  DMS_COOKIE='...' ./run-phase.sh <scenario> <vus> <duration> <ramp>
# Ví dụ: DMS_COOKIE='__Secure-next-auth.session-token=..' ./run-phase.sh read 20 60 10
set -u
DIR="$(cd "$(dirname "$0")" && pwd)"
SCEN="${1:?scenario}"; VUS="${2:?vus}"; DUR="${3:-60}"; RAMP="${4:-10}"
APP="${PM2_APP:-vanban}"
WIN=$(( RAMP + DUR + 5 ))
LABEL="${SCEN}_vus${VUS}"
LOGSTAMP=$(date +%s)

echo "▶ PHASE $LABEL  (window ${WIN}s)"
# 1) sampler nền
node "$DIR/dms-sampler.mjs" "$WIN" "$LABEL" &
SAMPLER_PID=$!
# 2) harness (foreground)
node "$DIR/dms-loadtest.mjs" --scenario "$SCEN" --vus "$VUS" --duration "$DUR" --ramp "$RAMP" ${EXTRA_ARGS:-}
wait $SAMPLER_PID 2>/dev/null

# 3) lỗi Graph/SharePoint từ pm2 log trong ~window vừa rồi
echo ""
echo "── Lỗi Graph/SharePoint (pm2 log, cửa sổ gần đây) ──"
pm2 logs "$APP" --lines 400 --nostream 2>/dev/null \
  | grep -aiE "\[graph\]|GraphError|429|throttl|ETIMEDOUT|502|504|Retry-After|unhandled|SharePoint" \
  | tail -25 || echo "(không thấy lỗi Graph trong log gần đây)"
echo "── hết phase $LABEL ──"
