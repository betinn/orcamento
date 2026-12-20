// A página que o cliente abre pelo link: ver, aprovar, pagar e baixar o recibo.

import { brl, codigo, cpfCnpj, dataBR, dataLonga, numero, quantidade, rotuloCpfCnpj, telefone, totais } from './formato.js';
import { codigoPix, desenha, nomeDoArquivo } from './documento.js';
import { chama } from './nuvem.js';
import { MARCA, corValida, legivel, sobre } from './cores.js';
import { RODAPE } from './plano.js';
import { pdfDoCanvas } from './pdf.js';
import { qrcode } from './qr.js';
import { baixa, copia, recado } from './tela.js';

const tela = document.getElementById('cliente');
const acesso = 'Link ' + (location.pathname.split('/')[2] || '');
const api = (metodo, caminho, corpo) => chama(metodo, 'publico' + caminho, corpo, acesso);

let v = null; // o que o servidor respondeu por último

// Tudo entra como texto, nunca como HTML: o que está aqui foi escrito por outra pessoa.
function cria(nome, atributos = {}, ...filhos) {
  const el = document.createElement(nome);
  for (const [chave, valor] of Object.entries(atributos)) {
    if (valor === null || valor === undefined || valor === false) continue;
    if (chave.startsWith('on')) el.addEventListener(chave.slice(2), valor);
    else if (chave === 'class') el.className = valor;
    else el.setAttribute(chave, valor === true ? '' : valor);
  }
  el.append(...filhos.flat().filter((f) => f !== null && f !== undefined && f !== ''));
  return el;
}

// Botão que espera o servidor: não dá para tocar duas vezes.
function botao(texto, classe, acao) {
  return cria('button', {
    class: 'botao ' + classe, type: 'button',
    onclick: async (ev) => { const b = ev.currentTarget; b.disabled = true; try { await acao(); } catch (erro) { await falhou(erro); } finally { b.disabled = false; } },
  }, texto);
}

async function falhou(erro) {
  recado(erro.message);
  // Mudou no servidor enquanto a página estava aberta: mostra como está agora.
  if (['versao_nova', 'vencido', 'ja_pago', 'link_desativado', 'link_inexistente', 'nao_aprovado'].includes(erro.codigo)) await carrega();
}

const docDaqui = () => ({
  ...v.conteudo, criadoEm: v.conteudo.emitidoEm,
  ...(v.pago ? { situacao: 'pago', pagoEm: new Date(v.pago.em).toISOString(), reciboCodigo: v.pago.recibo, formaPaga: v.pago.forma } : { situacao: 'orcamento' }),
});

function cabecalho() {
  const { empresa: em, cliente, numero: n, emitidoEm } = v.conteudo;
  const contato = [em.cpfCnpj && rotuloCpfCnpj(em.cpfCnpj) + ' ' + cpfCnpj(em.cpfCnpj), telefone(em.telefone), em.cidade].filter(Boolean);
  return cria('header', { class: 'empresa' },
    v.aparencia.logo ? cria('img', { src: v.aparencia.logo, alt: '', class: 'logo' }) : null,
    cria('div', {},
      cria('p', { class: 'nome' }, em.nome || 'Orçamento'),
      contato.length ? cria('p', { class: 'contato' }, contato.join(' · ')) : null),
    cria('div', { class: 'resumo' },
      cria('h1', {}, v.pago ? 'Recibo ' + v.pago.recibo : 'Orçamento ' + codigo('ORC', n)),
      cria('p', {}, `Para ${cliente.nome} · ${dataBR(v.pago ? v.pago.em : emitidoEm)}`)));
}

