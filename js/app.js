// Telas do app. Um fluxo só, de cima para baixo.

import * as db from './db.js';
import { brl, numero, centavosDe, quantidadeDe, quantidade, totais, codigo, dataBR, telefone, soDigitos } from './formato.js';
import { desenha, nomeDoArquivo, temRecibo } from './documento.js';
import { pdfDoCanvas } from './pdf.js';
import { TIPOS_DE_CHAVE, chaveNormalizada } from './pix.js';
import { liberado } from './plano.js';
import { evento } from './evento.js';

const app = document.getElementById('app');
const recadoEl = document.getElementById('recado');

const FORMAS = ['PIX', 'Dinheiro', 'Cartão de crédito', 'Cartão de débito', 'Boleto', 'Transferência'];
const VALIDADES = [[0, 'Sem validade'], [7, '7 dias'], [15, '15 dias'], [30, '30 dias']];
const SITUACOES = { orcamento: 'Orçamento', aprovado: 'Aprovado', pago: 'Pago' };

let rascunho = null;      // orçamento sendo preenchido
let logoEscolhida;        // undefined = não mexeu; '' = tirou; data URL = nova
let recemGerado = null;   // id do documento que acabou de sair do passo a passo
let formatoDeSaida = 'png';
let mostrando = 'recibo'; // no documento pago: 'recibo' ou 'orcamento'

const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function recado(texto) {
  recadoEl.textContent = texto;
  recadoEl.hidden = false;
  clearTimeout(recado.t);
  recado.t = setTimeout(() => { recadoEl.hidden = true; }, 3500);
}

const itemVazio = () => ({ descricao: '', quantidade: 1, valor: 0 });
const rascunhoNovo = () => ({
  cliente: { nome: '', telefone: '' }, itens: [itemVazio()],
  desconto: 0, validadeDias: 15, prazo: '', formaPagamento: '', observacao: '',
});

const ir = (rota, troca = false) => {
  if (troca) location.replace('#' + rota); else location.hash = rota;
};

// ---------- Início ----------

async function telaInicio() {
  const docs = (await db.todos('documentos')).sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
  const avisado = await db.config('avisoDoAparelho', false);
  const linha = (d) => `
    <li><a class="doc" href="#/doc/${e(d.id)}">
      <span class="doc-quem"><strong>${e(d.cliente.nome)}</strong>
        <small>${codigo('ORC', d.numero)} · ${dataBR(d.criadoEm)}</small></span>
      <span class="doc-quanto"><strong>${brl(totais(d).total)}</strong>
        <span class="selo ${e(d.situacao)}">${SITUACOES[d.situacao]}</span></span>
    </a></li>`;
  app.innerHTML = `
    <button class="botao primario grande" data-acao="novo">Novo orçamento</button>
    ${docs.length && !avisado ? `
      <div class="aviso">
        <p>Seus documentos ficam só neste aparelho. Para guardar uma cópia, use “Exportar meus dados” em Seus dados.</p>
        <button class="botao-texto" data-acao="entendi">Entendi</button>
      </div>` : ''}
    ${docs.length
      ? `<h2 class="titulo-secao">Documentos</h2><ul class="lista">${docs.map(linha).join('')}</ul>`
      : '<p class="vazio">Orçamento e recibo com cara de empresa, prontos para mandar pelo WhatsApp.</p>'}`;
}

// ---------- Novo orçamento ----------

function passos(atual) {
  const nomes = ['Cliente', 'Itens', 'Pronto'];
  return `<ol class="passos">${nomes.map((n, i) =>
    `<li class="${i < atual ? 'feito' : i === atual ? 'atual' : ''}"${i === atual ? ' aria-current="step"' : ''}><span>${i + 1}</span>${n}</li>`).join('')}</ol>`;
}

