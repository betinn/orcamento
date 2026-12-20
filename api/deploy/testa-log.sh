#!/bin/bash
# Confere, com o Caddy da máquina e sem tocar no que está no ar, que o código do link não aparece em log nenhum.
# Uso: bash testa-log.sh <Caddyfile deste diretório>
# Sobe uma cópia numa porta alta de 127.0.0.1, com a API respondendo e com a API fora do ar.
# Os arquivos do teste ficam numa pasta nova em /tmp, que o sistema limpa sozinho.
set -euo pipefail
ORIGEM="${1:?diga o Caddyfile}"
D=$(mktemp -d /tmp/orcamento-testa-log.XXXXXX); SEGREDO=SEGREDOdoLINK0123456789
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
mkdir -p "$D/site/.servidor"; echo inicio > "$D/site/index.html"; echo binario > "$D/site/.servidor/orcamento-api"
# Sem HTTPS, sem a porta de administração, com os arquivos e a API de teste.
sed -e "0,/^{/s//{\n\tadmin off\n\tauto_https off\n\tstorage file_system $(sed 's/\//\\\//g' <<< "$D")\/dados/" \
    -e 's/^orcamento\.rascunhos\.app {/http:\/\/127.0.0.1:18180 {/' \
    -e "s#/var/log/caddy/orcamento.log#$D/acesso.log#" -e "s#/srv/rascunhos/orcamento#$D/site#" \
    -e 's/127\.0\.0\.1:5100/127.0.0.1:18100/' "$ORIGEM" > "$D/Caddyfile"
cat > "$D/api.py" <<'PY'
from http.server import BaseHTTPRequestHandler, HTTPServer
class A(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(303 if 'volta' in self.path else 200)
        self.send_header('Location', '/o/SEGREDOdoLINK0123456789'); self.send_header('Content-Length', '0'); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); self.rfile.read(n)
        self.send_response(200 if n == 5 else 411); self.send_header('Content-Length', '0'); self.end_headers()
    def log_message(self, *a): pass
HTTPServer(('127.0.0.1', 18100), A).serve_forever()
PY
python3 "$D/api.py" & API=$!
caddy run --config "$D/Caddyfile" --adapter caddyfile > "$D/erro.log" 2>&1 &
B=http://127.0.0.1:18180
for _ in $(seq 50); do curl -fs -o /dev/null $B/ && break; sleep .1; done
pede() { curl -s -o /dev/null -D - -H "Referer: $B/o/$SEGREDO" -H "Authorization: Link $SEGREDO" "$B$1"; }
falha() { echo "FALHOU: $*" >&2; tail -5 "$D/erro.log" >&2; exit 1; }
[ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Transfer-Encoding: chunked' -d '{"a"}' $B/api/aviso)" = 200 ] || falha "aviso em pedaços recusado"
# Vinte envios que param no meio não podem prender a API, que neste teste atende um por vez.
for _ in $(seq 20); do (exec 3<> /dev/tcp/127.0.0.1/18180; printf 'POST /api/aviso HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 900\r\n\r\n{' >&3; sleep 8) & done
sleep 1; curl -fs -m 3 -o /dev/null $B/api/publico || falha "envio lento prendeu a API"
for vez in "API no ar" "API fora do ar"; do
  for c in "/o/$SEGREDO" "/o/$SEGREDO?x=1" "/api/volta?s=$SEGREDO" "/api/orcamentos/$SEGREDO" /api/publico; do
    r=$(pede "$c"); grep -qi '^x-robots-tag: noindex, nofollow' <<< "$r" || falha "$vez, sem noindex"
    grep -qi '^referrer-policy: no-referrer' <<< "$r" || falha "$vez, sem no-referrer"
    [ "$vez" != "API no ar" ] || grep -qi '^cache-control: no-store' <<< "$r" || falha "sem no-store"
  done
  pede /.servidor/orcamento-api | grep -q ' 404' || falha "o binário foi servido"
  kill $API 2>/dev/null || true; wait $API 2>/dev/null || true
done
pede / | grep -qi '^x-robots-tag' && falha "noindex na página inicial"
sleep 1
[ "$(grep -c . "$D/acesso.log")" -ge 12 ] || falha "o log de acesso ficou vazio"
grep -l "$SEGREDO" "$D/acesso.log" "$D/erro.log" && falha "o código do link apareceu no log"
echo "ok: o código do link não aparece em log nenhum"