function itens() {
  const c = v.conteudo;
  const { subtotal, desconto, total } = totais(c);
  const condicoes = [['Válido até', !v.pago && v.venceEm ? dataBR(v.venceEm) : ''], ['Pagamento', c.formaPagamento], ['Prazo', c.prazo], ['Observações', c.observacao]].filter(([, t]) => t);
  return cria('section', { class: 'papel' },
    cria('ul', { class: 'itens' }, c.itens.map((i) => cria('li', {},
      cria('span', { class: 'descricao' }, i.descricao || '—',
        cria('small', {}, `${quantidade(i.quantidade)} × ${brl(i.valor)}`)),
      cria('strong', {}, numero(Math.round(i.quantidade * i.valor)))))),
    desconto > 0 ? cria('dl', { class: 'contas' }, cria('dt', {}, 'Subtotal'), cria('dd', {}, brl(subtotal)), cria('dt', {}, 'Desconto'), cria('dd', {}, '− ' + brl(desconto))) : null,
    cria('p', { class: 'total' }, cria('span', {}, 'Total'), cria('strong', {}, brl(total))),
    condicoes.length ? cria('dl', { class: 'condicoes' }, condicoes.flatMap(([t, d]) => [cria('dt', {}, t), cria('dd', {}, d)])) : null);
}

function aprovar() {
  const nome = cria('input', { name: 'nome', autocomplete: 'name', autocapitalize: 'words', maxlength: '120', required: true });
  const envia = cria('button', { class: 'botao primario grande', type: 'submit' }, 'Aprovar orçamento');
  return cria('form', {
    class: 'acao', novalidate: true,
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (nome.value.trim().length < 2) { nome.focus(); return recado('Escreva o seu nome.'); }
      envia.disabled = true;
      try {
        v = await api('POST', '/aprovar', { nome: nome.value, versao: v.versao });
        mostra();
        recado('Orçamento aprovado.');
        scrollTo(0, 0);
      } catch (erro) { await falhou(erro); } finally { envia.disabled = false; }
    },
  }, cria('label', { class: 'campo' }, 'Seu nome', nome), envia);
}

function qr(texto) {
  const { tamanho, modulos } = qrcode(texto);
  const lado = 4;
  const canvas = cria('canvas', { class: 'qr', role: 'img', 'aria-label': 'QR Code do Pix', width: tamanho * lado, height: tamanho * lado });
  const ctx = canvas.getContext('2d');
  for (let y = 0; y < tamanho; y++) for (let x = 0; x < tamanho; x++) if (modulos[y * tamanho + x]) ctx.fillRect(x * lado, y * lado, lado, lado);
  return canvas;
}

function pagar() {
  if (v.pagamentoOnline) {
    return cria('div', { class: 'acao' },
      botao('Pagar ' + brl(v.total), 'primario grande', async () => {
        location.href = (await api('POST', '/pagar', { versao: v.versao })).url;
      }),
      cria('p', { class: 'nota centro' }, 'Pix ou cartão em até 12x, pela InfinitePay.'));
  }
  const pix = codigoPix(docDaqui(), v.conteudo.empresa);
  if (!pix) return cria('p', { class: 'nota centro' }, 'Combine o pagamento com a empresa.');
  return cria('div', { class: 'acao pix' },
    cria('h2', {}, 'Pague com Pix'), qr(pix),
    botao('Copiar código Pix', 'primario', async () => { recado(await copia(pix) ? 'Código copiado. Cole no app do seu banco.' : 'Não foi possível copiar. Use o QR Code.'); }),
    cria('p', { class: 'nota centro' }, 'Depois de pagar, mande o comprovante para a empresa.'));
}

const opcoesDoDocumento = (tipo) => ({ tipo, aparencia: v.aparencia });

