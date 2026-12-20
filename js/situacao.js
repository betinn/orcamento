// O que o aparelho e o servidor sabem de um mesmo orçamento, e como juntar os dois. Só contas: sem tela, sem rede.

import { codigo } from './formato.js';

export const CAMPOS_DO_EMISSOR = ['nome', 'cpfCnpj', 'telefone', 'cidade', 'pixTipo', 'pixChave'];

export const emitidoEm = (doc) => doc.emitidoEm || doc.criadoEm;

// Recibo do aparelho: "REC-0005". Recibo de pagamento online, dado pelo servidor: "REC-4821-7306".
export const codigoDoRecibo = (doc) => doc.reciboCodigo || (doc.numeroRecibo ? codigo('REC', doc.numeroRecibo) : '');
export const temRecibo = (doc) => doc.situacao === 'pago' && !!codigoDoRecibo(doc);

const texto = (v) => String(v ?? '');

// O que vai para o servidor: a parte do documento que o cliente vê.
export function conteudoDe(doc, dados) {
  return {
    numero: doc.numero,
    emitidoEm: emitidoEm(doc),
    cliente: { nome: texto(doc.cliente.nome), telefone: texto(doc.cliente.telefone) },
    itens: doc.itens.map((i) => ({ descricao: texto(i.descricao), quantidade: i.quantidade, valor: i.valor })),
    desconto: doc.desconto || 0,
    validadeDias: doc.validadeDias || 0,
    prazo: texto(doc.prazo),
    formaPagamento: texto(doc.formaPagamento),
    observacao: texto(doc.observacao),
    empresa: Object.fromEntries(CAMPOS_DO_EMISSOR.map((c) => [c, texto(dados?.[c])])),
  };
}

// Duas impressões iguais = o cliente vê o mesmo orçamento. Os dados da empresa não entram: trocar o telefone dela
// não desfaz uma aprovação.
export function impressao(conteudo) {
  return JSON.stringify([
    conteudo.numero, conteudo.emitidoEm, conteudo.cliente.nome, conteudo.cliente.telefone,
    conteudo.itens.map((i) => [i.descricao, i.quantidade, i.valor]),
    conteudo.desconto, conteudo.validadeDias, conteudo.prazo, conteudo.formaPagamento, conteudo.observacao,
  ]);
}

export const alterado = (doc) => !!doc.link && doc.link.publicado !== impressao(conteudoDe(doc));

// O conteúdo do servidor só é buscado quando o aparelho não o tem.
export const precisaDoConteudo = (doc, r) =>
  !doc?.link || doc.link.codigo !== r.codigo || doc.link.versao !== r.versao || (!!r.pago && alterado(doc));

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

function comConteudo(doc, c) {
  return {
    ...doc, numero: c.numero, emitidoEm: c.emitidoEm, cliente: { ...c.cliente }, itens: c.itens.map((i) => ({ ...i })),
    desconto: c.desconto, validadeDias: c.validadeDias, prazo: c.prazo, formaPagamento: c.formaPagamento, observacao: c.observacao,
  };
}

// Aplica a situação que veio do servidor. `conteudo` vem junto quando precisaDoConteudo() pediu.
// Devolve o documento novo, ou null quando não dá para aplicar agora.
export function aplica(doc, r, conteudo = null) {
  if (doc?.pendencias?.length) return null; // o aparelho tem mudança que o servidor ainda não recebeu
  if (!conteudo && precisaDoConteudo(doc, r)) return null;

  let novo = doc || {
    id: r.docId, criadoEm: conteudo.emitidoEm, situacao: 'orcamento', numeroRecibo: null, aprovadoEm: null, pagoEm: null,
  };
  const mudouAqui = doc && (doc.link ? alterado(doc) : impressao(conteudoDe(doc)) !== impressao(conteudo));
  // Mudança feita aqui e ainda não enviada fica, a não ser que o cliente já tenha pagado.
  if (conteudo && (!mudouAqui || r.pago)) novo = comConteudo(novo, conteudo);
  const publicado = conteudo ? impressao(conteudo) : doc.link.publicado;
  novo = {
    ...novo,
    link: {
      codigo: r.codigo, url: r.url, versao: r.versao, ativo: r.ativo, total: r.total, abertoEm: iso(r.abertoEm),
      aprovadoPor: r.aprovadoPor || null, online: !!r.pago?.online, publicado,
    },
  };

  if (r.pago) {
    const antes = codigoDoRecibo(novo);
    const doAparelho = /^REC-(\d{4,7})$/.exec(r.pago.recibo);
    const jaPago = novo.situacao === 'pago';
    novo = {
      ...novo, situacao: 'pago', pagoEm: iso(r.pago.em), formaPaga: r.pago.forma || null,
      aprovadoEm: iso(r.aprovadoEm) || novo.aprovadoEm || iso(r.pago.em),
      situacaoAntesDoPago: jaPago ? novo.situacaoAntesDoPago : r.aprovadoEm ? 'aprovado' : 'orcamento',
      numeroRecibo: doAparelho ? Number(doAparelho[1]) : null,
      reciboCodigo: doAparelho ? null : r.pago.recibo,
    };
    // O pagamento online chegou antes da baixa feita aqui: o recibo daqui deixa de valer, e a pessoa precisa saber.
    if (jaPago && antes && antes !== r.pago.recibo) novo.reciboSemValor = antes;
  } else {
    if (novo.situacao === 'pago') novo = { ...novo, ...semPagamento(novo) };
    if (!alterado(novo)) {
      novo = { ...novo, situacao: r.aprovadoEm ? 'aprovado' : 'orcamento', aprovadoEm: iso(r.aprovadoEm) };
    }
  }
  return novo;
}

// Volta ao que era antes do pagamento. O número do recibo desfeito não volta.
export function semPagamento(doc) {
  const antes = doc.situacaoAntesDoPago === 'aprovado' ? 'aprovado' : 'orcamento';
  return {
    situacao: antes, situacaoAntesDoPago: null, pagoEm: null, formaPaga: null, numeroRecibo: null, reciboCodigo: null,
    reciboSemValor: null, aprovadoEm: antes === 'aprovado' ? doc.aprovadoEm : null,
  };
}

const SELOS = {
  orcamento: ['orcamento', 'Orçamento'], aberto: ['aberto', 'Cliente abriu'],
  aprovado: ['aprovado', 'Aprovado'], pago: ['pago', 'Pago'],
};

// [classe, texto] do selo.
export function selo(doc) {
  if (doc.soRecibo) return ['pago', 'Recibo'];
  if (doc.situacao === 'orcamento' && doc.link?.abertoEm && !alterado(doc)) return SELOS.aberto;
  return SELOS[doc.situacao] || SELOS.orcamento;
}

export const codigoDoDocumento = (doc) => (doc.soRecibo ? codigoDoRecibo(doc) : codigo('ORC', doc.numero));
