// Telas do Pro, da entrada por e-mail, da aparência e do pagamento online da empresa.

import * as db from './db.js';
import * as nuvem from './nuvem.js';
import { brl, dataBR } from './formato.js';
import { desenha } from './documento.js';
import { MODELOS, aparenciaAtual, pro } from './plano.js';
import { MARCA, corDaImagem } from './cores.js';
import { app, e, ir, recado } from './tela.js';

let entrada = null;      // { email, pedido, depois } enquanto o código não chega
let logoNova = null;     // null = não mexeu; '' = tirou; data URL = nova

const DIA = 86400000;

export const usoDosLinks = (conta) => `${Math.min(conta.linksNoMes, conta.linksGratis)} de ${conta.linksGratis} links usados este mês`;

// ---------- Avisos no início ----------

const TEXTOS = {
  menor: (a) => `Chegou um pagamento de ${brl(a.valor)} no ${a.rotulo}, menor que o cobrado (${brl(a.cobrado)}). Ele não deu baixa.`,
  segundo: (a) => `O ${a.rotulo} já estava pago e recebeu mais ${brl(a.valor)}. Se for engano, devolva pelo app da InfinitePay.`,
  versao_antiga: (a) => `O cliente pagou ${brl(a.valor)} por uma versão antiga do ${a.rotulo}. A versão atual continua sem baixa.`,
  apagado: (a) => `Chegou um pagamento de ${brl(a.valor)} do ${a.rotulo}, que você apagou.`,
  desativado: (a) => `O ${a.rotulo} foi pago com o link desativado: ${brl(a.valor)}. A baixa foi feita.`,
  vencido: (a) => `O ${a.rotulo} foi pago depois de vencido: ${brl(a.valor)}. A baixa foi feita.`,
};

const textoDoAviso = (a) => (a.de === 'pro' && a.tipo === 'segundo'
  ? `Chegou outro pagamento de ${brl(a.valor)} pela mesma compra do Pro. Ele não somou tempo. Escreva para contato@rascunhos.app para receber de volta.`
  : a.de === 'pro' ? `Chegou um pagamento de ${brl(a.valor)} pelo Pro, menor que o preço (${brl(a.cobrado)}). O Pro não foi liberado.`
  : (TEXTOS[a.tipo] || TEXTOS.menor)(a));

export async function avisosDoInicio() {
  const conta = await db.config('conta');
  const lista = ((await db.config('avisos')) || []).map((a) => `
    <div class="aviso atencao"><p>${e(textoDoAviso(a))}</p>
      <button class="botao-texto" data-acao="aviso-visto" data-id="${a.id}">Entendi</button></div>`);
  const outra = await db.config('recadoDaConta');
  if (outra) lista.push(`<div class="aviso"><p>${e(outra)}</p><button class="botao-texto" data-acao="recado-visto">Entendi</button></div>`);
  const falta = conta?.proAte ? conta.proAte - Date.now() : 0;
  if (falta > 0 && falta < 7 * DIA) {
    lista.push(`<div class="aviso"><p>Seu Pro vence em ${dataBR(conta.proAte)}. Não há renovação automática.</p><a class="botao-texto" href="#/pro">Renovar</a></div>`);
  } else if (conta?.proAte && falta <= 0 && (await db.config('fimDoProVisto')) !== conta.proAte) {
    lista.push(`<div class="aviso"><p>Seu Pro venceu em ${dataBR(conta.proAte)}. Nada foi apagado.</p>
      <a class="botao-texto" href="#/pro">Renovar</a> <button class="botao-texto" data-acao="fim-do-pro-visto">Entendi</button></div>`);
  }
  return lista.join('');
}

// Onde os documentos estão salvos. Aparece sempre na lista: quem não entrou com e-mail precisa saber que só há uma cópia.
export async function ondeFicam() {
  const email = (await db.config('conta'))?.email;
  if (!email) {
    return `<div class="aviso"><p>Seus documentos estão salvos só neste aparelho. Entre com e-mail, grátis, para salvar tudo e ver em qualquer aparelho.</p>
      <a class="botao-texto" href="#/entrar">Entrar com e-mail</a></div>`;
  }
  if (await db.config('desligado')) {
    return `<div class="aviso atencao"><p>Este aparelho saiu da conta ${e(email)}. O que você fizer agora fica salvo só aqui.</p>
      <a class="botao-texto" href="#/entrar">Entrar de novo</a></div>`;
  }
  const falta = await db.config('semSalvar');
  if (falta) return `<div class="aviso atencao"><p>${e(falta)}</p></div>`;
  return (await db.config('avisoDaConta')) ? '' : `
    <div class="aviso"><p>Todos os seus orçamentos, recibos, clientes e dados ficam salvos na conta ${e(email)}. Entre com este e-mail para ver em outro aparelho.</p>
      <button class="botao-texto" data-acao="conta-vista">Entendi</button></div>`;
}