async function telaCliente() {
  rascunho ??= rascunhoNovo();
  const clientes = (await db.todos('clientes')).sort((a, b) => String(b.atualizadoEm).localeCompare(String(a.atualizadoEm)));
  app.innerHTML = `
    ${passos(0)}
    <form id="f-cliente" novalidate>
      <h1>Cliente</h1>
      <label class="campo">Nome
        <input name="nome" value="${e(rascunho.cliente.nome)}" autocomplete="off" autocapitalize="words" required>
      </label>
      <label class="campo">Telefone
        <input name="telefone" value="${e(rascunho.cliente.telefone)}" inputmode="tel" autocomplete="off">
      </label>
      ${clientes.length ? `
        <h2 class="titulo-secao" id="clientes-titulo">Clientes anteriores</h2>
        <ul class="lista" id="clientes">${clientes.map((c) => `
          <li data-nome="${e(c.nome.toLowerCase())}"><button type="button" class="doc" data-acao="escolhe-cliente" data-id="${e(c.id)}">
            <span class="doc-quem"><strong>${e(c.nome)}</strong>${c.telefone ? `<small>${e(telefone(c.telefone))}</small>` : ''}</span>
          </button></li>`).join('')}</ul>` : ''}
      <div class="acoes">
        <button class="botao primario" type="submit">Continuar</button>
        <a class="botao-texto" href="#/">Cancelar</a>
      </div>
    </form>`;
}

function campoItem(item, i, podeTirar) {
  return `
    <fieldset class="item" data-i="${i}">
      <legend>Item ${i + 1}</legend>
      ${podeTirar ? `<button type="button" class="tirar" data-acao="tira-item" data-i="${i}" aria-label="Tirar item ${i + 1}">Tirar</button>` : ''}
      <label class="campo">Descrição
        <input name="descricao" value="${e(item.descricao)}" autocomplete="off" autocapitalize="sentences">
      </label>
      <div class="dupla">
        <label class="campo estreito">Quantidade
          <input name="quantidade" value="${e(quantidade(item.quantidade || 1))}" inputmode="decimal" autocomplete="off">
        </label>
        <label class="campo">Valor unitário
          <span class="com-prefixo"><span>R$</span><input name="valor" class="dinheiro" value="${numero(item.valor)}" inputmode="numeric" autocomplete="off"></span>
        </label>
      </div>
    </fieldset>`;
}

function telaItens() {
  if (!rascunho || !rascunho.cliente.nome) return ir('/novo/cliente', true);
  const r = rascunho;
  const temOpcao = r.desconto > 0 || r.prazo || r.formaPagamento || r.observacao || r.validadeDias !== 15;
  app.innerHTML = `
    ${passos(1)}
    <form id="f-itens" novalidate>
      <h1>Itens</h1>
      <p class="para-quem">Para ${e(r.cliente.nome)}</p>
      <div id="itens">${r.itens.map((item, i) => campoItem(item, i, r.itens.length > 1)).join('')}</div>
      <button type="button" class="botao secundario" data-acao="mais-item">Adicionar item</button>

      <details class="opcoes"${temOpcao ? ' open' : ''}>
        <summary>Mais opções</summary>
        <label class="campo">Desconto
          <span class="com-prefixo"><span>R$</span><input name="desconto" class="dinheiro" value="${numero(r.desconto)}" inputmode="numeric" autocomplete="off"></span>
        </label>
        <label class="campo">Validade do orçamento
          <select name="validadeDias">${VALIDADES.map(([v, n]) => `<option value="${v}"${v === r.validadeDias ? ' selected' : ''}>${n}</option>`).join('')}</select>
        </label>
        <label class="campo">Forma de pagamento
          <select name="formaPagamento"><option value="">Não informar</option>${FORMAS.map((f) => `<option${f === r.formaPagamento ? ' selected' : ''}>${f}</option>`).join('')}</select>
        </label>
        <label class="campo">Prazo
          <input name="prazo" value="${e(r.prazo)}" autocomplete="off" placeholder="Ex.: 5 dias úteis">
        </label>
        <label class="campo">Observação
          <textarea name="observacao" rows="3">${e(r.observacao)}</textarea>
        </label>
      </details>

      <div class="total"><span>Total</span><strong id="total">${brl(totais(r).total)}</strong></div>
      <div class="acoes">
        <button class="botao primario" type="submit">${r.id ? 'Salvar orçamento' : 'Gerar orçamento'}</button>
        <a class="botao-texto" href="#/novo/cliente">Voltar</a>
      </div>
    </form>`;
}

function leItens() {
  const f = document.getElementById('f-itens');
  if (!f || !rascunho) return;
  rascunho.itens = [...f.querySelectorAll('.item')].map((el) => ({
    descricao: el.querySelector('[name=descricao]').value.trim(),
    quantidade: quantidadeDe(el.querySelector('[name=quantidade]').value) || 1,
    valor: centavosDe(el.querySelector('[name=valor]').value),
  }));
  rascunho.desconto = centavosDe(f.desconto.value);
  rascunho.validadeDias = Number(f.validadeDias.value);
  rascunho.formaPagamento = f.formaPagamento.value;
  rascunho.prazo = f.prazo.value.trim();
  rascunho.observacao = f.observacao.value.trim();
}

