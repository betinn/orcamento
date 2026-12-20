import test from 'node:test';
import assert from 'node:assert/strict';
import { corpoDe, recebeCliente, recebeDocumento, resumoDe } from '../js/copia.js';
import { aplica, conteudoDe } from '../js/situacao.js';

const SITE = 'https://x';
const doc = (mais = {}) => ({
  id: 'doc-1', numero: 7, criadoEm: '2027-01-10T12:00:00.000Z', atualizadoEm: '2027-01-10T12:00:00.000Z', situacao: 'orcamento',
  numeroRecibo: null, aprovadoEm: null, pagoEm: null, clienteId: 'c1', cliente: { nome: 'Maria', telefone: '' },
  itens: [{ descricao: 'Pintura', quantidade: 2, valor: 5000 }], desconto: 0, validadeDias: 15, prazo: '', formaPagamento: '', observacao: '', ...mais,
});
const resumo = (mais = {}) => ({
  docId: 'doc-1', codigo: 'abc', url: 'https://x/o/abc', versao: 1, ativo: true, total: 10000, abertoEm: null, aprovadoEm: null, aprovadoPor: null, pago: null, ...mais,
});
const enviado = (mais) => aplica(doc(), resumo(mais), conteudoDe(doc()));
const recebe = (local, d, em = 5) => recebeDocumento(local, 'doc-1', corpoDe('doc', d), em, SITE);

test('o resumo não liga para a ordem dos campos, só para o conteúdo', () => {
  const d = corpoDe('doc', doc());
  const virado = Object.fromEntries(Object.entries(d).reverse());
  assert.equal(resumoDe(d), resumoDe(virado));
  assert.equal(resumoDe(d), resumoDe({ ...d, reciboCodigo: null }));
  assert.notEqual(resumoDe(d), resumoDe({ ...d, itens: [] }));
});

test('o link e as datas do aparelho não vão na cópia', () => {
  const corpo = corpoDe('doc', { ...enviado(), pendencias: [{ op: 'pago' }], reciboSemValor: 'REC-0001' });
  for (const campo of ['id', 'link', 'pendencias', 'atualizadoEm', 'reciboSemValor']) assert.equal(campo in corpo, false, campo);
});

test('aparelho novo recebe orçamento e recibo inteiros, e nada fica por enviar', () => {
  const recibo = doc({ soRecibo: true, situacao: 'pago', numero: null, numeroRecibo: 3, pagoEm: '2027-01-11T12:00:00.000Z' });
  for (const d of [doc(), recibo, doc({ situacao: 'aprovado', aprovadoEm: '2027-01-11T12:00:00.000Z' })]) {
    const novo = recebe(undefined, d);
    assert.equal(novo.situacao, d.situacao);
    assert.equal(novo.numeroRecibo, d.numeroRecibo);
    assert.equal(novo.criadoEm, d.criadoEm);
    assert.equal(resumoDe(corpoDe('doc', novo)), resumoDe(corpoDe('doc', d)));
  }
});

test('com link, quem diz a situação é o link; a mudança de outro aparelho entra', () => {
  const aprovado = enviado({ aprovadoEm: 2, aprovadoPor: 'Maria' });
  const mesmo = recebe(aprovado, doc());
  assert.equal(mesmo.situacao, 'aprovado');
  assert.equal(mesmo.link.codigo, 'abc');
  const mudado = recebe(aprovado, doc({ desconto: 100 }));
  assert.equal(mudado.desconto, 100);
  assert.equal(mudado.situacao, 'orcamento');
  const pago = enviado({ pago: { em: 3, recibo: 'REC-4821-7306', forma: 'PIX', online: true } });
  assert.equal(recebe(pago, doc({ desconto: 100 })), null);
});

test('a ordem entre a cópia e a situação do link não muda o resultado', () => {
  const r = resumo({ aprovadoEm: 2, aprovadoPor: 'Maria' });
  const copiaAntes = aplica(recebe(undefined, doc()), r, conteudoDe(doc()));
  const linkAntes = recebe(aplica(undefined, r, conteudoDe(doc())), doc());
  for (const d of [copiaAntes, linkAntes]) {
    assert.equal(d.situacao, 'aprovado');
    assert.equal(d.clienteId, 'c1');
    assert.equal(d.link.codigo, 'abc');
  }
});

test('registro estragado não entra', () => {
  assert.equal(recebeDocumento(undefined, 'doc-1', { itens: 'x' }, 1, SITE), null);
  assert.equal(recebeCliente('c1', {}, 1), null);
  assert.equal(recebeCliente('c1', { nome: 'Ana', id: 'outro' }, 1).id, 'c1');
});