// ---------- Blocos de "Seus dados" ----------

async function blocoDaConta(conta) {
  if (!conta?.email) {
    return `<p class="nota">Seus documentos estão salvos só neste aparelho. Com e-mail, tudo fica salvo na sua conta e aparece em qualquer aparelho. É grátis.</p>
      <div class="acoes"><a class="botao secundario" href="#/entrar">Entrar com e-mail</a></div>`;
  }
  if (await db.config('desligado')) {
    return `<p class="nota">Este aparelho saiu da conta ${e(conta.email)}. O que você fizer agora fica salvo só aqui.</p>
      <div class="acoes"><a class="botao secundario" href="#/entrar">Entrar de novo</a></div>
      <div class="miudas"><button class="botao-texto" data-acao="sem-conta">Usar sem conta</button></div>`;
  }
  const falta = await nuvem.quantoFalta();
  return `<p class="nota">Entrou como ${e(conta.email)}. ${falta
    ? falta === 1 ? 'Falta salvar 1 mudança na conta.' : `Falta salvar ${falta} mudanças na conta.`
    : 'Tudo salvo na conta.'}</p>
    <div class="miudas"><button class="botao-texto" data-acao="sair">Sair</button>
      <button class="botao-texto" data-acao="sair-dos-outros">Sair dos outros aparelhos</button></div>`;
}

export async function blocosDeDados() {
  const conta = await db.config('conta');
  return `
    <section class="bloco">
      <h2 class="titulo-secao">Conta</h2>
      ${await blocoDaConta(conta)}
    </section>
    <section class="bloco">
      <h2 class="titulo-secao">Receber pela InfinitePay</h2>
      <form id="f-tag" novalidate>
        <p class="nota">O cliente aprova pelo link e paga com Pix ou cartão. O dinheiro cai direto na sua conta InfinitePay, e o recibo sai sozinho.</p>
        <label class="campo">InfiniteTag <span class="opcional">opcional</span>
          <span class="com-prefixo esquerda"><span>$</span><input name="tag" value="${e(conta?.tag || '')}" autocomplete="off" autocapitalize="none" spellcheck="false"></span>
        </label>
        <details class="opcoes" id="passos-tag">
          <summary>Como ligar na InfinitePay</summary>
          <ol>
            <li>No app InfinitePay, toque em <strong>Vendas</strong> e depois em <strong>Checkout</strong>.</li>
            <li>Na aba <strong>Configurações</strong>, toque em <strong>Habilitar Checkout Integrado</strong>.</li>
            <li>Copie a sua InfiniteTag e escreva aqui, sem o $.</li>
          </ol>
        </details>
        <p class="nota">Confira letra por letra: o pagamento vai para a conta dona da tag.</p>
        <div class="acoes"><button class="botao secundario" type="submit">Salvar InfiniteTag</button></div>
      </form>
    </section>
    <section class="bloco">
      <h2 class="titulo-secao">Plano</h2>
      <ul class="lista">
        <li><a class="doc" href="#/pro"><span class="doc-quem"><strong>${pro() ? 'Pro' : 'Grátis'}</strong>
          <small>${pro() ? 'Até ' + dataBR(conta.proAte) : conta ? e(usoDosLinks(conta)) : 'Orçamento e recibo sem limite'}</small></span>
          <span class="doc-quanto"><span class="selo">${pro() ? 'Renovar' : 'Ver o Pro'}</span></span></a></li>
        <li><a class="doc" href="#/aparencia"><span class="doc-quem"><strong>Logo, cor e modelo</strong><small>Como o documento sai</small></span>
          ${pro() ? '' : '<span class="doc-quanto"><span class="selo">Pro</span></span>'}</a></li>
      </ul>
    </section>`;
}

export const blocoDeApagar = async () => ((await nuvem.temAcesso())
  ? '<div class="miudas"><button class="botao-texto perigo" data-acao="apagar-do-servidor">Apagar tudo do servidor</button></div>' : '');

// ---------- Entrar com e-mail ----------

