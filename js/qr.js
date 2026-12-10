// Gerador de QR Code próprio: modo byte, correção de erro M, versões 1 a 20.
// Escrito a partir da norma ISO/IEC 18004. Sem dependências.

// Por versão: [codewords de correção por bloco, blocos do grupo 1, dados por bloco, blocos do grupo 2, dados por bloco]
const BLOCOS_M = [null,
  [10, 1, 16], [16, 1, 28], [26, 1, 44], [18, 2, 32], [24, 2, 43], [16, 4, 27], [18, 4, 31],
  [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44], [30, 1, 50, 4, 51], [22, 6, 36, 2, 37],
  [22, 8, 37, 1, 38], [24, 4, 40, 5, 41], [24, 5, 41, 5, 42], [28, 7, 45, 3, 46], [28, 10, 46, 1, 47],
  [26, 9, 43, 4, 44], [26, 3, 44, 11, 45], [26, 3, 41, 13, 42]];

const ALINHAMENTO = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46],
  [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74],
  [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90]];

// Aritmética no corpo GF(256), polinômio 0x11D.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x; LOG[x] = i;
  x <<= 1; if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const vezes = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function gerador(grau) {
  let g = [1];
  for (let i = 0; i < grau; i++) {
    const novo = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      novo[j] ^= g[j];
      novo[j + 1] ^= vezes(g[j], EXP[i]);
    }
    g = novo;
  }
  return g; // coeficientes do maior grau para o menor, g[0] = 1
}

function correcao(dados, grau) {
  const g = gerador(grau);
  const resto = new Array(grau).fill(0);
  for (const b of dados) {
    const fator = b ^ resto.shift();
    resto.push(0);
    for (let i = 0; i < grau; i++) resto[i] ^= vezes(g[i + 1], fator);
  }
  return resto;
}

function dadosDaVersao(v) {
  const [, b1, d1, b2 = 0, d2 = 0] = BLOCOS_M[v];
  return b1 * d1 + b2 * d2;
}

function codewords(bytes, v) {
  const capacidade = dadosDaVersao(v);
  const bits = [];
  const poe = (valor, n) => { for (let i = n - 1; i >= 0; i--) bits.push((valor >>> i) & 1); };
  poe(0b0100, 4);
  poe(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) poe(b, 8);
  poe(0, Math.min(4, capacidade * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const dados = [];
  for (let i = 0; i < bits.length; i += 8) dados.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let i = 0; dados.length < capacidade; i++) dados.push(i % 2 ? 0x11 : 0xec);

  const [grau, b1, d1, b2 = 0, d2 = 0] = BLOCOS_M[v];
  const blocos = [];
  let pos = 0;
  for (let i = 0; i < b1 + b2; i++) {
    const tam = i < b1 ? d1 : d2;
    const d = dados.slice(pos, pos + tam);
    pos += tam;
    blocos.push({ d, e: correcao(d, grau) });
  }
  const saida = [];
  const maior = Math.max(d1, d2);
  for (let i = 0; i < maior; i++) for (const b of blocos) if (i < b.d.length) saida.push(b.d[i]);
  for (let i = 0; i < grau; i++) for (const b of blocos) saida.push(b.e[i]);
  return saida;
}

const MASCARAS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function penalidade(m, n) {
  let p = 0;
  const em = (x, y) => m[y * n + x];
  // 1: sequências de 5 ou mais da mesma cor
  for (let dir = 0; dir < 2; dir++) {
    for (let a = 0; a < n; a++) {
      let cor = -1, seguidos = 0;
      for (let b = 0; b < n; b++) {
        const c = dir ? em(a, b) : em(b, a);
        if (c === cor) { seguidos++; if (seguidos === 5) p += 3; else if (seguidos > 5) p++; }
        else { cor = c; seguidos = 1; }
      }
    }
  }
  // 2: blocos 2x2
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) {
    const c = em(x, y);
    if (c === em(x + 1, y) && c === em(x, y + 1) && c === em(x + 1, y + 1)) p += 3;
  }
  // 3: padrão parecido com o localizador
  const padroes = ['10111010000', '00001011101'];
  for (let dir = 0; dir < 2; dir++) {
    for (let a = 0; a < n; a++) {
      let linha = '';
      for (let b = 0; b < n; b++) linha += dir ? em(a, b) : em(b, a);
      for (const pad of padroes) for (let i = linha.indexOf(pad); i !== -1; i = linha.indexOf(pad, i + 1)) p += 40;
    }
  }
  // 4: proporção de escuros
  let escuros = 0;
  for (let i = 0; i < m.length; i++) escuros += m[i];
  p += Math.floor(Math.abs((escuros * 100) / m.length - 50) / 5) * 10;
  return p;
}

