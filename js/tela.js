// O que as telas dividem.

export const app = document.getElementById('app');
const recadoEl = document.getElementById('recado');

export const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function recado(texto) {
  recadoEl.textContent = texto;
  recadoEl.hidden = false;
  clearTimeout(recado.t);
  recado.t = setTimeout(() => { recadoEl.hidden = true; }, Math.max(3500, texto.length * 70));
}

export const ir = (rota, troca = false) => {
  if (troca) location.replace('#' + rota); else location.hash = rota;
};

export function baixa(arquivo) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(arquivo);
  a.download = arquivo.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export async function copia(texto) {
  try { await navigator.clipboard.writeText(texto); return true; } catch { return false; }
}