export function telaEntrar(depois = '/dados') {
  if (entrada?.pedido) {
    app.innerHTML = `
      <form id="f-codigo" novalidate>
        <h1>Código</h1>
        <p class="para-quem">Enviado para ${e(entrada.email)}. Vale por 10 minutos.</p>
        <label class="campo">Código de 6 números
          <input name="codigo" class="codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required>
        </label>
        <div class="acoes"><button class="botao primario" type="submit">Entrar</button>
          <button class="botao-texto" type="button" data-acao="outro-email">Usar outro e-mail</button></div>
      </form>`;
    app.querySelector('input').focus();
    return;
  }
  app.innerHTML = `
    <a class="voltar" href="#/dados">Seus dados</a>
    <form id="f-email" data-depois="${e(depois)}" novalidate>
      <h1>Entrar com e-mail</h1>
      <p class="para-quem">Sem senha: você recebe um código. Seus orçamentos, recibos, clientes e dados ficam salvos na sua conta.</p>
      <label class="campo">E-mail
        <input name="email" type="email" value="${e(entrada?.email || '')}" autocomplete="email" required>
      </label>
      <div class="acoes"><button class="botao primario" type="submit">Receber código</button></div>
      <p class="nota">Ao entrar, você concorda com os <a href="/termos.html">termos</a> e a <a href="/privacidade.html">privacidade</a>.</p>
    </form>`;
}

// ---------- Pro ----------

export async function telaPro() {
  const conta = await db.config('conta');
  let planos = await db.config('planos');
  const desenhaPro = () => {
    const ativo = pro();
    const preco = (p, nome, detalhe, primario) => `
      <button class="botao ${primario ? 'primario' : 'secundario'} plano" data-acao="assinar" data-plano="${p}">
        <span>${nome}</span><strong>${brl(planos[p])}</strong>${detalhe ? `<small>${detalhe}</small>` : ''}</button>`;
    const porMes = planos ? 'sai ' + brl(Math.round(planos.anual / 12)) + ' por mês' : '';
    let compra;
    if (!planos) compra = '<p class="nota">Conecte à internet para ver o preço.</p>';
    else if (!planos.compra || (!conta?.email && !planos.email)) compra = '<p class="nota">A assinatura está indisponível agora.</p>';
    else if (conta?.email) {
      compra = `
        <div class="acoes planos">${preco('anual', ativo ? 'Somar 1 ano' : '1 ano', porMes, true)}${preco('mensal', ativo ? 'Somar 1 mês' : '1 mês', '', false)}</div>
        <p class="nota">Pix ou cartão, pela InfinitePay. O Pro fica no e-mail ${e(conta.email)}.</p>`;
    } else {
      compra = `
        <p class="precos"><strong>${brl(planos.mensal)}</strong> por mês ou <strong>${brl(planos.anual)}</strong> por ano</p>
        <div class="acoes"><a class="botao primario" href="#/pro/entrar">Assinar com e-mail</a></div>`;
    }
    app.innerHTML = `
      <a class="voltar" href="#/dados">Seus dados</a>
      <h1>Pro</h1>
      <p class="para-quem">${ativo ? 'Ativo até ' + dataBR(conta.proAte) + '.' : 'O documento com a cara da sua empresa.'}</p>
      <ul class="vantagens">
        <li>Links sem limite${planos ? ` (no grátis são ${Number(planos.linksGratis)} por mês)` : ''}</li>
        <li>Sua logo e a cor da sua empresa</li>
        <li>3 modelos de documento</li>
        <li>Sem a linha “feito em orcamento.rascunhos.app”</li>
      </ul>
      ${compra}
      <p class="destaque-nota"><strong>Não renova sozinho.</strong> Avisamos antes de vencer. ${ativo ? 'O tempo comprado agora soma ao que resta.' : 'Se não renovar, você volta ao grátis e nada é apagado.'}</p>
      <p class="nota">Você tem 7 dias para desistir e receber o dinheiro de volta. <a href="/termos.html">Termos</a></p>
      ${ativo ? '<div class="acoes"><a class="botao secundario" href="#/aparencia">Logo, cor e modelo</a></div>' : ''}`;
  };
  desenhaPro();
  try {
    planos = await nuvem.planos();
    await db.guardaConfig('planos', planos);
    if (location.hash === '#/pro') desenhaPro();
  } catch { /* fica o último preço visto, ou o aviso de conexão */ }
}

