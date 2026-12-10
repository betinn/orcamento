// Formatação de valores, datas e documentos. Valores em dinheiro são sempre centavos inteiros.

export function numero(centavos) {
  const abs = Math.abs(Math.round(centavos || 0));
  const inteiro = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const resto = String(abs % 100).padStart(2, '0');
  return (centavos < 0 ? '-' : '') + inteiro + ',' + resto;
}

export const brl = (centavos) => 'R$ ' + numero(centavos);

export const soDigitos = (s) => String(s ?? '').replace(/\D/g, '');

// "1.234,56" ou "1234.56" ou "1234" -> centavos
export function centavosDe(texto) {
  let s = String(texto ?? '').trim().replace(/[^\d.,]/g, '');
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

// "1,5" -> 1.5
export function quantidadeDe(texto) {
  const n = Number(String(texto ?? '').trim().replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function quantidade(n) {
  return String(Math.round(n * 1000) / 1000).replace('.', ',');
}

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function dataBR(iso) {
  const d = new Date(iso);
  return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
}

export function dataLonga(iso) {
  const d = new Date(iso);
  return d.getDate() + ' de ' + MESES[d.getMonth()] + ' de ' + d.getFullYear();
}

export function maisDias(iso, dias) {
  const d = new Date(iso);
  d.setDate(d.getDate() + dias);
  return d.toISOString();
}

export const codigo = (tipo, n) => tipo + '-' + String(n).padStart(4, '0');

export function telefone(s) {
  const d = soDigitos(s);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return String(s ?? '').trim();
}

export function cpfCnpj(s) {
  const d = soDigitos(s);
  if (d.length === 11) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return String(s ?? '').trim();
}

export const rotuloCpfCnpj = (s) => (soDigitos(s).length === 14 ? 'CNPJ' : 'CPF');

// Contas do documento, num lugar só.
export function totais(doc) {
  const subtotal = (doc.itens || []).reduce((soma, i) => soma + Math.round((i.quantidade || 0) * (i.valor || 0)), 0);
  const desconto = Math.min(doc.desconto || 0, subtotal);
  return { subtotal, desconto, total: subtotal - desconto };
}