// Devolve { tamanho, modulos } com modulos[y * tamanho + x] = 1 para escuro.
export function qrcode(texto) {
  const bytes = new TextEncoder().encode(texto);
  let v = 1;
  while (v <= 20 && 4 + (v < 10 ? 8 : 16) + bytes.length * 8 > dadosDaVersao(v) * 8) v++;
  if (v > 20) throw new Error('Texto grande demais para o QR Code');

  const n = v * 4 + 17;
  const m = new Uint8Array(n * n);
  const fixo = new Uint8Array(n * n);
  const fixa = (x, y, escuro) => { m[y * n + x] = escuro ? 1 : 0; fixo[y * n + x] = 1; };

  for (let i = 0; i < n; i++) { fixa(6, i, i % 2 === 0); fixa(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= n || y >= n) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      fixa(x, y, d !== 2 && d !== 4);
    }
  }
  const pos = ALINHAMENTO[v];
  for (let i = 0; i < pos.length; i++) for (let j = 0; j < pos.length; j++) {
    const ultimo = pos.length - 1;
    if ((i === 0 && j === 0) || (i === 0 && j === ultimo) || (i === ultimo && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      fixa(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }

  const formato = (mascara) => {
    const dado = mascara; // nível M = 00
    let resto = dado;
    for (let i = 0; i < 10; i++) resto = (resto << 1) ^ ((resto >>> 9) * 0x537);
    const bits = ((dado << 10) | resto) ^ 0x5412;
    const bit = (i) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) fixa(8, i, bit(i));
    fixa(8, 7, bit(6)); fixa(8, 8, bit(7)); fixa(7, 8, bit(8));
    for (let i = 9; i < 15; i++) fixa(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) fixa(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) fixa(8, n - 15 + i, bit(i));
    fixa(8, n - 8, true);
  };
  formato(0);

  if (v >= 7) {
    let resto = v;
    for (let i = 0; i < 12; i++) resto = (resto << 1) ^ ((resto >>> 11) * 0x1f25);
    const bits = (v << 12) | resto;
    for (let i = 0; i < 18; i++) {
      const escuro = ((bits >>> i) & 1) === 1;
      const a = n - 11 + (i % 3), b = Math.floor(i / 3);
      fixa(a, b, escuro); fixa(b, a, escuro);
    }
  }

  const dados = codewords(bytes, v);
  let k = 0;
  for (let direita = n - 1; direita >= 1; direita -= 2) {
    if (direita === 6) direita = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = direita - j;
        const sobe = ((direita + 1) & 2) === 0;
        const y = sobe ? n - 1 - vert : vert;
        if (fixo[y * n + x] || k >= dados.length * 8) continue;
        m[y * n + x] = (dados[k >>> 3] >>> (7 - (k & 7))) & 1;
        k++;
      }
    }
  }

  const aplica = (mascara) => {
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (!fixo[y * n + x] && MASCARAS[mascara](x, y)) m[y * n + x] ^= 1;
    }
  };
  let melhor = 0, menor = Infinity;
  for (let mascara = 0; mascara < 8; mascara++) {
    aplica(mascara); formato(mascara);
    const p = penalidade(m, n);
    if (p < menor) { menor = p; melhor = mascara; }
    aplica(mascara);
  }
  aplica(melhor); formato(melhor);
  return { tamanho: n, modulos: m, versao: v };
}
