// Desenha o orçamento ou o recibo num canvas. A mesma imagem serve para a prévia, o PNG e o PDF.

import { brl, numero, totais, codigo, dataBR, dataLonga, maisDias, telefone, cpfCnpj, rotuloCpfCnpj, quantidade } from './formato.js';
import { valorPorExtenso } from './extenso.js';
import { brCode } from './pix.js';
import { qrcode } from './qr.js';
import { RODAPE } from './plano.js';
import { MARCA, legivel, sobre } from './cores.js';
import { codigoDoRecibo, emitidoEm, temRecibo } from './situacao.js';

export { temRecibo };

const L = 1240;          // largura em pixels (A4 a 150 dpi)
const M = 88;            // margem
const FOLHA = Math.round(L * 1.4142);
const TINTA = '#111827';
const SUAVE = '#5b6472';
const CLARO = '#8a93a0';
const LINHA = '#dfe3e8';
const FUNDO = '#f3f5f8';
const FAMILIA = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, "Roboto Mono", monospace';

const fonte = (peso, tamanho, familia = FAMILIA) => `${peso} ${tamanho}px ${familia}`;

function quebra(ctx, texto, largura) {
  const linhas = [];
  for (const paragrafo of String(texto).split('\n')) {
    let linha = '';
    for (let palavra of paragrafo.split(/\s+/).filter(Boolean)) {
      while (ctx.measureText(palavra).width > largura) {
        let corte = palavra.length - 1;
        while (corte > 1 && ctx.measureText(palavra.slice(0, corte)).width > largura - ctx.measureText(linha ? linha + ' ' : '').width) corte--;
        linhas.push((linha ? linha + ' ' : '') + palavra.slice(0, corte));
        linha = '';
        palavra = palavra.slice(corte);
      }
      const tentativa = linha ? linha + ' ' + palavra : palavra;
      if (ctx.measureText(tentativa).width > largura && linha) { linhas.push(linha); linha = palavra; }
      else linha = tentativa;
    }
    linhas.push(linha);
  }
  return linhas;
}

function quebraCorrida(ctx, texto, largura) {
  const linhas = [];
  let linha = '';
  for (const c of texto) {
    if (ctx.measureText(linha + c).width > largura) { linhas.push(linha); linha = c; } else linha += c;
  }
  if (linha) linhas.push(linha);
  return linhas;
}

