// Único ponto do app que diz o que o plano libera. Quem decide é o servidor: aqui fica a última resposta dele, para
// valer também sem internet.

import { MARCA } from './cores.js';

export const MODELOS = [['classico', 'Clássico'], ['faixa', 'Faixa'], ['simples', 'Simples']];
export const RODAPE = 'feito em orcamento.rascunhos.app';

let conta = null;
let logo = null;

export function usaConta(novaConta, novaLogo) {
  conta = novaConta;
  logo = novaLogo;
}

export const pro = (agora = Date.now()) => !!conta?.proAte && conta.proAte > agora;

// Como os documentos gerados neste aparelho saem agora.
export function aparenciaAtual() {
  if (!pro()) return { pro: false, logo: '', cor: MARCA, modelo: 'classico' };
  return { pro: true, logo: logo?.url || '', cor: conta.aparencia?.cor || MARCA, modelo: conta.aparencia?.modelo || 'classico' };
}
