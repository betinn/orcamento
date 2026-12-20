// Contas com a cor da empresa.

export const MARCA = '#15305b';

const partes = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hexDe = (rgb) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

export const corValida = (c) => /^#[0-9a-f]{6}$/i.test(c || '');

function luz(hex) {
  const [r, g, b] = partes(hex).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contraste(a, b) {
  const [x, y] = [luz(a), luz(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

// Texto que se lê em cima da cor.
export const sobre = (cor) => (contraste(cor, '#ffffff') >= 4.5 ? '#ffffff' : '#000000');

// A mesma cor, escurecida só o bastante para servir de texto em fundo branco.
export function legivel(cor) {
  let rgb = partes(cor);
  for (let i = 0; i < 30 && contraste(hexDe(rgb), '#ffffff') < 4.5; i++) rgb = rgb.map((v) => v * 0.93);
  return hexDe(rgb);
}

// Cor que mais aparece na logo, sem contar o transparente, o branco, o preto e o cinza.
// `pixels` é o que getImageData devolve (r, g, b, a em sequência).
export function corDaImagem(pixels) {
  const grupos = new Map();
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [r, g, b, a] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
    const maior = Math.max(r, g, b);
    const menor = Math.min(r, g, b);
    if (a < 200 || maior - menor < 40 || maior < 50) continue;
    const chave = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const s = grupos.get(chave) || [0, 0, 0, 0];
    s[0] += r; s[1] += g; s[2] += b; s[3]++;
    grupos.set(chave, s);
  }
  let melhor = null;
  for (const s of grupos.values()) if (!melhor || s[3] > melhor[3]) melhor = s;
  return melhor ? hexDe(melhor.slice(0, 3).map((v) => v / melhor[3])) : '';
}