function retangulo(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function rotulo(ctx, texto, x, y, cor = SUAVE, alinhamento = 'left') {
  ctx.font = fonte(700, 19);
  ctx.fillStyle = cor;
  ctx.textAlign = alinhamento;
  ctx.letterSpacing = '2px';
  ctx.fillText(texto.toUpperCase(), x, y);
  ctx.letterSpacing = '0px';
}

// Parágrafo com trechos em negrito. trechos: [{ t, b }]
function paragrafo(ctx, trechos, x, y, largura, tamanho, entrelinha) {
  const palavras = [];
  let espaco = false;
  for (const trecho of trechos) {
    String(trecho.t).split(' ').forEach((parte, i) => {
      if (i > 0) espaco = true;
      if (!parte) return;
      palavras.push({ t: parte, b: !!trecho.b, espaco });
      espaco = false;
    });
  }
  const mede = (p) => { ctx.font = fonte(p.b ? 700 : 400, tamanho); return ctx.measureText(p.t).width; };
  ctx.font = fonte(400, tamanho);
  const larguraDoEspaco = ctx.measureText(' ').width;
  ctx.textAlign = 'left';
  ctx.fillStyle = TINTA;
  let cx = x;
  for (const p of palavras) {
    const w = mede(p);
    if (p.espaco && cx > x) {
      if (cx + larguraDoEspaco + w > x + largura) { cx = x; y += entrelinha; } else cx += larguraDoEspaco;
    }
    ctx.font = fonte(p.b ? 700 : 400, tamanho);
    ctx.fillText(p.t, cx, y);
    cx += w;
  }
  return y;
}

function pinta(ctx, d, alturaMinima) {
  const { doc, dados, recibo, modelo, cor } = d;
  const corDoTexto = legivel(cor);
  const simples = modelo === 'simples';
  const faixa = modelo === 'faixa';
  const { subtotal, desconto, total } = totais(doc);
  const direita = L - M;
  ctx.textBaseline = 'alphabetic';
  const fundo = () => { ctx.fillStyle = FUNDO; if (!simples) ctx.fill(); };

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, L, ctx.canvas.height);
  if (modelo === 'classico') { ctx.fillStyle = cor; ctx.fillRect(0, 0, L, 14); }
  if (faixa) { ctx.fillStyle = cor; ctx.fillRect(0, 0, L, d.alturaDaFaixa || 0); }

  // Cabeçalho: quem emite à esquerda, tipo e número à direita
  const topo = faixa ? 64 : 92;
  const tintaDoTopo = faixa ? sobre(cor) : TINTA;
  const suaveDoTopo = faixa ? sobre(cor) : SUAVE;
  let x = M;
  let baseEsquerda = topo;
  if (d.logo) {
    const escala = Math.min(128 / d.logo.width, 128 / d.logo.height, 1);
    const w = d.logo.width * escala, h = d.logo.height * escala;
    if (faixa) { retangulo(ctx, x - 12, topo - 12, w + 24, h + 24, 12); ctx.fillStyle = '#ffffff'; ctx.fill(); }
    ctx.drawImage(d.logo, x, topo, w, h);
    x += w + 28;
    baseEsquerda = topo + h;
  }
  let ty = topo;
  const larguraDoNome = direita - x - 340;
  if (dados.nome) {
    ctx.font = fonte(700, 36); ctx.fillStyle = tintaDoTopo; ctx.textAlign = 'left';
    for (const linha of quebra(ctx, dados.nome, larguraDoNome).slice(0, 2)) { ty += 38; ctx.fillText(linha, x, ty); ty += 6; }
    ty += 6;
  }
  const contato = [
    dados.cpfCnpj ? rotuloCpfCnpj(dados.cpfCnpj) + ' ' + cpfCnpj(dados.cpfCnpj) : '',
    [telefone(dados.telefone), dados.cidade].filter(Boolean).join('  ·  '),
  ].filter(Boolean);
  ctx.font = fonte(400, 23); ctx.fillStyle = suaveDoTopo; ctx.textAlign = 'left';
  for (const linha of contato) { ty += 30; ctx.fillText(linha, x, ty); }

  rotulo(ctx, recibo ? 'Recibo' : 'Orçamento', direita, topo + 20, faixa ? sobre(cor) : corDoTexto, 'right');
  ctx.font = fonte(700, 40); ctx.fillStyle = tintaDoTopo; ctx.textAlign = 'right';
  ctx.fillText(recibo ? codigoDoRecibo(doc) : codigo('ORC', doc.numero), direita, topo + 72);
  ctx.font = fonte(400, 23); ctx.fillStyle = suaveDoTopo;
  ctx.fillText(dataLonga(recibo ? doc.pagoEm : emitidoEm(doc)), direita, topo + 108);

  let y = Math.max(ty, baseEsquerda, topo + 108) + 44;
  if (faixa) d.alturaDaFaixa = y; // a altura só se sabe na primeira passada, a de medir
  else { ctx.fillStyle = simples ? cor : LINHA; ctx.fillRect(M, y, direita - M, simples ? 3 : 2); }
  y += 56;

  const forma = doc.formaPaga || doc.formaPagamento;
  if (recibo) {
    retangulo(ctx, M, y - 8, direita - M, 124, 14); fundo();
    rotulo(ctx, 'Valor recebido', M + 36, y + 62);
    ctx.font = fonte(700, 50); ctx.fillStyle = TINTA; ctx.textAlign = 'right';
    ctx.fillText(brl(total), direita - 36, y + 72);
    y += 124 + 64;

    const itens = doc.itens.map((i) => i.descricao).filter(Boolean);
    const referente = itens.length > 1 ? itens.slice(0, -1).join(', ') + ' e ' + itens[itens.length - 1] : itens[0] || 'serviços prestados';
    const trechos = [
      { t: 'Recebi de ' }, { t: doc.cliente.nome, b: true }, { t: ' a quantia de ' }, { t: brl(total), b: true },
      { t: ` (${valorPorExtenso(total)}) referente a ${referente}, em ${dataLonga(doc.pagoEm)}` },
      { t: forma ? `, via ${forma}.` : '.' },
    ];
    y = paragrafo(ctx, trechos, M, y, direita - M, 29, 46) + 70;
  } else {
    rotulo(ctx, 'Cliente', M, y);
    let cy = y + 42;
    ctx.font = fonte(600, 30); ctx.fillStyle = TINTA; ctx.textAlign = 'left';
    for (const linha of quebra(ctx, doc.cliente.nome, 700).slice(0, 2)) { ctx.fillText(linha, M, cy); cy += 38; }
    if (doc.cliente.telefone) { ctx.font = fonte(400, 23); ctx.fillStyle = SUAVE; ctx.fillText(telefone(doc.cliente.telefone), M, cy - 4); cy += 30; }
    if (doc.validadeDias > 0) {
      rotulo(ctx, 'Válido até', direita, y, SUAVE, 'right');
      ctx.font = fonte(600, 30); ctx.fillStyle = TINTA; ctx.textAlign = 'right';
      ctx.fillText(dataBR(maisDias(emitidoEm(doc), doc.validadeDias)), direita, y + 42);
    }
    y = cy + 30;
  }

  // Itens
  const colTotal = direita - 20, colUnitario = direita - 220, colQtd = direita - 420;
  const larguraDaDescricao = colQtd - 110 - (M + 20);
  retangulo(ctx, M, y, direita - M, 52, 8); fundo();
  rotulo(ctx, recibo ? 'Referente a' : 'Descrição', M + 20, y + 33);
  rotulo(ctx, 'Qtd', colQtd, y + 33, SUAVE, 'right');
  rotulo(ctx, 'Unitário', colUnitario, y + 33, SUAVE, 'right');
  rotulo(ctx, 'Total', colTotal, y + 33, SUAVE, 'right');
  y += 52;
  for (const item of doc.itens) {
    ctx.font = fonte(400, 26);
    const linhas = quebra(ctx, item.descricao || '—', larguraDaDescricao);
    const base = y + 44;
    ctx.fillStyle = TINTA; ctx.textAlign = 'left';
    linhas.forEach((linha, i) => ctx.fillText(linha, M + 20, base + i * 36));
    ctx.textAlign = 'right';
    ctx.fillStyle = SUAVE;
    ctx.fillText(quantidade(item.quantidade), colQtd, base);
    ctx.fillText(numero(item.valor), colUnitario, base);
    ctx.fillStyle = TINTA;
    ctx.fillText(numero(Math.round(item.quantidade * item.valor)), colTotal, base);
    y += 44 + (linhas.length - 1) * 36 + 26;
    ctx.fillStyle = LINHA; ctx.fillRect(M, y, direita - M, 1.5);
  }
  y += 36;

  // Totais
  if (desconto > 0) {
    ctx.font = fonte(400, 25);
    for (const [nome, valor] of [['Subtotal', brl(subtotal)], ['Desconto', '− ' + brl(desconto)]]) {
      ctx.fillStyle = SUAVE; ctx.textAlign = 'left'; ctx.fillText(nome, direita - 460 + 28, y + 8);
      ctx.fillStyle = TINTA; ctx.textAlign = 'right'; ctx.fillText(valor, colTotal - 8, y + 8);
      y += 42;
    }
    y += 8;
  }
  retangulo(ctx, direita - 460, y, 460, 80, 12);
  if (simples) { ctx.strokeStyle = cor; ctx.lineWidth = 3; ctx.stroke(); } else { ctx.fillStyle = cor; ctx.fill(); }
  const tintaDoTotal = simples ? TINTA : sobre(cor);
  rotulo(ctx, recibo ? 'Total pago' : 'Total', direita - 460 + 28, y + 48, tintaDoTotal);
  ctx.font = fonte(700, 36); ctx.fillStyle = tintaDoTotal; ctx.textAlign = 'right';
  ctx.fillText(brl(total), colTotal - 8, y + 53);
  y += 80;

  if (recibo) {
    y += 96;
    ctx.font = fonte(400, 25); ctx.fillStyle = TINTA; ctx.textAlign = 'left';
    ctx.fillText([dados.cidade, dataLonga(doc.pagoEm)].filter(Boolean).join(', '), M, y);
    y += 150;
    const meio = L / 2;
    ctx.fillStyle = TINTA; ctx.fillRect(meio - 280, y, 560, 2);
    ctx.textAlign = 'center';
    if (dados.nome) { ctx.font = fonte(600, 25); ctx.fillText(dados.nome, meio, y + 40); }
    if (dados.cpfCnpj) { ctx.font = fonte(400, 21); ctx.fillStyle = SUAVE; ctx.fillText(rotuloCpfCnpj(dados.cpfCnpj) + ' ' + cpfCnpj(dados.cpfCnpj), meio, y + (dados.nome ? 72 : 36)); }
    y += 90;
    ctx.font = fonte(400, 21); ctx.fillStyle = CLARO; ctx.textAlign = 'left';
    if (!doc.soRecibo) ctx.fillText('Referente ao orçamento ' + codigo('ORC', doc.numero), M, y + 30);
    y += 30;
  } else {
    // Condições
    const condicoes = [['Pagamento', doc.formaPagamento], ['Prazo', doc.prazo], ['Observações', doc.observacao]].filter(([, v]) => v && String(v).trim());
    if (condicoes.length) {
      y += 64;
      for (const [nome, valor] of condicoes) {
        rotulo(ctx, nome, M, y);
        ctx.font = fonte(400, 25); ctx.fillStyle = TINTA; ctx.textAlign = 'left';
        const linhas = quebra(ctx, String(valor).trim(), direita - M - 240);
        linhas.forEach((linha, i) => ctx.fillText(linha, M + 240, y + 1 + i * 36));
        y += linhas.length * 36 + 14;
      }
      y -= 36;
    }

    // PIX
    if (d.pix) {
      y += 72;
      const lado = 300, dentro = 32;
      const tx = M + dentro + lado + 40;
      ctx.font = fonte(400, 19, MONO);
      const linhasDoCodigo = quebraCorrida(ctx, d.pix, direita - dentro - tx);
      const alturaDoTexto = 34 + 52 + 50 + linhasDoCodigo.length * 27;
      const altura = Math.max(lado, alturaDoTexto) + dentro * 2;
      retangulo(ctx, M, y, direita - M, altura, 16);
      ctx.strokeStyle = LINHA; ctx.lineWidth = 2; ctx.stroke();
      const n = d.qr.tamanho;
      const celula = Math.floor(lado / n);
      const sobra = (lado - celula * n) / 2;
      ctx.fillStyle = '#000000';
      for (let qy = 0; qy < n; qy++) for (let qx = 0; qx < n; qx++) {
        if (d.qr.modulos[qy * n + qx]) ctx.fillRect(M + dentro + sobra + qx * celula, y + dentro + sobra + qy * celula, celula, celula);
      }
      let py = y + dentro + 22;
      rotulo(ctx, 'Pague com PIX', tx, py, corDoTexto);
      py += 52;
      ctx.font = fonte(700, 36); ctx.fillStyle = TINTA; ctx.textAlign = 'left';
      ctx.fillText(brl(total), tx, py);
      py += 50;
      rotulo(ctx, 'PIX copia e cola', tx, py);
      ctx.font = fonte(400, 19, MONO); ctx.fillStyle = SUAVE;
      for (const linha of linhasDoCodigo) { py += 27; ctx.fillText(linha, tx, py); }
      y += altura;
    }
  }

  if (!d.rodape) return Math.max(y + 80, alturaMinima);
  y = Math.max(y + 96, alturaMinima - 56);
  ctx.font = fonte(400, 19); ctx.fillStyle = CLARO; ctx.textAlign = 'center';
  ctx.fillText(RODAPE, L / 2, y);
  d.linkDoRodape = [L / 2 - 210, y - 24, 420, 36];
  return y + 56;
}