// ---------- Seus dados ----------

function camposDeDados(d) {
  return `
    <label class="campo">Nome ou razão social
      <input name="nome" value="${e(d.nome)}" autocomplete="organization">
    </label>
    <label class="campo">CPF ou CNPJ
      <input name="cpfCnpj" value="${e(d.cpfCnpj)}" inputmode="numeric" autocomplete="off">
    </label>
    <label class="campo">Telefone
      <input name="telefone" value="${e(d.telefone)}" inputmode="tel" autocomplete="tel">
    </label>
    <label class="campo">Cidade
      <input name="cidade" value="${e(d.cidade)}" autocomplete="address-level2">
    </label>
    <label class="campo">Tipo de chave PIX
      <select name="pixTipo">${TIPOS_DE_CHAVE.map(([v, n]) => `<option value="${v}"${v === d.pixTipo ? ' selected' : ''}>${n}</option>`).join('')}</select>
    </label>
    <label class="campo">Chave PIX
      <input name="pixChave" value="${e(d.pixChave)}" autocomplete="off" autocapitalize="none" spellcheck="false">
    </label>
    ${liberado('logo') ? `
    <div class="campo">Logo <span class="opcional">opcional</span>
      <div class="logo-linha">
        <img id="logo-previa" alt="Sua logo" ${d.logo ? `src="${e(d.logo)}"` : 'hidden'}>
        <label class="botao secundario pequeno">Escolher imagem<input type="file" id="logo-arquivo" accept="image/*" hidden></label>
        <button type="button" class="botao-texto" data-acao="tira-logo" id="logo-tirar"${d.logo ? '' : ' hidden'}>Tirar</button>
      </div>
    </div>` : ''}`;
}

async function leDados(f) {
  const atual = (await db.config('dados')) || {};
  const pixTipo = f.pixTipo.value;
  const pixChave = f.pixChave.value.trim();
  if (pixChave && !chaveNormalizada(pixTipo, pixChave)) {
    f.pixChave.focus();
    recado('Confira a chave PIX.');
    return null;
  }
  return {
    nome: f.nome.value.trim(), cpfCnpj: f.cpfCnpj.value.trim(), telefone: f.telefone.value.trim(), cidade: f.cidade.value.trim(),
    pixTipo, pixChave, logo: logoEscolhida === undefined ? atual.logo || '' : logoEscolhida,
  };
}

async function telaDadosNoPasso() {
  if (!rascunho) return ir('/', true);
  logoEscolhida = undefined;
  app.innerHTML = `
    ${passos(1)}
    <form id="f-dados-passo" novalidate>
      <h1>Seus dados</h1>
      <p class="para-quem">Aparecem no documento.</p>
      ${camposDeDados((await db.config('dados')) || {})}
      <div class="acoes">
        <button class="botao primario" type="submit">Salvar e continuar</button>
        <button class="botao-texto" type="button" data-acao="pula-dados">Pular</button>
      </div>
    </form>`;
}

async function telaDados() {
  logoEscolhida = undefined;
  app.innerHTML = `
    <form id="f-dados" novalidate>
      <h1>Seus dados</h1>
      <p class="para-quem">Aparecem no documento.</p>
      ${camposDeDados((await db.config('dados')) || {})}
      <div class="acoes"><button class="botao primario" type="submit">Salvar</button></div>
    </form>
    <section class="bloco">
      <h2 class="titulo-secao">Cópia de segurança</h2>
      <div class="acoes lado">
        <button class="botao secundario" data-acao="exporta">Exportar meus dados</button>
        <label class="botao secundario">Importar<input type="file" id="importa-arquivo" accept="application/json,.json" hidden></label>
      </div>
    </section>`;
}

// ---------- Documento ----------

