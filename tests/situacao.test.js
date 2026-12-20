import test from 'node:test';
import assert from 'node:assert/strict';
import { alterado, aplica, codigoDoRecibo, conteudoDe, impressao, precisaDoConteudo, selo, semPagamento, temRecibo } from '../js/situacao.js';

const doc = (mais = {}) => ({
  id: 'doc-1', numero: 7, criadoEm: '2027-01-10T12:00:00.000Z', situacao: 'orcamento', numeroRecibo: null, aprovadoEm: null, pagoEm: null,
  cliente: { nome: 'Maria', telefone: '' }, itens: [{ descricao: 'Pintura', quantidade: 2, valor: 5000 }],
  desconto: 0, validadeDias: 15, prazo: '', formaPagamento: '', observacao: '', ...mais,
});
const resumo = (mais = {}) => ({
  docId: 'doc-1', codigo: 'abc', url: 'https://x/o/abc', versao: 1, ativo: true, total: 10000, abertoEm: null, aprovadoEm: null, aprovadoPor: null, pago: null, ...mais,
});
const enviado = (d = doc(), r = resumo()) => aplica(d, r, conteudoDe(d));
const ONLINE = { em: Date.parse('2027-01-12T12:00:00Z'), recibo: 'REC-4821-7306', forma: 'PIX', online: true };

test('documento antigo, de antes do link, continua valendo', () => {
  const antigo = doc({ situacao: 'pago', numeroRecibo: 3, pagoEm: '2027-01-11T12:00:00.000Z' });
  assert.equal(codigoDoRecibo(antigo), 'REC-0003');
  assert.ok(temRecibo(antigo));
  assert.equal(alterado(antigo), false);
  assert.deepEqual(selo(antigo), ['pago', 'Pago']);
});

test('cliente abre, aprova e paga', () => {
  let d = enviado();
  assert.equal(selo(d)[1], 'Orçamento');
  d = aplica(d, resumo({ abertoEm: 1 }));
  assert.equal(selo(d)[1], 'Cliente abriu');
  d = aplica(d, resumo({ abertoEm: 1, aprovadoEm: 2, aprovadoPor: 'Maria' }));
  assert.equal(d.situacao, 'aprovado');
  d = aplica(d, resumo({ abertoEm: 1, aprovadoEm: 2, aprovadoPor: 'Maria', pago: ONLINE }));
  assert.equal(codigoDoRecibo(d), 'REC-4821-7306');
  assert.equal(d.formaPaga, 'PIX');
  assert.equal(d.reciboSemValor, undefined);
});

test('marcado como pago sem internet, e o pagamento online chegou antes: vale um recibo só', () => {
  const marcado = { ...enviado(), situacao: 'pago', situacaoAntesDoPago: 'aprovado', numeroRecibo: 6, pagoEm: '2027-01-12T13:00:00.000Z' };
  assert.equal(aplica({ ...marcado, pendencias: [{ op: 'pago' }] }, resumo({ pago: ONLINE })), null, 'com pendência, nada muda ainda');
  const d = aplica(marcado, resumo({ aprovadoEm: 2, pago: ONLINE }));
  assert.equal(codigoDoRecibo(d), 'REC-4821-7306');
  assert.equal(d.reciboSemValor, 'REC-0006');
  assert.equal(aplica(d, resumo({ aprovadoEm: 2, pago: ONLINE })).reciboSemValor, 'REC-0006');
});

test('mudança não enviada fica, menos quando o cliente já pagou', () => {
  const d = { ...enviado(), itens: [{ descricao: 'Pintura', quantidade: 3, valor: 5000 }] };
  assert.ok(alterado(d));
  const aprovou = aplica(d, resumo({ aprovadoEm: 2 }));
  assert.equal(aprovou.situacao, 'orcamento', 'a aprovação é da versão antiga');
  assert.equal(aprovou.itens[0].quantidade, 3);
  const pago = resumo({ aprovadoEm: 2, pago: ONLINE });
  assert.ok(precisaDoConteudo(d, pago));
  assert.equal(aplica(d, pago), null);
  const depois = aplica(d, pago, conteudoDe(doc()));
  assert.equal(depois.itens[0].quantidade, 2);
  assert.equal(depois.situacao, 'pago');
});

test('outro aparelho publicou uma versão nova', () => {
  const novo = conteudoDe(doc({ prazo: '5 dias' }));
  const r = resumo({ versao: 2 });
  assert.ok(precisaDoConteudo(enviado(), r));
  assert.equal(aplica(enviado(), r, novo).prazo, '5 dias');
  const mexido = { ...enviado(), prazo: '9 dias' };
  const junto = aplica(mexido, r, novo);
  assert.equal(junto.prazo, '9 dias');
  assert.ok(alterado(junto));
});

test('link refeito em outro aparelho, com o mesmo número de versão: busca o conteúdo', () => {
  const r = resumo({ codigo: 'outro', url: 'https://x/o/outro' });
  assert.ok(precisaDoConteudo(enviado(), r));
  assert.equal(aplica(enviado(), r), null, 'sem o conteúdo, o link novo não gruda no preço antigo');
});

test('documento que só existe no servidor aparece no aparelho novo', () => {
  const d = aplica(undefined, resumo({ aprovadoEm: 2, pago: { ...ONLINE, recibo: 'REC-0012', online: false } }), conteudoDe(doc()));
  assert.equal(d.id, 'doc-1');
  assert.equal(d.numeroRecibo, 12);
  assert.equal(alterado(d), false);
});

test('pagamento desfeito em outro aparelho', () => {
  const pago = aplica(enviado(), resumo({ aprovadoEm: 2, pago: ONLINE }));
  const d = aplica(pago, resumo({ aprovadoEm: 2 }));
  assert.equal(d.situacao, 'aprovado');
  assert.equal(codigoDoRecibo(d), '');
  assert.equal(semPagamento(doc({ situacaoAntesDoPago: 'orcamento', aprovadoEm: 'x' })).aprovadoEm, null);
});

test('trocar os dados da empresa não conta como mudança', () => {
  assert.equal(impressao(conteudoDe(doc(), { nome: 'A' })), impressao(conteudoDe(doc(), { nome: 'B' })));
});
