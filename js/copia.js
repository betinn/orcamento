// O que vai para a conta de quem entrou com e-mail, e como juntar o que chega com o que está aqui. Só contas: sem tela,
// sem rede.

import { documentoValido } from './db.js';
import { CAMPOS_DO_EMISSOR, alterado } from './situacao.js';

export const chaveDe = (tipo, id) => tipo + ':' + id;

// Só deste aparelho (aviso do recibo trocado), ou com dono próprio: o link e a situação dele vêm da sincronização.
const FORA = new Set(['id', 'atualizadoEm', 'link', 'pendencias', 'reciboSemValor']);
const DA_SITUACAO = ['situacao', 'situacaoAntesDoPago', 'aprovadoEm', 'pagoEm', 'formaPaga', 'numeroRecibo', 'reciboCodigo'];

const sem = (registro, fora) => Object.fromEntries(Object.entries(registro).filter(([c]) => !fora.has(c)));

export function corpoDe(tipo, registro) {
  if (tipo === 'dados') return Object.fromEntries(CAMPOS_DO_EMISSOR.map((c) => [c, String(registro[c] ?? '')]));
  return sem(registro, FORA);
}

// A ordem dos campos muda de um aparelho para o outro e não conta.
const emOrdem = (v) => {
  if (Array.isArray(v)) return v.map(emOrdem);
  if (v && typeof v === 'object') return Object.keys(v).sort((a, b) => (a < b ? -1 : 1)).filter((c) => v[c] != null).map((c) => [c, emOrdem(v[c])]);
  return v;
};

// Resumo curto do conteúdo (cyrb53), para saber o que mudou desde o último envio.
export function resumoDe(corpo) {
  const texto = JSON.stringify(emOrdem(corpo));
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// Junta o documento que chegou da conta com o daqui. Devolve o novo, ou null quando nada muda.
export function recebeDocumento(local, id, corpo, em, site) {
  const lido = documentoValido({ ...sem(corpo, FORA), id }, site);
  if (!lido) return null;
  const novo = { ...lido, atualizadoEm: new Date(em).toISOString(), link: local?.link || null, pendencias: local?.link ? local.pendencias || null : null };
  if (!local?.link) return novo;
  if (local.situacao === 'pago') return null; // orçamento pago pelo link não muda mais
  if (local.reciboSemValor) novo.reciboSemValor = local.reciboSemValor;
  // Enquanto o conteúdo é o que o cliente vê, quem diz a situação é o link.
  return alterado(novo) ? novo : { ...novo, ...Object.fromEntries(DA_SITUACAO.map((c) => [c, local[c] ?? null])) };
}

export function recebeCliente(id, corpo, em) {
  if (typeof corpo?.nome !== 'string') return null;
  return { ...sem(corpo, FORA), id, atualizadoEm: new Date(em).toISOString() };
}
