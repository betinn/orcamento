// Telas do app. Um fluxo só, de cima para baixo.

import * as db from './db.js';
import * as nuvem from './nuvem.js';
import * as telasDoPro from './pro.js';
import { brl, numero, centavosDe, quantidadeDe, quantidade, totais, codigo, dataBR, maisDias, telefone, soDigitos } from './formato.js';
import { desenha, nomeDoArquivo } from './documento.js';
import { alterado, codigoDoDocumento, codigoDoRecibo, emitidoEm, selo, semPagamento, temRecibo } from './situacao.js';
import { pdfDoCanvas } from './pdf.js';
import { TIPOS_DE_CHAVE, chaveNormalizada } from './pix.js';
import { aparenciaAtual } from './plano.js';
import { SERVICOS } from './servicos.js';
import { evento } from './evento.js';
import { app, baixa, copia, e, ir, recado } from './tela.js';

const FORMAS = ['PIX', 'Dinheiro', 'Cartão de crédito', 'Cartão de débito', 'Boleto', 'Transferência'];
const VALIDADES = [[0, 'Sem validade'], [7, '7 dias'], [15, '15 dias'], [30, '30 dias']];

let rascunho = null;      // orçamento ou recibo sendo preenchido
let recemGerado = null;   // id do documento que acabou de sair do passo a passo
let formatoDeSaida = 'png';
let mostrando = 'recibo'; // no documento pago: 'recibo' ou 'orcamento'
let linkPronto = null;    // { id, em }: link publicado agora há pouco, é só compartilhar

const apresentacao = document.getElementById('apresentacao');

const itemVazio = () => ({ descricao: '', quantidade: 1, valor: 0 });
const rascunhoNovo = () => ({
  cliente: { nome: '', telefone: '' }, itens: [itemVazio()],
  desconto: 0, validadeDias: 15, prazo: '', formaPagamento: '', observacao: '',
});

// ---------- Início ----------

async function telaInicio() {
  const docs = (await db.todos('documentos')).sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
  // Quem já usa cai direto na lista. O texto de apresentação é só para quem chega.
  apresentacao.hidden = docs.length > 0;
  try { localStorage.setItem('usa', docs.length ? '1' : ''); } catch { /* só evita um piscar na próxima abertura */ }
  const avisos = await telasDoPro.avisosDoInicio();
  if (!docs.length) { app.innerHTML = avisos; return; }
  const linha = (d) => {
    const [classe, texto] = selo(d);
    return `
    <li><a class="doc" href="#/doc/${e(d.id)}">
      <span class="doc-quem"><strong>${e(d.cliente.nome)}</strong>
        <small>${e(codigoDoDocumento(d))} · ${dataBR(emitidoEm(d))}</small></span>
      <span class="doc-quanto"><strong>${brl(totais(d).total)}</strong>
        <span class="selo ${classe}">${texto}</span></span>
    </a></li>`;
  };
  app.innerHTML = `
    ${avisos}
    <button class="botao primario grande" data-acao="novo">Novo orçamento</button>
    <div class="miudas"><button class="botao-texto" data-acao="novo-recibo">Novo recibo</button></div>
    ${await telasDoPro.ondeFicam()}
    <h2 class="titulo-secao">Documentos</h2><ul class="lista">${docs.map(linha).join('')}</ul>`;
}

// ---------- Novo orçamento ----------

function passos(atual) {
  const nomes = ['Cliente', 'Itens', 'Pronto'];
  return `<ol class="passos">${nomes.map((n, i) =>
    `<li class="${i < atual ? 'feito' : i === atual ? 'atual' : ''}"${i === atual ? ' aria-current="step"' : ''}><span>${i + 1}</span>${n}</li>`).join('')}</ol>`;
}