async function telaDocumento(id) {
  const doc = await db.um('documentos', id);
  if (!doc) return ir('/', true);
  const pago = temRecibo(doc);
  const tipo = pago && mostrando === 'recibo' ? 'recibo' : 'orcamento';
  const numeroVisto = tipo === 'recibo' ? codigo('REC', doc.numeroRecibo) : codigo('ORC', doc.numero);
  app.innerHTML = `
    ${recemGerado === id ? passos(2) : '<a class="voltar" href="#/">Início</a>'}
    <div class="doc-topo">
      <h1>${numeroVisto}</h1>
      <span class="selo ${e(doc.situacao)}">${SITUACOES[doc.situacao]}</span>
    </div>
    <p class="para-quem">${e(doc.cliente.nome)} · ${brl(totais(doc).total)}</p>
    ${pago ? `
      <div class="alterna" role="group" aria-label="Documento">
        <button data-acao="ver" data-tipo="recibo" aria-pressed="${tipo === 'recibo'}">Recibo</button>
        <button data-acao="ver" data-tipo="orcamento" aria-pressed="${tipo === 'orcamento'}">Orçamento</button>
      </div>` : ''}
    <div class="folha" id="folha" data-tipo="${tipo}"></div>
    <div class="alterna" role="group" aria-label="Formato">
      <button data-acao="formato" data-formato="png" aria-pressed="${formatoDeSaida === 'png'}">Imagem</button>
      <button data-acao="formato" data-formato="pdf" aria-pressed="${formatoDeSaida === 'pdf'}">PDF</button>
    </div>
    <div class="acoes lado">
      <button class="botao primario" data-acao="enviar">Enviar</button>
      <button class="botao secundario" data-acao="baixar">Baixar</button>
    </div>
    <div class="acoes outras">
      ${doc.situacao === 'orcamento' ? '<button class="botao secundario" data-acao="aprovado">Marcar como aprovado</button>' : ''}
      ${doc.situacao !== 'pago' ? '<button class="botao secundario destaque" data-acao="pago">Marcar como pago</button>' : ''}
      <div class="miudas">
        <button class="botao-texto" data-acao="duplicar">Duplicar</button>
        ${doc.situacao !== 'pago' ? '<button class="botao-texto" data-acao="editar">Editar</button>' : '<button class="botao-texto" data-acao="desfaz-pago">Desmarcar como pago</button>'}
        <button class="botao-texto perigo" data-acao="apagar">Apagar</button>
      </div>
    </div>`;
  app.dataset.doc = id;
  const canvas = await desenha(doc, await db.config('dados'), { tipo });
  const folha = document.getElementById('folha');
  if (folha && app.dataset.doc === id) {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', (tipo === 'recibo' ? 'Recibo ' : 'Orçamento ') + numeroVisto);
    folha.replaceChildren(canvas);
  }
}

async function arquivoDoDocumento() {
  const doc = await db.um('documentos', app.dataset.doc);
  const tipo = document.getElementById('folha').dataset.tipo;
  const dados = await db.config('dados');
  const nome = nomeDoArquivo(doc, tipo);
  if (formatoDeSaida === 'pdf') {
    const canvas = await desenha(doc, dados, { tipo, folha: true });
    return new File([await pdfDoCanvas(canvas, nome)], nome + '.pdf', { type: 'application/pdf' });
  }
  const canvas = await desenha(doc, dados, { tipo });
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  return new File([blob], nome + '.png', { type: 'image/png' });
}

function baixa(arquivo) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(arquivo);
  a.download = arquivo.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

async function geraDoRascunho() {
  const r = rascunho;
  const clientes = await db.todos('clientes');
  const igual = clientes.find((c) => c.id === r.cliente.id) || clientes.find((c) => c.nome.toLowerCase() === r.cliente.nome.toLowerCase());
  const cliente = await db.salva('clientes', { ...(igual || {}), nome: r.cliente.nome, telefone: r.cliente.telefone || igual?.telefone || '' });
  const antigo = r.id ? await db.um('documentos', r.id) : null;
  const doc = await db.salva('documentos', {
    ...(antigo || { situacao: 'orcamento', numero: await db.proximoNumero('ORC'), numeroRecibo: null, aprovadoEm: null, pagoEm: null }),
    clienteId: cliente.id,
    cliente: { nome: cliente.nome, telefone: r.cliente.telefone },
    itens: r.itens, desconto: r.desconto, validadeDias: r.validadeDias,
    prazo: r.prazo, formaPagamento: r.formaPagamento, observacao: r.observacao,
  });
  if (!antigo) evento('gerou');
  rascunho = null;
  recemGerado = doc.id;
  mostrando = 'recibo';
  ir('/doc/' + doc.id, true);
}

