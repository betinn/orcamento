// Sinal anônimo de uso: só o tipo, sem corpo e sem dado da pessoa.
// O servidor responde 204 e o log de acesso conta. Ver privacidade.html.

const TIPOS = ['gerou', 'enviou', 'pago', 'instalou'];

export function evento(tipo) {
  if (!TIPOS.includes(tipo)) return;
  try { navigator.sendBeacon('/evento?t=' + tipo); } catch { /* sem rede, sem contagem */ }
}
