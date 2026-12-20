import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { contraste, corDaImagem, legivel, sobre } from '../js/cores.js';
import { documentoValido } from '../js/db.js';
import { SERVICOS } from '../js/servicos.js';
import { totais } from '../js/formato.js';
import { aparenciaAtual, pro, usaConta } from '../js/plano.js';

const raiz = new URL('../', import.meta.url);
const le = (c) => readFileSync(new URL(c, raiz), 'utf8');
const SITE = 'https://orcamento.rascunhos.app/';

const paginas = [
  ...readdirSync(raiz).filter((f) => f.endsWith('.html')),
  ...readdirSync(raiz, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(new URL(d.name + '/index.html', raiz))).map((d) => d.name + '/index.html'),
];
const endereco = (arquivo) => SITE + arquivo.replace(/index\.html$/, '');

test('toda página pública está no sitemap, e só elas', () => {
  const noMapa = [...le('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc><lastmod>\d{4}-\d\d-\d\d</g)].map((m) => m[1]);
  assert.deepEqual([...noMapa].sort(), paginas.map(endereco).sort());
  assert.ok(!noMapa.some((u) => /\/(o|api)\//.test(u)));
  const robots = le('robots.txt');
  assert.ok(robots.includes(SITE + 'sitemap.xml'));
  assert.ok(!/^Disallow/m.test(robots), 'bloquear /o/ esconderia o noindex do buscador');
});

test('cada página tem título, descrição, um h1, canonical e imagem próprios', () => {
  const vistos = new Set();
  for (const p of paginas) {
    const html = le(p);
    const acha = (re) => { const m = re.exec(html); assert.ok(m, `${p}: ${re}`); return m[1]; };
    for (const valor of [acha(/<title>([^<]+)</), acha(/name="description" content="([^"]+)"/)]) {
      assert.ok(!vistos.has(valor), `repetido: ${valor}`);
      vistos.add(valor);
    }
    assert.equal(acha(/rel="canonical" href="([^"]+)"/), endereco(p));
    assert.equal(html.match(/<h1/g).length, 1, p);
    assert.ok(html.includes('<html lang="pt-BR">'));
    assert.ok(!/ style=|<script>|javascript:/.test(html), `${p}: a CSP barra`);
    assert.ok(existsSync(new URL(acha(/og:image" content="https:\/\/orcamento\.rascunhos\.app\/([^"]+)"/), raiz)), p);
    for (const [, alvo] of html.matchAll(/(?:src|href)="\/([^"#]+)"/g)) {
      assert.ok(existsSync(new URL(alvo.endsWith('/') ? alvo + 'index.html' : alvo, raiz)), `${p}: /${alvo}`);
    }
    for (const [, bloco] of html.matchAll(/ld\+json">(.+?)<\/script>/g)) {
      const perguntas = JSON.parse(bloco)['@graph'].find((g) => g['@type'] === 'FAQPage').mainEntity;
      const visivel = html.replace(/<script[^]*?<\/script>/g, '').replace(/<[^>]+>/g, '');
      for (const q of perguntas) assert.ok(visivel.includes(q.name) && visivel.includes(q.acceptedAnswer.text), `${p}: ${q.name}`);
    }
  }
});

test('os botões das páginas de serviço levam a itens que existem', () => {
  for (const p of paginas) {
    for (const [, servico] of le(p).matchAll(/#\/comecar\/([a-z-]+)/g)) assert.ok(servico === 'orcamento' || SERVICOS[servico]?.length > 3, servico);
  }
  for (const s of Object.keys(SERVICOS)) assert.ok(le(`orcamento-${s}/index.html`).includes(`#/comecar/${s}"`));
});

test('tudo o que o app carrega está na lista do service worker', () => {
  const lista = le('sw.js');
  const faltam = readdirSync(new URL('js/', raiz)).filter((f) => f !== 'cliente.js' && !lista.includes(`'js/${f}'`));
  assert.deepEqual(faltam, []);
  for (const [, f] of lista.matchAll(/'((?:js|css|icones)\/[^']+|[a-z]+\.(?:html|webmanifest))'/g)) assert.ok(existsSync(new URL(f, raiz)), f);
  const fora = new RegExp(/SEMPRE_DA_REDE = \/(.+)\/;/.exec(lista)[1]);
  for (const c of ['/api/planos', '/o/abc', '/evento', '/VERSAO']) assert.ok(fora.test(c), c);
  for (const c of ['/', '/orcamento-pintura/', '/js/app.js', '/recibo/']) assert.ok(!fora.test(c), c);
});

test('contas com quantidade fracionada, as mesmas do servidor', () => {
  for (const caso of JSON.parse(le('tests/contas.json'))) assert.equal(totais(caso).total, caso.total);
});

test('cor da empresa', () => {
  for (const cor of ['#ffff00', '#15305b', '#ffffff', '#00ff00', '#7f7f7f', '#e91e63']) {
    assert.ok(contraste(legivel(cor), '#ffffff') >= 4.5, cor);
    assert.ok(contraste(sobre(cor), cor) >= 4.5, cor);
  }
  assert.equal(corDaImagem([255, 255, 255, 255, 200, 20, 20, 255, 200, 20, 20, 255, 0, 0, 255, 10]), '#c81414');
  assert.equal(corDaImagem([0, 0, 0, 255, 255, 255, 255, 255]), '');
});

test('o plano vence sozinho e nada se perde', () => {
  const conta = { proAte: Date.now() + 1000, aparencia: { cor: '#aa0000', modelo: 'faixa' } };
  usaConta(conta, { url: 'data:x' });
  assert.deepEqual(aparenciaAtual(), { pro: true, logo: 'data:x', cor: '#aa0000', modelo: 'faixa' });
  assert.equal(pro(conta.proAte + 1), false);
  usaConta({ ...conta, proAte: Date.now() - 1 }, { url: 'data:x' });
  assert.deepEqual(aparenciaAtual(), { pro: false, logo: '', cor: '#15305b', modelo: 'classico' });
});

test('backup mexido não traz link de outro site nem código no lugar de número', () => {
  const bom = { id: 'a-1', numero: 3, cliente: { nome: 'x' }, itens: [], link: { url: 'https://s/o/abc' } };
  assert.deepEqual(documentoValido(bom, 'https://s').link, bom.link);
  const mau = documentoValido({ ...bom, numero: '<img>', link: { url: 'https://s.mau/o/abc' }, pendencias: [1] }, 'https://s');
  assert.deepEqual([mau.numero, mau.link, mau.pendencias], [null, null, null]);
  for (const d of [null, {}, { ...bom, id: '"><b>' }, { ...bom, itens: 1 }]) assert.equal(documentoValido(d, 'https://s'), null);
});
