// Ambiente local completo: o site com a CSP de produção e, por trás, a API, com InfinitePay e Brevo de mentira.
// Uso, depois de `cargo build` em api/: node tests/servidor-falso.mjs
// Opcionais: CARGO_TARGET_DIR (onde está o build), PORTA_API e ORCAMENTO_BANCO (padrão teste.db).
// Abra http://localhost:5180. O checkout falso tem os botões para pagar, pagar menos e pagar sem avisar.
// A última carta enviada fica em http://localhost:5181/cartas.

import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const SITE = 'http://localhost:5180';
const PORTA_API = Number(process.env.PORTA_API) || 5100;
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const corpoDe = async (req) => { const partes = []; for await (const p of req) partes.push(p); return Buffer.concat(partes).toString(); };

// ---------- InfinitePay e Brevo ----------

const seguro = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const links = new Map();
const pagos = new Map();
const cartas = [];
const json = (res, status, v) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:5181');
  if (req.method === 'POST') {
    const c = JSON.parse((await corpoDe(req)) || '{}');
    if (url.pathname === '/links') {
      if (c.handle === 'desligada') return json(res, 404, { error: 'external_checkout_not_enabled' });
      const id = randomUUID();
      links.set(id, { ...c, id });
      return json(res, 200, { url: 'http://127.0.0.1:5181/pagar/' + id });
    }
    if (url.pathname === '/payment_check') {
      const p = pagos.get(c.transaction_nsu);
      const vale = p && p.handle === c.handle && p.order_nsu === c.order_nsu;
      return json(res, 200, vale ? { success: true, paid: true, amount: p.amount, paid_amount: p.amount, installments: 1, capture_method: p.metodo } : { success: false, paid: false });
    }
    if (url.pathname === '/v3/smtp/email') { cartas.push(c); return json(res, 201, { messageId: '1' }); }
  }
  if (url.pathname === '/cartas') return json(res, 200, cartas);
  const [, acao, id] = url.pathname.split('/');
  const link = links.get(id);
  if (!link) return json(res, 404, {});
  const valor = link.items.reduce((s, i) => s + i.price * i.quantity, 0);
  if (acao === 'feito') {
    const modo = url.searchParams.get('modo');
    const t = randomUUID();
    const metodo = modo === 'cartao' ? 'credit_card' : 'pix';
    pagos.set(t, { handle: link.handle, order_nsu: link.order_nsu, amount: modo === 'menos' ? 100 : valor, metodo });
    const avisa = () => fetch(SITE + '/api/aviso', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice_slug: id, amount: valor, paid_amount: valor, capture_method: metodo, transaction_nsu: t, order_nsu: link.order_nsu, receipt_url: 'x', items: link.items }),
    }).catch(() => {});
    if (modo !== 'sem-aviso') { await avisa(); await avisa(); }
    const volta = new URL('/api/volta', SITE);
    for (const [k, v] of Object.entries({ receipt_url: 'https://recibo', order_nsu: link.order_nsu, slug: link.id, capture_method: metodo, transaction_nsu: t })) volta.searchParams.set(k, v);
    res.writeHead(302, { Location: url.searchParams.get('volta') === 'nao' ? '/pagar/' + link.id : volta.href });
    return res.end();
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  const b = (modo, nome) => `<p><a id="${modo}" href="/feito/${link.id}?modo=${modo}" style="display:block;padding:16px;background:#0a7;color:#fff;border-radius:10px;text-decoration:none;text-align:center">${nome}</a></p>`;
  res.end(`<!doctype html><meta name=viewport content="width=device-width"><title>Checkout falso</title><body style="font:17px sans-serif;max-width:420px;margin:40px auto;padding:0 20px">
    <p>InfinitePay de mentira, só para teste</p><h1>R$ ${(valor / 100).toFixed(2).replace('.', ',')}</h1><p>${seguro(link.items[0].description)}</p>
    ${b('pix', 'Pagar com Pix')}${b('cartao', 'Pagar com cartão')}${b('menos', 'Pagar só R$ 1,00')}${b('sem-aviso', 'Pagar sem aviso ao servidor')}`);
}).listen(5181, '127.0.0.1');

// ---------- Site ----------

createServer(async (req, res) => {
  const url = new URL(req.url, SITE);
  const padrao = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', 'Referrer-Policy': 'strict-origin-when-cross-origin' };
  if (url.pathname === '/evento') { res.writeHead(204); return res.end(); }
  const [, area, resto] = /^\/(api|o)\/([\w/-]*)$/.exec(url.pathname) || [];
  if (area) {
    const headers = { ...req.headers, 'x-forwarded-for': '203.0.113.9' };
    const p = request({ host: '127.0.0.1', port: PORTA_API, method: req.method, path: `/${area === 'o' ? 'o' : 'api'}/${resto.split('/').map(encodeURIComponent).join('/')}?${url.searchParams}`, headers }, (r) => {
      const saida = { ...padrao, 'Referrer-Policy': 'no-referrer' };
      for (const nome of ['Content-Type', 'Cache-Control', 'X-Robots-Tag', 'Retry-After']) if (r.headers[nome.toLowerCase()]) saida[nome] = r.headers[nome.toLowerCase()];
      // A API só manda de volta para o próprio site.
      if (r.headers.location) { const volta = new URL(r.headers.location, SITE); saida.Location = `${SITE}/${volta.pathname.slice(1)}${volta.hash}`; }
      res.writeHead(r.statusCode, saida);
      r.pipe(res);
    });
    p.on('error', () => { res.writeHead(502); res.end(); });
    return req.pipe(p);
  }
  let arquivo = normalize(join(RAIZ, decodeURIComponent(url.pathname)));
  if (arquivo.endsWith('\\') || arquivo.endsWith('/')) arquivo = join(arquivo, 'index.html');
  try {
    if (!arquivo.startsWith(normalize(RAIZ))) throw new Error();
    const dados = await readFile(arquivo);
    res.writeHead(200, { ...padrao, 'Content-Type': TIPOS[extname(arquivo)] || 'application/octet-stream' });
    res.end(dados);
  } catch { res.writeHead(404, padrao); res.end('404'); }
}).listen(5180, '127.0.0.1');

const binario = join(process.env.CARGO_TARGET_DIR || join(RAIZ, 'api', 'target'), 'debug', 'orcamento-api');
const api = spawn(binario, [], {
  stdio: 'inherit',
  env: {
    ORCAMENTO_BANCO: 'teste.db', ...process.env, ORCAMENTO_DESENVOLVIMENTO: '1', ORCAMENTO_SITE: SITE, ORCAMENTO_ESCUTA: '127.0.0.1:' + PORTA_API,
    ORCAMENTO_INFINITEPAY: 'http://127.0.0.1:5181', ORCAMENTO_BREVO: 'http://127.0.0.1:5181', ORCAMENTO_BREVO_CHAVE: 'de-mentira', ORCAMENTO_PRO_TAG: 'pro-de-teste',
  },
});
api.on('exit', (c) => process.exit(c ?? 1));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { api.kill(); process.exit(0); });
console.log('site em ' + SITE);