function reduzLogo(arquivo) {
  return new Promise((ok) => {
    const img = new Image();
    img.onload = () => {
      const escala = Math.min(1, 400 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * escala); c.height = Math.round(img.height * escala);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      ok(c.toDataURL('image/png'));
    };
    img.onerror = () => ok('');
    img.src = URL.createObjectURL(arquivo);
  });
}

// ---------- Ações ----------

const acoes = {
  novo() { rascunho = rascunhoNovo(); ir('/novo/cliente'); },
  async entendi() { await db.guardaConfig('avisoDoAparelho', true); desenhaTela(); },
  async 'escolhe-cliente'(el) {
    const c = await db.um('clientes', el.dataset.id);
    rascunho.cliente = { id: c.id, nome: c.nome, telefone: c.telefone || '' };
    ir('/novo/itens');
  },
  'mais-item'() {
    leItens(); rascunho.itens.push(itemVazio()); telaItens();
    document.querySelector('.item:last-child [name=descricao]')?.focus();
  },
  'tira-item'(el) { leItens(); rascunho.itens.splice(Number(el.dataset.i), 1); telaItens(); },
  async 'pula-dados'() { await db.guardaConfig('dadosPedidos', true); await geraDoRascunho(); },
  'tira-logo'() {
    logoEscolhida = '';
    document.getElementById('logo-previa').hidden = true;
    document.getElementById('logo-tirar').hidden = true;
  },
  ver(el) { mostrando = el.dataset.tipo; desenhaTela(); },
  formato(el) {
    formatoDeSaida = el.dataset.formato;
    for (const b of document.querySelectorAll('[data-acao=formato]')) b.setAttribute('aria-pressed', String(b === el));
  },
  async enviar() {
    const arquivo = await arquivoDoDocumento();
    if (navigator.canShare?.({ files: [arquivo] })) {
      try { await navigator.share({ files: [arquivo], title: arquivo.name }); evento('enviou'); return; }
      catch (erro) { if (erro.name === 'AbortError') return; }
    }
    baixa(arquivo);
    evento('enviou');
    recado('Arquivo baixado. Anexe na conversa com o cliente.');
  },
  async baixar() { baixa(await arquivoDoDocumento()); },
  async aprovado() {
    const doc = await db.um('documentos', app.dataset.doc);
    await db.salva('documentos', { ...doc, situacao: 'aprovado', aprovadoEm: new Date().toISOString() });
    desenhaTela();
  },
  async pago() {
    const doc = await db.um('documentos', app.dataset.doc);
    if (doc.situacao === 'pago') return;
    const quando = new Date().toISOString();
    await db.salva('documentos', {
      ...doc, situacao: 'pago', situacaoAntesDoPago: doc.situacao, pagoEm: quando, aprovadoEm: doc.aprovadoEm || quando,
      numeroRecibo: await db.proximoNumero('REC'),
    });
    evento('pago');
    mostrando = 'recibo';
    recemGerado = null;
    await desenhaTela();
    recado('Recibo pronto.');
    scrollTo(0, 0);
  },
  // O número do recibo desfeito não volta: se o documento for pago de novo, sai um número novo.
  async 'desfaz-pago'() {
    const doc = await db.um('documentos', app.dataset.doc);
    if (doc.situacao !== 'pago') return;
    if (!confirm(`Desmarcar como pago? O recibo ${codigo('REC', doc.numeroRecibo)} deixa de existir.`)) return;
    const antes = doc.situacaoAntesDoPago === 'aprovado' ? 'aprovado' : 'orcamento';
    await db.salva('documentos', {
      ...doc, situacao: antes, situacaoAntesDoPago: null, pagoEm: null, numeroRecibo: null,
      aprovadoEm: antes === 'aprovado' ? doc.aprovadoEm : null,
    });
    await desenhaTela();
    recado('Voltou a ser ' + (antes === 'aprovado' ? 'aprovado.' : 'orçamento.'));
    scrollTo(0, 0);
  },
  async duplicar() {
    const doc = await db.um('documentos', app.dataset.doc);
    rascunho = {
      cliente: { id: doc.clienteId, ...doc.cliente }, itens: doc.itens.map((i) => ({ ...i })),
      desconto: doc.desconto, validadeDias: doc.validadeDias, prazo: doc.prazo,
      formaPagamento: doc.formaPagamento, observacao: doc.observacao,
    };
    ir('/novo/itens');
  },
  async editar() {
    await acoes.duplicar();
    rascunho.id = app.dataset.doc;
  },
  async apagar() {
    const doc = await db.um('documentos', app.dataset.doc);
    if (!confirm(`Apagar ${codigo('ORC', doc.numero)} de ${doc.cliente.nome}?`)) return;
    await db.apaga('documentos', doc.id);
    ir('/', true);
  },
  async exporta() {
    const dados = await db.exporta();
    const nome = 'orcamento-e-recibo-' + new Date().toISOString().slice(0, 10) + '.json';
    baixa(new File([JSON.stringify(dados)], nome, { type: 'application/json' }));
  },
};