async function telaCliente() {
  rascunho ??= rascunhoNovo();
  // Dois aparelhos podem ter criado o mesmo cliente: na lista aparece um só.
  const nomes = new Set();
  const clientes = (await db.todos('clientes')).sort((a, b) => String(b.atualizadoEm).localeCompare(String(a.atualizadoEm)))
    .filter((c) => !nomes.has(c.nome.toLowerCase()) && nomes.add(c.nome.toLowerCase()));
  app.innerHTML = `
    ${passos(0)}
    <form id="f-cliente" novalidate>
      <h1>Cliente</h1>
      ${rascunho.soRecibo && !rascunho.id ? '<p class="para-quem">Quem pagou.</p>' : ''}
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
  const temOpcao = r.desconto > 0 || (!r.soRecibo && (r.prazo || r.formaPagamento || r.observacao || r.validadeDias !== 15));
  const formaDePagamento = `
        <label class="campo">Forma de pagamento
          <select name="formaPagamento"><option value="">Não informar</option>${FORMAS.map((f) => `<option${f === r.formaPagamento ? ' selected' : ''}>${f}</option>`).join('')}</select>
        </label>`;
  app.innerHTML = `
    ${passos(1)}
    <form id="f-itens" novalidate>
      <h1>${r.soRecibo ? 'Recebido por' : 'Itens'}</h1>
      <p class="para-quem">${r.soRecibo ? 'De' : 'Para'} ${e(r.cliente.nome)}</p>
      ${r.modelo ? '<p class="nota">Ponha o valor dos itens que vai cobrar. Item sem valor não entra.</p>' : ''}
      <div id="itens">${r.itens.map((item, i) => campoItem(item, i, r.itens.length > 1)).join('')}</div>
      <button type="button" class="botao secundario" data-acao="mais-item">Adicionar item</button>

      ${r.soRecibo ? formaDePagamento : ''}
      <details class="opcoes"${temOpcao ? ' open' : ''}>
        <summary>Mais opções</summary>
        <label class="campo">Desconto
          <span class="com-prefixo"><span>R$</span><input name="desconto" class="dinheiro" value="${numero(r.desconto)}" inputmode="numeric" autocomplete="off"></span>
        </label>
        ${r.soRecibo ? '' : `
        <label class="campo">Validade do orçamento
          <select name="validadeDias">${VALIDADES.map(([v, n]) => `<option value="${v}"${v === r.validadeDias ? ' selected' : ''}>${n}</option>`).join('')}</select>
        </label>
        ${formaDePagamento}
        <label class="campo">Prazo
          <input name="prazo" value="${e(r.prazo)}" autocomplete="off" placeholder="Ex.: 5 dias úteis">
        </label>
        <label class="campo">Observação
          <textarea name="observacao" rows="3">${e(r.observacao)}</textarea>
        </label>`}
      </details>

      <div class="total"><span>Total</span><strong id="total">${brl(totais(r).total)}</strong></div>
      <div class="acoes">
        <button class="botao primario" type="submit">${r.id ? 'Salvar' : 'Gerar'} ${r.soRecibo ? 'recibo' : 'orçamento'}</button>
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
  rascunho.formaPagamento = f.formaPagamento.value;
  if (rascunho.soRecibo) return;
  rascunho.validadeDias = Number(f.validadeDias.value);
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
    </label>`;
}

async function leDados(f) {
  const pixTipo = f.pixTipo.value;
  const pixChave = f.pixChave.value.trim();
  if (pixChave && !chaveNormalizada(pixTipo, pixChave)) {
    f.pixChave.focus();
    recado('Confira a chave PIX.');
    return null;
  }
  return {
    nome: f.nome.value.trim(), cpfCnpj: f.cpfCnpj.value.trim(), telefone: f.telefone.value.trim(), cidade: f.cidade.value.trim(),
    pixTipo, pixChave,
  };
}

async function telaDadosNoPasso() {
  if (!rascunho) return ir('/', true);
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
  app.innerHTML = `
    <form id="f-dados" novalidate>
      <h1>Seus dados</h1>
      <p class="para-quem">Aparecem no documento.</p>
      ${camposDeDados((await db.config('dados')) || {})}
      <div class="acoes"><button class="botao primario" type="submit">Salvar</button></div>
    </form>
    ${await telasDoPro.blocosDeDados()}
    <section class="bloco">
      <h2 class="titulo-secao">Cópia de segurança</h2>
      ${await nuvem.temAcesso() ? '<p class="nota">O arquivo também dá acesso aos seus links. Não mande para ninguém.</p>' : ''}
      <div class="acoes lado">
        <button class="botao secundario" data-acao="exporta">Exportar meus dados</button>
        <label class="botao secundario">Importar<input type="file" id="importa-arquivo" accept="application/json,.json" class="escondido"></label>
      </div>
      ${await telasDoPro.blocoDeApagar()}
    </section>`;
}

// ---------- Documento ----------

const diaEHora = (iso) => dataBR(iso) + ' às ' + new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

// O que aconteceu com o link, em uma linha.
function situacaoDoLink(doc) {
  const { link } = doc;
  if (!link) return '';
  if (doc.situacao === 'pago') return link.online ? `Pago pelo link em ${diaEHora(doc.pagoEm)}` : '';
  if (!link.ativo) return 'Link desativado: o cliente não consegue abrir.';
  if (alterado(doc)) return 'Você mudou este orçamento. Envie o link de novo para o cliente ver e aprovar.';
  if (doc.situacao === 'aprovado') return link.aprovadoPor ? `Aprovado por ${link.aprovadoPor} em ${diaEHora(doc.aprovadoEm)}` : '';
  return link.abertoEm ? `Cliente abriu em ${diaEHora(link.abertoEm)}` : 'O cliente ainda não abriu o link.';
}

function blocoDoLink(doc) {
  if (doc.soRecibo || (doc.situacao === 'pago' && !doc.link)) return '';
  const { link } = doc;
  const situacao = situacaoDoLink(doc);
  return `
    <div class="acoes principal">
      <button class="botao primario grande" data-acao="enviar-link">Enviar link</button>
    </div>
    ${situacao ? `<p class="nota centro">${e(situacao)}</p>` : ''}
    ${link ? `
      <details class="opcoes">
        <summary>Link do cliente</summary>
        ${link.ativo ? `
          <button class="botao-texto" data-acao="copiar-link">Copiar link</button>
          <a class="botao-texto" href="${e(link.url)}#previa" target="_blank" rel="noopener">Ver como o cliente vê</a>
          <button class="botao-texto" data-acao="desativar-link">Desativar link</button>` : '<button class="botao-texto" data-acao="ativar-link">Ativar link</button>'}
        <button class="botao-texto perigo" data-acao="apagar-link">Apagar link</button>
      </details>`
    : '<p class="nota centro">O cliente vê, aprova e paga pelo link. Para isso, este orçamento vai para o nosso servidor. <a href="/privacidade.html">Privacidade</a></p>'}`;
}

async function telaDocumento(id) {
  const doc = await db.um('documentos', id);
  if (!doc) return ir('/', true);
  const pago = temRecibo(doc);
  const tipo = pago && (doc.soRecibo || mostrando === 'recibo') ? 'recibo' : 'orcamento';
  const numeroVisto = tipo === 'recibo' ? codigoDoRecibo(doc) : codigo('ORC', doc.numero);
  const [classe, nomeDoSelo] = selo(doc);
  const bloco = blocoDoLink(doc);
  const naoPago = doc.situacao !== 'pago';
  app.innerHTML = `
    ${recemGerado === id ? passos(2) : '<a class="voltar" href="#/">Início</a>'}
    <div class="doc-topo">
      <h1>${e(numeroVisto)}</h1>
      <span class="selo ${classe}">${nomeDoSelo}</span>
    </div>
    <p class="para-quem">${e(doc.cliente.nome)} · ${brl(totais(doc).total)}</p>
    ${doc.reciboSemValor ? `
      <div class="aviso atencao"><p>O cliente já tinha pagado pelo link. Vale o recibo ${e(codigoDoRecibo(doc))}. O ${e(doc.reciboSemValor)}, feito aqui, não vale mais.</p>
        <button class="botao-texto" data-acao="recibo-visto">Entendi</button></div>` : ''}
    ${bloco}
    ${pago && !doc.soRecibo ? `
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
      <button class="botao ${bloco ? 'secundario' : 'primario'}" data-acao="enviar">Enviar arquivo</button>
      <button class="botao secundario" data-acao="baixar">Baixar</button>
    </div>
    <div class="acoes outras">
      ${doc.situacao === 'orcamento' ? '<button class="botao secundario" data-acao="aprovado">Marcar como aprovado</button>' : ''}
      ${naoPago ? '<button class="botao secundario destaque" data-acao="pago">Marcar como pago</button>' : ''}
      <div class="miudas">
        <button class="botao-texto" data-acao="duplicar">Duplicar</button>
        ${naoPago || doc.soRecibo ? '<button class="botao-texto" data-acao="editar">Editar</button>' : '<button class="botao-texto" data-acao="desfaz-pago">Desmarcar como pago</button>'}
        <button class="botao-texto perigo" data-acao="apagar">Apagar</button>
      </div>
    </div>`;
  app.dataset.doc = id;
  const canvas = await desenha(doc, await db.config('dados'), { tipo, aparencia: aparenciaAtual() });
  const folha = document.getElementById('folha');
  if (folha && app.dataset.doc === id) {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', (tipo === 'recibo' ? 'Recibo ' : 'Orçamento ') + numeroVisto);
    folha.replaceChildren(canvas);
  }
}

// ---------- Link do cliente ----------

async function compartilhaLink(doc) {
  const dados = (await db.config('dados')) || {};
  const primeiroNome = doc.cliente.nome.trim().split(/\s+/)[0];
  const texto = doc.situacao === 'pago'
    ? `Olá, ${primeiroNome}! Seu recibo está aqui: ${doc.link.url}`
    : `Olá, ${primeiroNome}! Segue o orçamento${dados.nome ? ' de ' + dados.nome : ''}, no valor de ${brl(totais(doc).total)}. Veja os itens e aprove por aqui: ${doc.link.url}`;
  if (navigator.share) {
    try { await navigator.share({ text: texto }); evento('enviou'); return; }
    catch (erro) {
      if (erro.name === 'AbortError') return;
      // O navegador só abre o compartilhamento logo depois do toque, e publicar pode demorar mais que isso.
      if (erro.name === 'NotAllowedError') return recado('Link pronto. Toque em “Enviar link” mais uma vez.');
    }
  }
  evento('enviou');
  recado(await copia(texto) ? 'Mensagem com o link copiada. Cole na conversa com o cliente.' : 'Link pronto. Use “Copiar link”, em Link do cliente.');
}

async function enviaLink() {
  const id = app.dataset.doc;
  let doc = await db.um('documentos', id);
  const pronto = (d) => d.link?.ativo && !alterado(d);
  if (pronto(doc) && (doc.situacao !== 'orcamento' || (linkPronto?.id === id && Date.now() - linkPronto.em < 120000))) return compartilhaLink(doc);

  const botao = document.querySelector('[data-acao=enviar-link]');
  botao.disabled = true;
  botao.textContent = 'Preparando o link…';
  try {
    if (doc.link && !alterado(doc) && doc.situacao !== 'orcamento') {
      await nuvem.mudaAtivo(id, true);
      doc = await db.um('documentos', id);
    } else {
      doc = await nuvem.publica(id).catch(async (erro) => {
        if (erro.codigo === 'vencido') {
          if (!confirm(`A validade deste orçamento passou em ${dataBR(maisDias(emitidoEm(doc), doc.validadeDias))}. Enviar com a data de hoje?`)) return null;
          return nuvem.publica(id, { renova: true });
        }
        // Sem internet, um link que já existe continua podendo ser enviado.
        if (erro.codigo === 'sem_internet' && pronto(doc)) return doc;
        throw erro;
      });
    }
  } catch (erro) {
    if (erro.codigo === 'limite_do_mes') { recado(erro.message + ' No Pro não há limite.'); return ir('/pro'); }
    throw erro;
  } finally { await desenhaTela(); }
  if (!doc) return;
  linkPronto = { id, em: Date.now() };
  await compartilhaLink(doc);
}

async function arquivoDoDocumento() {
  const doc = await db.um('documentos', app.dataset.doc);
  const tipo = document.getElementById('folha').dataset.tipo;
  const dados = await db.config('dados');
  const nome = nomeDoArquivo(doc, tipo);
  const aparencia = aparenciaAtual();
  if (formatoDeSaida === 'pdf') {
    const canvas = await desenha(doc, dados, { tipo, folha: true, aparencia });
    return new File([await pdfDoCanvas(canvas, nome)], nome + '.pdf', { type: 'application/pdf' });
  }
  const canvas = await desenha(doc, dados, { tipo, aparencia });
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  return new File([blob], nome + '.png', { type: 'image/png' });
}

async function geraDoRascunho() {
  const r = rascunho;
  const clientes = await db.todos('clientes');
  const igual = clientes.find((c) => c.id === r.cliente.id) || clientes.find((c) => c.nome.toLowerCase() === r.cliente.nome.toLowerCase());
  const cliente = await db.salva('clientes', { ...(igual || {}), nome: r.cliente.nome, telefone: r.cliente.telefone || igual?.telefone || '' });
  const antigo = r.id ? await db.um('documentos', r.id) : null;
  if (antigo?.situacao === 'pago' && !antigo.soRecibo) {
    rascunho = null;
    recado('O cliente pagou enquanto você editava. O orçamento pago não muda.');
    return ir('/doc/' + antigo.id, true);
  }
  const preenchido = {
    clienteId: cliente.id,
    cliente: { nome: cliente.nome, telefone: r.cliente.telefone },
    itens: r.itens, desconto: r.desconto, validadeDias: r.validadeDias,
    prazo: r.prazo, formaPagamento: r.formaPagamento, observacao: r.observacao,
  };
  const agora = new Date().toISOString();
  const doc = antigo
    ? await db.muda('documentos', antigo.id, (d) => {
      const novo = { ...d, ...preenchido };
      // Mudou depois de aprovado pelo link: o cliente precisa ver e aprovar de novo.
      return novo.link && alterado(novo) && novo.situacao === 'aprovado' ? { ...novo, situacao: 'orcamento', aprovadoEm: null } : novo;
    })
    : await db.salva('documentos', r.soRecibo
      ? { soRecibo: true, situacao: 'pago', numero: null, numeroRecibo: await db.proximoNumero('REC'), aprovadoEm: null, pagoEm: agora, ...preenchido }
      : { situacao: 'orcamento', numero: await db.proximoNumero('ORC'), numeroRecibo: null, aprovadoEm: null, pagoEm: null, ...preenchido });
  if (!antigo) evento('gerou');
  rascunho = null;
  recemGerado = doc.id;
  mostrando = 'recibo';
  ir('/doc/' + doc.id, true);
}

// ---------- Ações ----------

const acoes = {
  ...telasDoPro.acoes,
  novo() { rascunho = rascunhoNovo(); ir('/novo/cliente'); },
  'novo-recibo'() { rascunho = { ...rascunhoNovo(), soRecibo: true, validadeDias: 0 }; ir('/novo/cliente'); },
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
  'enviar-link': enviaLink,
  async 'copiar-link'() {
    const { link } = await db.um('documentos', app.dataset.doc);
    recado(await copia(link.url) ? 'Link copiado.' : link.url);
  },
  async 'desativar-link'() {
    if (!confirm('Desativar o link? O cliente não consegue mais abrir, aprovar nem pagar por ele.')) return;
    await nuvem.mudaAtivo(app.dataset.doc, false);
    await desenhaTela();
    recado('Link desativado.');
  },
  async 'ativar-link'() { await nuvem.mudaAtivo(app.dataset.doc, true); await desenhaTela(); recado('Link ativado.'); },
  async 'apagar-link'() {
    if (!confirm('Apagar o link? Ele para de abrir de vez. O orçamento continua nos seus documentos.')) return;
    await nuvem.apagaDoServidor(app.dataset.doc);
    await desenhaTela();
    recado('Link apagado.');
  },
  async 'recibo-visto'() { await db.muda('documentos', app.dataset.doc, (d) => ({ ...d, reciboSemValor: null })); await desenhaTela(); },
  async aprovado() {
    await db.muda('documentos', app.dataset.doc, (d) => (d.situacao !== 'orcamento' ? null : {
      ...d, situacao: 'aprovado', aprovadoEm: new Date().toISOString(), ...(alterado(d) ? {} : nuvem.comPendencia(d, { op: 'aprovado' })),
    }));
    await desenhaTela();
    void atualiza(true);
  },
  async pago() {
    const id = app.dataset.doc;
    if ((await db.um('documentos', id)).situacao === 'pago') return;
    const quando = new Date().toISOString();
    const numeroRecibo = await db.proximoNumero('REC');
    await db.muda('documentos', id, (d) => {
      if (d.situacao === 'pago') return null;
      const novo = { ...d, situacao: 'pago', situacaoAntesDoPago: d.situacao, pagoEm: quando, aprovadoEm: d.aprovadoEm || quando, numeroRecibo, reciboCodigo: null };
      return { ...novo, ...nuvem.comPendencia(novo, nuvem.pendenciaDePago(novo)) };
    });
    evento('pago');
    mostrando = 'recibo';
    recemGerado = null;
    await desenhaTela();
    recado('Recibo pronto.');
    scrollTo(0, 0);
    void atualiza(true);
  },
  // O número do recibo desfeito não volta: se o documento for pago de novo, sai um número novo.
  async 'desfaz-pago'() {
    const doc = await db.um('documentos', app.dataset.doc);
    if (doc.situacao !== 'pago') return;
    const recibo = codigoDoRecibo(doc);
    const online = doc.link?.online ? ' O dinheiro não volta por aqui: a devolução é feita no app da InfinitePay.' : '';
    if (!confirm(`Desmarcar como pago? O recibo ${recibo} deixa de existir.${online}`)) return;
    const novo = await db.muda('documentos', doc.id, (d) => (codigoDoRecibo(d) !== recibo ? null : {
      ...d, ...semPagamento(d), ...nuvem.comPendencia(d, { op: 'desfazer', corpo: { recibo } }),
    }));
    await desenhaTela();
    if (novo) recado('Voltou a ser ' + (novo.situacao === 'aprovado' ? 'aprovado.' : 'orçamento.'));
    scrollTo(0, 0);
    void atualiza(true);
  },
  async duplicar() {
    const doc = await db.um('documentos', app.dataset.doc);
    rascunho = {
      cliente: { id: doc.clienteId, ...doc.cliente }, itens: doc.itens.map((i) => ({ ...i })),
      desconto: doc.desconto, validadeDias: doc.validadeDias, prazo: doc.prazo,
      formaPagamento: doc.formaPagamento, observacao: doc.observacao, soRecibo: doc.soRecibo,
    };
    ir('/novo/itens');
  },
  async editar() {
    await acoes.duplicar();
    rascunho.id = app.dataset.doc;
  },
  async apagar() {
    const doc = await db.um('documentos', app.dataset.doc);
    const doLink = doc.link ? ' O link para de abrir.' : '';
    const daConta = await nuvem.temConta() ? ' Ele some de todos os seus aparelhos.' : '';
    if (!confirm(`Apagar ${codigoDoDocumento(doc)} de ${doc.cliente.nome}?${doLink}${daConta}`)) return;
    await nuvem.anotaApagado(doc);
    await db.apaga('documentos', doc.id);
    ir('/', true);
  },
  async exporta() {
    const dados = await db.exporta();
    const nome = 'orcamento-e-recibo-' + new Date().toISOString().slice(0, 10) + '.json';
    baixa(new File([JSON.stringify(dados)], nome, { type: 'application/json' }));
  },
};

const falhou = (erro) => {
  if (!(erro instanceof nuvem.ErroDoServidor)) console.error(erro);
  recado(erro instanceof nuvem.ErroDoServidor ? erro.message : 'Não deu certo. Tente de novo.');
};

let ocupado = false;
app.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-acao]');
  if (!el || ocupado) return;
  ocupado = true;
  try { if (await acoes[el.dataset.acao]?.(el) === true) await desenhaTela(); }
  catch (erro) { falhou(erro); }
  finally { ocupado = false; }
  void salvaNaConta();
});