function recibo() {
  const folha = cria('div', { class: 'folha' });
  const doc = docDaqui();
  desenha(doc, v.conteudo.empresa, opcoesDoDocumento('recibo')).then((canvas) => {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Recibo ${v.pago.recibo}, ${brl(v.total)}, ${dataLonga(v.pago.em)}`);
    folha.replaceChildren(canvas);
  }).catch(() => folha.remove()); // sem a imagem, o botão de baixar continua
  return cria('div', { class: 'acao' },
    botao('Baixar recibo', 'primario grande', () => baixaPdf('recibo')), folha);
}

async function baixaPdf(tipo) {
  const doc = docDaqui();
  const nome = nomeDoArquivo(doc, tipo);
  const canvas = await desenha(doc, v.conteudo.empresa, { ...opcoesDoDocumento(tipo), folha: true });
  baixa(new File([await pdfDoCanvas(canvas, nome)], nome + '.pdf', { type: 'application/pdf' }));
}

const faixa = (classe, ...texto) => cria('p', { class: 'situacao ' + classe, role: 'status' }, ...texto);

function mostra(conferindo = false) {
  const cor = corValida(v.aparencia.cor) ? v.aparencia.cor : MARCA;
  const raiz = document.documentElement.style;
  raiz.setProperty('--cor', cor);
  raiz.setProperty('--cor-texto', legivel(cor));
  raiz.setProperty('--sobre-cor', sobre(cor));
  document.body.dataset.modelo = v.aparencia.modelo;

  const partes = [cabecalho()];
  if (v.situacao === 'pago') {
    partes.push(faixa('pago', `Pago em ${dataBR(v.pago.em)}${v.pago.forma ? ', ' + v.pago.forma : ''}`), recibo(), itens());
  } else {
    if (conferindo) partes.push(faixa('espera', cria('span', { class: 'gira', 'aria-hidden': 'true' }), 'Confirmando o pagamento…'));
    if (v.situacao === 'aprovado') partes.push(faixa('aprovado', v.aprovadoPor ? `Aprovado por ${v.aprovadoPor} em ${dataBR(v.aprovadoEm)}` : 'Aprovado'));
    if (v.situacao === 'vencido') partes.push(faixa('vencido', `Este orçamento venceu em ${dataBR(v.venceEm)}. Peça um novo à empresa.`));
    partes.push(itens());
    if (v.situacao === 'aberto') partes.push(aprovar());
    if (v.situacao === 'aprovado' && !conferindo) partes.push(pagar());
    partes.push(cria('p', { class: 'centro' }, cria('button', { class: 'botao-texto', type: 'button', onclick: () => baixaPdf('orcamento').catch(falhou) }, 'Baixar em PDF')));
  }
  partes.push(cria('footer', {},
    v.aparencia.pro ? null : cria('a', { href: '/' }, RODAPE),
    cria('a', { href: '/privacidade.html' }, 'Privacidade')));
  tela.replaceChildren(...partes);
}

async function carrega() {
  try {
    v = await api('GET', '');
    mostra();
  } catch (erro) {
    v = null;
    const semVolta = ['link_desativado', 'link_inexistente'].includes(erro.codigo);
    tela.replaceChildren(cria('div', { class: 'acao centro' }, cria('h1', {}, semVolta ? 'Orçamento indisponível' : 'Não abriu'), cria('p', {}, erro.message),
      semVolta ? null : botao('Tentar de novo', 'secundario', abre)));
  }
}

// Voltou do pagamento: espera a InfinitePay confirmar. Sem confirmação, mostra a página normal e avisa.
async function esperaPagamento() {
  for (let i = 0; i < 30 && v && v.situacao !== 'pago'; i++) {
    if (i === 0) mostra(true);
    await new Promise((ok) => setTimeout(ok, i < 10 ? 2000 : 5000));
    try { v = await api('GET', ''); } catch (erro) { if (erro.status) break; }
  }
  if (!v) return;
  mostra();
  if (v.situacao === 'pago') recado('Pagamento confirmado.');
  else if (v.situacao === 'aprovado') {
    tela.querySelector('.situacao').after(faixa('espera', 'O pagamento ainda não foi confirmado. Se você já pagou, não pague de novo: fale com a empresa.'));
  }
}

async function abre() {
  await carrega();
  if (!v) return;
  // Só o JavaScript da página conta como aberto: a prévia do WhatsApp não chega aqui. A visita da própria empresa também não conta.
  if (location.hash !== '#previa') api('POST', '/aberto').catch(() => {});
  if (location.hash === '#pagamento') {
    history.replaceState(null, '', location.pathname);
    await esperaPagamento();
  }
}

// O celular guarda a página ao voltar do checkout pelo botão "voltar": busca de novo.
addEventListener('pageshow', (ev) => { if (ev.persisted) void carrega(); });
void abre();