let ocupado = false;
app.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-acao]');
  if (!el || ocupado) return;
  ocupado = true;
  try { await acoes[el.dataset.acao]?.(el); }
  catch (erro) { console.error(erro); recado('Não deu certo. Tente de novo.'); }
  finally { ocupado = false; }
});

app.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  if (f.id === 'f-cliente') {
    const nome = f.nome.value.trim();
    if (!nome) { f.nome.focus(); return recado('Escreva o nome do cliente.'); }
    if (nome.toLowerCase() !== rascunho.cliente.nome.toLowerCase()) rascunho.cliente.id = undefined;
    rascunho.cliente.nome = nome;
    rascunho.cliente.telefone = f.telefone.value.trim();
    ir('/novo/itens');
  } else if (f.id === 'f-itens') {
    leItens();
    const validos = rascunho.itens.filter((i) => i.descricao && i.valor > 0);
    if (!validos.length) {
      (f.querySelector('[name=descricao]').value.trim() ? f.querySelector('[name=valor]') : f.querySelector('[name=descricao]')).focus();
      return recado('Preencha a descrição e o valor de um item.');
    }
    rascunho.itens = validos;
    if (rascunho.id || await db.config('dadosPedidos', false)) await geraDoRascunho();
    else ir('/novo/dados');
  } else if (f.id === 'f-dados-passo' || f.id === 'f-dados') {
    const dados = await leDados(f);
    if (!dados) return;
    await db.guardaConfig('dados', dados);
    await db.guardaConfig('dadosPedidos', true);
    if (f.id === 'f-dados-passo') await geraDoRascunho();
    else { recado('Dados salvos.'); ir('/'); }
  }
});

app.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.classList.contains('dinheiro')) {
    el.value = numero(Number(soDigitos(el.value).slice(0, 11)));
  }
  if (el.form?.id === 'f-itens') {
    leItens();
    document.getElementById('total').textContent = brl(totais(rascunho).total);
  }
  if (el.form?.id === 'f-cliente' && el.name === 'nome') {
    const busca = el.value.trim().toLowerCase();
    let algum = false;
    for (const li of document.querySelectorAll('#clientes li')) {
      li.hidden = !!busca && !li.dataset.nome.includes(busca);
      algum ||= !li.hidden;
    }
    for (const id of ['clientes', 'clientes-titulo']) { const alvo = document.getElementById(id); if (alvo) alvo.hidden = !algum; }
  }
});

app.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.id === 'logo-arquivo' && el.files[0]) {
    logoEscolhida = await reduzLogo(el.files[0]);
    const previa = document.getElementById('logo-previa');
    previa.src = logoEscolhida; previa.hidden = !logoEscolhida;
    document.getElementById('logo-tirar').hidden = !logoEscolhida;
  }
  if (el.id === 'importa-arquivo' && el.files[0]) {
    try {
      const n = await db.importa(JSON.parse(await el.files[0].text()));
      recado(n === 1 ? '1 documento importado.' : n + ' documentos importados.');
      desenhaTela();
    } catch (erro) {
      recado(erro instanceof SyntaxError ? 'Este arquivo não é um backup do Orçamento e recibo.' : erro.message);
    }
    el.value = '';
  }
});

// ---------- Rotas ----------

async function desenhaTela() {
  const rota = location.hash.replace(/^#/, '') || '/';
  delete app.dataset.doc;
  if (!rota.startsWith('/doc/')) recemGerado = null;
  if (rota === '/novo/cliente') await telaCliente();
  else if (rota === '/novo/itens') telaItens();
  else if (rota === '/novo/dados') await telaDadosNoPasso();
  else if (rota === '/dados') await telaDados();
  else if (rota.startsWith('/doc/')) await telaDocumento(rota.slice(5));
  else await telaInicio();
}

addEventListener('hashchange', async () => { await desenhaTela(); scrollTo(0, 0); });
addEventListener('appinstalled', () => evento('instalou'));
desenhaTela();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