// Volta do pagamento: o Pro liga quando a InfinitePay confirmar.
export async function telaProPagamento() {
  const antes = (await db.config('compra'))?.antes || 0;
  const mostra = (titulo, texto, botao) => {
    app.innerHTML = `<div class="centro"><h1>${titulo}</h1><p class="para-quem">${e(texto)}</p>
      <div class="acoes">${botao}</div></div>`;
  };
  mostra('Confirmando o pagamento', 'Leva alguns segundos.', '');
  app.firstElementChild.insertAdjacentHTML('afterbegin', '<div class="gira" aria-hidden="true"></div>');
  for (let i = 0; i < 40 && location.hash === '#/pro/pagamento'; i++) {
    await nuvem.sincroniza().catch(() => {});
    const conta = await db.config('conta');
    if ((conta?.proAte || 0) > antes && pro()) {
      await db.guardaConfig('compra', null);
      if (location.hash === '#/pro/pagamento') {
        mostra('Pro ativo', `Até ${dataBR(conta.proAte)}.`, '<a class="botao primario" href="#/aparencia">Escolher logo e cor</a><a class="botao-texto" href="#/">Ir para o início</a>');
      }
      return;
    }
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  if (location.hash === '#/pro/pagamento') {
    mostra('Pagamento em conferência', 'Se você já pagou, não pague de novo. O Pro liga sozinho e avisamos por e-mail.', '<a class="botao secundario" href="#/">Ir para o início</a>');
  }
}

// ---------- Aparência ----------

const EXEMPLO = {
  numero: 1, criadoEm: new Date().toISOString(), situacao: 'orcamento', cliente: { nome: 'Nome do cliente', telefone: '' },
  itens: [{ descricao: 'Serviço de exemplo', quantidade: 1, valor: 25000 }], desconto: 0, validadeDias: 15,
};

async function escolhida() {
  const f = document.getElementById('f-aparencia');
  const atual = aparenciaAtual();
  return { pro: true, logo: logoNova ?? (atual.logo || ''), cor: f.cor.value, modelo: f.modelo.value };
}

async function previa() {
  const docs = (await db.todos('documentos')).filter((d) => !d.soRecibo).sort((a, b) => b.numero - a.numero);
  if (!document.getElementById('f-aparencia')) return;
  const canvas = await desenha(docs[0] || EXEMPLO, await db.config('dados'), { aparencia: await escolhida() });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Prévia do documento');
  document.getElementById('folha')?.replaceChildren(canvas);
}

export async function telaAparencia() {
  if (!pro()) return ir('/pro', true);
  logoNova = null;
  const a = aparenciaAtual();
  app.innerHTML = `
    <a class="voltar" href="#/dados">Seus dados</a>
    <form id="f-aparencia" novalidate>
      <h1>Logo, cor e modelo</h1>
      <p class="para-quem">Valem para os próximos documentos e links.</p>
      <div class="campo">Logo
        <div class="logo-linha">
          <img id="logo-previa" alt="Sua logo" ${a.logo ? `src="${e(a.logo)}"` : 'hidden'}>
          <label class="botao secundario pequeno">Escolher imagem<input type="file" id="logo-arquivo" accept="image/*" class="escondido"></label>
          <button type="button" class="botao-texto" data-acao="tira-logo" id="logo-tirar"${a.logo ? '' : ' hidden'}>Tirar</button>
        </div>
      </div>
      <label class="campo">Cor<input type="color" name="cor" value="${e(a.cor)}"></label>
      <fieldset class="campo modelos"><legend>Modelo</legend>
        <div class="alterna">${MODELOS.map(([v, n]) => `<label><input type="radio" name="modelo" value="${v}"${v === a.modelo ? ' checked' : ''}><span>${n}</span></label>`).join('')}</div>
      </fieldset>
      <div class="folha" id="folha"></div>
      <div class="acoes"><button class="botao primario" type="submit">Salvar</button></div>
    </form>`;
  await previa();
}

// Diminui a imagem até caber no que o servidor aceita, e sugere a cor.
async function leLogo(arquivo) {
  const imagem = await createImageBitmap(arquivo).catch(() => null);
  if (!imagem) return null;
  for (let lado = 400; lado >= 100; lado -= 100) {
    const escala = Math.min(1, lado / Math.max(imagem.width, imagem.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(imagem.width * escala));
    c.height = Math.max(1, Math.round(imagem.height * escala));
    const ctx = c.getContext('2d');
    ctx.drawImage(imagem, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/png');
    if (url.length < 380000) return { url, cor: corDaImagem(ctx.getImageData(0, 0, c.width, c.height).data) };
  }
  return null;
}

// ---------- Ações ----------

export const acoes = {
  async 'aviso-visto'(el) { await nuvem.avisoVisto(Number(el.dataset.id)).catch(() => {}); el.closest('.aviso').remove(); },
  async 'recado-visto'(el) { await db.guardaConfig('recadoDaConta', null); el.closest('.aviso').remove(); },
  async 'fim-do-pro-visto'(el) { await db.guardaConfig('fimDoProVisto', (await db.config('conta')).proAte); el.closest('.aviso').remove(); },
  'outro-email'() { entrada.pedido = null; telaEntrar(entrada.depois); },
  async assinar(el) {
    el.disabled = true;
    try { location.href = await nuvem.compra(el.dataset.plano); } catch (erro) { el.disabled = false; throw erro; }
  },
  async sair() {
    await nuvem.sincroniza().catch(() => {});
    const falta = await nuvem.quantoFalta();
    if (!confirm(`Sair da conta neste aparelho? Os documentos continuam salvos na conta e saem daqui. Para ver de novo, entre com o mesmo e-mail.${falta ? ' O que ainda não foi salvo na conta continua só neste aparelho.' : ''}`)) return;
    await nuvem.sai();
    recado('Você saiu da conta.');
    return true;
  },
  async 'sem-conta'() {
    if (!confirm('Usar sem conta? Os documentos deste aparelho ficam aqui, sem os links.')) return;
    await nuvem.esquece();
    return true;
  },
  async 'conta-vista'(el) { await db.guardaConfig('avisoDaConta', true); el.closest('.aviso').remove(); },
  async 'sair-dos-outros'() {
    if (!confirm('Sair da conta em todos os outros aparelhos?')) return;
    await nuvem.saiDosOutros();
    recado('Os outros aparelhos saíram da conta.');
  },
  async 'apagar-do-servidor'() {
    const ativo = pro() ? ' O tempo do Pro que resta também se perde.' : '';
    if (!confirm(`Apagar do servidor a sua conta, com todos os documentos e links? Os links param de abrir e isso não tem volta.${ativo} Os documentos deste aparelho ficam.`)) return;
    await nuvem.apagaTudo();
    recado('Tudo apagado do servidor.');
    return true;
  },
  'tira-logo'() {
    logoNova = '';
    document.getElementById('logo-previa').hidden = true;
    document.getElementById('logo-tirar').hidden = true;
    return previa();
  },
};

export async function envia(f) {
  if (f.id === 'f-email') {
    const email = f.email.value.trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) { f.email.focus(); return recado('Confira o e-mail.'); }
    entrada = { email, depois: f.dataset.depois, pedido: (await nuvem.pedeCodigo(email)).pedido };
    telaEntrar();
  } else if (f.id === 'f-codigo') {
    const codigo = f.codigo.value.replace(/\D/g, '');
    if (codigo.length !== 6) { f.codigo.focus(); return recado('O código tem 6 números.'); }
    await nuvem.confirmaCodigo(entrada.pedido, codigo);
    const { depois } = entrada;
    entrada = null;
    recado('Pronto, você entrou.');
    ir(depois, true);
  } else if (f.id === 'f-tag') {
    const tag = f.tag.value.trim().replace(/^\$/, '');
    if (!tag && !(await nuvem.temAcesso())) return;
    try {
      const guardada = await nuvem.guardaTag(tag);
      f.tag.value = guardada || '';
      recado(guardada ? `InfiniteTag $${guardada} salva. Confira se ela é mesmo sua.` : 'InfiniteTag removida.');
    } catch (erro) {
      if (erro.codigo === 'checkout_desligado') document.getElementById('passos-tag').open = true;
      throw erro;
    }
  } else if (f.id === 'f-aparencia') {
    const { cor, modelo } = await escolhida();
    await nuvem.guardaAparencia({ logo: logoNova, cor: cor === MARCA ? '' : cor, modelo });
    recado('Salvo.');
    ir('/dados');
  } else return false;
  return true;
}

export async function mudou(el) {
  if (el.id === 'logo-arquivo' && el.files[0]) {
    const lida = await leLogo(el.files[0]);
    el.value = '';
    if (!lida) return recado('Não foi possível abrir esta imagem.');
    logoNova = lida.url;
    if (lida.cor) el.form.cor.value = lida.cor;
    const img = document.getElementById('logo-previa');
    img.src = lida.url; img.hidden = false;
    document.getElementById('logo-tirar').hidden = false;
  }
  if (el.form?.id === 'f-aparencia') await previa();
}