async function enviaFormulario(f) {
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
  } else await telasDoPro.envia(f);
}

app.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (ocupado) return;
  ocupado = true;
  const botao = ev.target.querySelector('[type=submit]');
  botao.disabled = true;
  try { await enviaFormulario(ev.target); }
  catch (erro) { falhou(erro); }
  finally { ocupado = false; botao.disabled = false; }
  void salvaNaConta();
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
  if (el.id === 'importa-arquivo' && el.files[0]) {
    try {
      const copia = JSON.parse(await el.files[0].text());
      if (!confirm('Importar este arquivo? Ele pode trazer dados da empresa, chave Pix e acesso a links. Só importe um arquivo que você mesmo exportou.')) { el.value = ''; return; }
      const n = await db.importa(copia);
      await nuvem.carrega();
      recado(n === 1 ? '1 documento importado.' : n + ' documentos importados.');
      desenhaTela();
      void atualiza(true);
    } catch (erro) {
      recado(erro instanceof SyntaxError ? 'Este arquivo não é um backup do Orçamento e recibo.' : erro.message);
    }
    el.value = '';
  } else await telasDoPro.mudou(el).catch(falhou);
});

// ---------- Rotas ----------

async function desenhaTela() {
  const rota = location.hash.replace(/^#/, '') || '/';
  delete app.dataset.doc;
  if (!rota.startsWith('/doc/')) recemGerado = null;
  if (rota !== '/') apresentacao.hidden = true;
  if (rota === '/novo/cliente') await telaCliente();
  else if (rota === '/novo/recibo') { acoes['novo-recibo'](); location.replace('#/novo/cliente'); }
  else if (rota === '/novo/itens') telaItens();
  else if (rota === '/novo/dados') await telaDadosNoPasso();
  else if (rota.startsWith('/comecar/')) comecaCom(rota.slice(9));
  else if (rota === '/dados') await telaDados();
  else if (rota === '/entrar') telasDoPro.telaEntrar('/');
  else if (rota === '/pro/entrar') telasDoPro.telaEntrar('/pro');
  else if (rota === '/pro') await telasDoPro.telaPro();
  else if (rota === '/pro/pagamento') await telasDoPro.telaProPagamento();
  else if (rota === '/aparencia') await telasDoPro.telaAparencia();
  else if (rota.startsWith('/doc/')) await telaDocumento(rota.slice(5));
  else await telaInicio();
  document.documentElement.classList.remove('usa'); // daqui em diante quem esconde a apresentação é o `hidden`
}

// As páginas de cada serviço abrem o app com os itens comuns já escritos.
function comecaCom(servico) {
  const itens = Object.hasOwn(SERVICOS, servico) ? SERVICOS[servico] : null;
  rascunho = rascunhoNovo();
  if (itens) { rascunho.itens = itens.map((descricao) => ({ ...itemVazio(), descricao })); rascunho.modelo = servico; }
  ir('/novo/cliente', true);
}

// ---------- Situação dos links ----------

// Busca a situação ao abrir, ao voltar para a frente e ao voltar para a lista. Nunca interrompe quem está escrevendo.
let ultimaBusca = 0;
let tentaDeNovo = 0;
async function atualiza(agora = false) {
  if (document.hidden || (!agora && Date.now() - ultimaBusca < 10000)) return;
  ultimaBusca = Date.now();
  clearTimeout(tentaDeNovo);
  const salvo = () => Promise.all([db.config('semSalvar'), db.config('desligado')]).then(String);
  const antes = await salvo();
  let mudou = false;
  try { mudou = await nuvem.sincroniza(); }
  catch { // sem internet: fica a última situação conhecida
    if (await nuvem.temConta()) tentaDeNovo = setTimeout(() => void atualiza(true), 60000);
  }
  const rota = location.hash.replace(/^#/, '') || '/';
  mudou ||= antes !== (await salvo());
  if (mudou && !ocupado && (rota === '/' || rota.startsWith('/doc/'))) await desenhaTela();
}

// Depois de qualquer ação: se algo mudou aqui, vai logo para a conta.
async function salvaNaConta() {
  if (await nuvem.temConta() && await nuvem.quantoFalta()) await atualiza(true);
}

addEventListener('hashchange', async () => { await desenhaTela(); scrollTo(0, 0); await atualiza(); });
addEventListener('visibilitychange', () => atualiza());
addEventListener('online', () => atualiza(true));
addEventListener('appinstalled', () => evento('instalou'));

await nuvem.carrega();
await desenhaTela();
void atualiza(true);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
