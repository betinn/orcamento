// Valor em reais por extenso, a partir de centavos inteiros.

const UNIDADES = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze',
  'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const DEZENAS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const CENTENAS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
const GRUPOS = [['', ''], ['mil', 'mil'], ['milhão', 'milhões'], ['bilhão', 'bilhões']];

function ate999(n) {
  if (n === 100) return 'cem';
  const partes = [];
  if (n >= 100) partes.push(CENTENAS[Math.floor(n / 100)]);
  const resto = n % 100;
  if (resto >= 20) {
    partes.push(DEZENAS[Math.floor(resto / 10)]);
    if (resto % 10) partes.push(UNIDADES[resto % 10]);
  } else if (resto > 0) {
    partes.push(UNIDADES[resto]);
  }
  return partes.join(' e ');
}

export function inteiroPorExtenso(n) {
  if (n === 0) return 'zero';
  const grupos = [];
  for (let i = 0; n > 0; i++, n = Math.floor(n / 1000)) grupos.push(n % 1000);
  const partes = [];
  for (let i = grupos.length - 1; i >= 0; i--) {
    const g = grupos[i];
    if (!g) continue;
    let texto;
    if (i === 1 && g === 1) texto = 'mil';
    else texto = ate999(g) + (i ? ' ' + GRUPOS[i][g === 1 ? 0 : 1] : '');
    partes.push({ texto, valor: g, ordem: i });
  }
  let saida = '';
  partes.forEach((p, idx) => {
    if (idx === 0) { saida = p.texto; return; }
    // "e" antes do último grupo quando ele é menor que 100 ou centena redonda
    const ultimo = idx === partes.length - 1;
    const liga = ultimo && (p.valor < 100 || p.valor % 100 === 0) ? ' e ' : ' ';
    saida += liga + p.texto;
  });
  return saida;
}

export function valorPorExtenso(centavos) {
  const total = Math.abs(Math.round(centavos || 0));
  const reais = Math.floor(total / 100);
  const cents = total % 100;
  const partes = [];
  if (reais > 0) {
    const redondo = reais >= 1000000 && reais % 1000000 === 0;
    partes.push(inteiroPorExtenso(reais) + (redondo ? ' de' : '') + (reais === 1 ? ' real' : ' reais'));
  }
  if (cents > 0) partes.push(inteiroPorExtenso(cents) + (cents === 1 ? ' centavo' : ' centavos'));
  if (!partes.length) return 'zero real';
  return partes.join(' e ');
}