function carregaImagem(src) {
  return new Promise((ok) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => ok(null);
    img.src = src;
  });
}

export function codigoPix(doc, dados) {
  return brCode({
    tipo: dados.pixTipo, chave: dados.pixChave, nome: dados.nome, cidade: dados.cidade,
    centavos: totais(doc).total, identificador: codigo('ORC', doc.numero),
  });
}

// tipo: 'orcamento' ou 'recibo'. folha: true deixa a altura de uma folha A4 (para o PDF).
// aparencia: { pro, logo, cor, modelo }, do plano da empresa ou, na página do cliente, do link enviado.
export async function desenha(doc, dadosDaPessoa, { tipo = 'orcamento', folha = false, aparencia = {} } = {}) {
  const dados = dadosDaPessoa || {};
  const recibo = tipo === 'recibo' && temRecibo(doc);
  const pix = recibo ? '' : codigoPix(doc, dados);
  const d = {
    doc, dados, recibo, pix,
    qr: pix ? qrcode(pix) : null,
    logo: aparencia.logo ? await carregaImagem(aparencia.logo) : null,
    cor: aparencia.cor || MARCA, modelo: aparencia.modelo || 'classico', rodape: !aparencia.pro,
  };
  const alturaMinima = folha ? FOLHA : 0;
  const rascunho = document.createElement('canvas');
  rascunho.width = L; rascunho.height = 8;
  const altura = Math.ceil(pinta(rascunho.getContext('2d'), d, alturaMinima));
  const canvas = document.createElement('canvas');
  canvas.width = L; canvas.height = altura;
  pinta(canvas.getContext('2d'), d, alturaMinima);
  canvas.linkDoRodape = d.linkDoRodape; // o PDF faz dele um link de verdade
  return canvas;
}

export function nomeDoArquivo(doc, tipo) {
  const recibo = tipo === 'recibo' && temRecibo(doc);
  const cliente = String(doc.cliente?.nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 30);
  return (recibo ? 'recibo-' + codigoDoRecibo(doc) : 'orcamento-' + codigo('ORC', doc.numero)) + (cliente ? '-' + cliente : '');
}
