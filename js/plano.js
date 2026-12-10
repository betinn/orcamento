// O que é grátis e o que seria pago. Hoje tudo está liberado e não existe cobrança.
// Quando a cobrança for ligada, a mudança começa aqui: troque `cobrancaLigada`
// e faça `assinante` vir de onde a assinatura for guardada.

const cobrancaLigada = false;
const assinante = false;

// pago: true = entraria no plano pago quando a cobrança for ligada.
const RECURSOS = {
  logo: { pago: true },         // logo no cabeçalho do documento
  modelos: { pago: true },      // outros modelos de documento
  semRodape: { pago: true },    // tirar a linha "feito em orcamento.rascunhos.app"
};

export function liberado(recurso) {
  const r = RECURSOS[recurso];
  if (!r) return false;
  if (!cobrancaLigada) return recurso !== 'semRodape';
  return !r.pago || assinante;
}

// Único ponto que decide se o documento leva a linha de divulgação.
export const rodapeDoDocumento = () => (liberado('semRodape') ? '' : 'feito em orcamento.rascunhos.app');
