// BR Code estático do PIX ("copia e cola"), montado no aparelho.
// Formato EMV: cada campo é id (2) + tamanho (2) + valor. Termina com CRC16-CCITT.

import { soDigitos } from './formato.js';

export const TIPOS_DE_CHAVE = [
  ['cpfcnpj', 'CPF ou CNPJ'],
  ['celular', 'Celular'],
  ['email', 'E-mail'],
  ['aleatoria', 'Chave aleatória'],
];

const campo = (id, valor) => id + String(valor.length).padStart(2, '0') + valor;

export function crc16(texto) {
  let crc = 0xffff;
  for (let i = 0; i < texto.length; i++) {
    crc ^= texto.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// Só letras sem acento, números e espaço, como os bancos esperam.
function limpo(texto, max) {
  return String(texto ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()
    .toUpperCase().slice(0, max).trim();
}

export function chaveNormalizada(tipo, chave) {
  const bruta = String(chave ?? '').trim();
  if (!bruta) return '';
  if (tipo === 'cpfcnpj') {
    const d = soDigitos(bruta);
    return d.length === 11 || d.length === 14 ? d : '';
  }
  if (tipo === 'celular') {
    let d = soDigitos(bruta);
    if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
    return d.length === 10 || d.length === 11 ? '+55' + d : '';
  }
  if (tipo === 'email') {
    const e = bruta.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 77 ? e : '';
  }
  const a = bruta.toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(a) ? a : '';
}

// Devolve '' quando não há chave válida: o documento sai sem o bloco do PIX.
export function brCode({ tipo, chave, nome, cidade, centavos, identificador }) {
  const chaveOk = chaveNormalizada(tipo, chave);
  if (!chaveOk || !(centavos > 0)) return '';
  const valor = (centavos / 100).toFixed(2);
  const txid = String(identificador ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***';
  const corpo =
    campo('00', '01') +
    campo('26', campo('00', 'br.gov.bcb.pix') + campo('01', chaveOk)) +
    campo('52', '0000') +
    campo('53', '986') +
    campo('54', valor) +
    campo('58', 'BR') +
    campo('59', limpo(nome, 25) || 'RECEBEDOR') +
    campo('60', limpo(cidade, 15) || 'BRASIL') +
    campo('62', campo('05', txid)) +
    '6304';
  return corpo + crc16(corpo);
}
