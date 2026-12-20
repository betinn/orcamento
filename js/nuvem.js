// Conversa com o servidor: link, pagamento, Pro e a cópia na conta de quem entrou com e-mail. Criar e editar documentos
// nunca espera por aqui.

import * as db from './db.js';
import { CAMPOS_DO_EMISSOR, alterado, aplica, codigoDoRecibo, conteudoDe, impressao, precisaDoConteudo } from './situacao.js';
import { usaConta } from './plano.js';
import { chaveDe, corpoDe, recebeCliente, recebeDocumento, resumoDe } from './copia.js';

export class ErroDoServidor extends Error {
  constructor(codigo, mensagem, status = 0) {
    super(mensagem);
    this.codigo = codigo;
    this.status = status;
  }
}

export async function chama(metodo, caminho, corpo, autorizacao) {
  const cabecalhos = {};
  if (autorizacao) cabecalhos.Authorization = autorizacao;
  if (corpo !== undefined) cabecalhos['Content-Type'] = 'application/json';
  let resposta, dados;
  try {
    resposta = await fetch('/api/' + caminho, {
      method: metodo, headers: cabecalhos, body: corpo === undefined ? undefined : JSON.stringify(corpo),
      cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(25000),
    });
    dados = await resposta.json().catch(() => null);
  } catch {
    throw new ErroDoServidor('sem_internet', 'Sem internet agora. Tente de novo quando a conexão voltar.');
  }
  if (!resposta.ok || !dados) {
    throw new ErroDoServidor(dados?.erro || 'fora_do_ar', dados?.mensagem || 'O servidor não respondeu. Tente de novo em instantes.', resposta.status);
  }
  return dados;
}

// Passageiro: vale tentar de novo depois. O resto é uma recusa do servidor.
const passageiro = (erro) => !(erro instanceof ErroDoServidor) || erro.status === 0 || erro.status === 429 || erro.status >= 500;

const meu = async (metodo, caminho, corpo) => {
  const acesso = await db.config('acesso');
  if (!acesso?.segredo) throw new ErroDoServidor('sem_acesso', 'Este aparelho ainda não está ligado ao servidor.', 401);
  return chama(metodo, caminho, corpo, 'Bearer ' + acesso.segredo);
};

export const temAcesso = async () => !!(await db.config('acesso'))?.segredo;

// ---------- Conta ----------

async function carrega() {
  usaConta(await db.config('conta'), await db.config('logo'));
}

async function guardaConta(conta) {
  await db.guardaConfig('conta', conta);
  const logo = await db.config('logo');
  const hash = conta.aparencia?.logoHash || null;
  if (hash !== (logo?.hash || null)) {
    const url = hash ? (await meu('GET', 'aparencia')).logo || '' : '';
    await db.guardaConfig('logo', { url, hash });
  }
  await carrega();
}

// Entrou (de novo) numa conta: compara tudo com ela outra vez. Num aparelho que chega agora, os dados da empresa que já
// estão na conta valem mais que os daqui.
async function recomecaCopia(mesmaConta = false) {
  await db.guardaConfig('copiado', mesmaConta ? { [chaveDe('dados', 'dados')]: { h: '', v: 0 } } : {});
  await db.guardaConfig('copiaSeq', 0);
  await db.guardaConfig('sinc', { seq: 0 });
  await db.guardaConfig('desligado', null);
}

async function recebeSegredo(segredo, mesmaConta = false) {
  await db.guardaConfig('acesso', { segredo });
  await recomecaCopia(mesmaConta);
}

// Na primeira vez, o servidor cria a empresa e devolve o segredo deste aparelho. Não há cadastro.
export async function garanteAcesso() {
  if (await temAcesso()) {
    try { await sincroniza(); return; } catch (erro) {
      if (erro.codigo !== 'sem_acesso') throw erro;
      if (await db.config('desligado')) throw new ErroDoServidor('sem_acesso', 'Este aparelho saiu da conta. Entre com o e-mail de novo, em Seus dados.', 401);
    }
    await esquece(); // a conta não existe mais, ou este aparelho foi desligado dela
  }
  await recebeSegredo((await chama('POST', 'empresa')).segredo);
}

// Tira deste aparelho a ligação com o servidor. Os documentos ficam.
export async function esquece() {
  for (const doc of await db.todos('documentos')) {
    if (doc.link || doc.pendencias) await db.troca('documentos', doc.id, (d) => d && { ...d, link: null, pendencias: null });
  }
  for (const chave of ['acesso', 'conta', 'logo', 'sinc', 'apagar', 'avisos', 'compra', 'juntar', 'copiado', 'copiaSeq', 'apagados', 'restaurar', 'semSalvar', 'desligado']) await db.guardaConfig(chave, null);
  await carrega();
}

// Ao sair, os documentos que estão salvos na conta saem do aparelho. O que não chegou à conta fica.
async function tiraOsSalvos() {
  const copiado = (await db.config('copiado')) || {};
  for (const [tipo, loja] of Object.entries(LOJAS)) {
    for (const { id } of await db.todos(loja)) {
      await db.troca(loja, id, (r) => (r && resumoDe(corpoDe(tipo, r)) === copiado[chaveDe(tipo, id)]?.h ? false : null));
    }
  }
  for (const chave of ['dados', 'dadosPedidos', 'contadores', 'avisoDaConta']) await db.guardaConfig(chave, null);
}

export const planos = () => chama('GET', 'planos');
export const pedeCodigo = (email) => chama('POST', 'entrar/codigo', { email });

export async function confirmaCodigo(pedido, codigo) {
  const acesso = await db.config('acesso');
  const r = await chama('POST', 'entrar/confirmar', { pedido, codigo }, acesso?.segredo && 'Bearer ' + acesso.segredo);
  if (r.segredo) {
    const antes = (await db.config('conta'))?.email;
    const mesmaConta = !!antes && antes === r.conta.email;
    if (acesso?.segredo && !mesmaConta) {
      if (antes) await tiraOsSalvos(); // os documentos da outra conta não entram nesta
      await esquece();
    }
    await recebeSegredo(r.segredo, mesmaConta);
  } else {
    await recomecaCopia();
  }
  await guardaConta(r.conta);
  await sincroniza().catch(() => {});
}

export async function sai() {
  await sincroniza().catch(() => {});
  await meu('POST', 'sair');
  await tiraOsSalvos();
  await esquece();
}
export const saiDosOutros = () => meu('POST', 'sair-dos-outros');
export async function apagaTudo() { await meu('DELETE', 'empresa'); await esquece(); }

export async function guardaTag(tag) {
  await garanteAcesso();
  const r = await meu('PUT', 'tag', { tag });
  await db.mudaConfig('conta', (c) => ({ ...c, tag: r.tag }));
  await carrega();
  return r.tag;
}

export async function guardaAparencia(aparencia) {
  const r = await meu('PUT', 'aparencia', aparencia);
  if (aparencia.logo !== null) await db.guardaConfig('logo', { url: aparencia.logo, hash: r.conta.aparencia.logoHash });
  await guardaConta(r.conta);
}

// ---------- Orçamentos ----------

async function guarda(resumo, conteudo) {
  return db.troca('documentos', resumo.docId, (d) => aplica(d, resumo, conteudo));
}

// Publica (ou publica de novo) e devolve o documento com o link.
export async function publica(id, { renova = false } = {}) {
  await garanteAcesso();
  let doc = await db.um('documentos', id);
  if (renova) doc = await db.muda('documentos', id, (d) => ({ ...d, emitidoEm: new Date().toISOString() }));
  const conteudo = conteudoDe(doc, await db.config('dados'));
  const aprovadoAqui = doc.situacao === 'aprovado' && (!doc.link || alterado(doc));
  let resumo = await meu('PUT', 'orcamentos/' + id, conteudo);
  if (aprovadoAqui) resumo = await meu('POST', `orcamentos/${id}/aprovado`);
  await guarda(resumo, conteudo);
  return db.um('documentos', id);
}

export async function mudaAtivo(id, ativo) {
  await guarda(await meu('POST', `orcamentos/${id}/ativo`, { ativo }));
}

export async function apagaDoServidor(id) {
  await meu('DELETE', 'orcamentos/' + id);
  await db.troca('documentos', id, (d) => d && { ...d, link: null, pendencias: null });
}

// O documento vai ser apagado aqui. O pedido fica guardado até o servidor receber.
export async function anotaApagado(doc) {
  if (doc.link) await db.mudaConfig('apagar', (l) => [...(l || []), doc.id]);
  if (await temConta()) await db.mudaConfig('apagados', (m) => ({ ...m, [doc.id]: Date.now() }));
}

// Mudança feita no aparelho num documento com link: grava a pendência e tenta enviar.
// Se o documento mudou depois do último envio, a baixa leva o conteúdo junto: ela é do que está na tela.
export const comPendencia = (doc, pendencia) => (doc.link
  ? { pendencias: [...(doc.pendencias || []), pendencia.op === 'pago' && alterado(doc) ? { ...pendencia, comConteudo: true } : pendencia] }
  : {});

export const pendenciaDePago = (doc) => ({ op: 'pago', corpo: { recibo: codigoDoRecibo(doc), pagoEm: doc.pagoEm, forma: doc.formaPaga || doc.formaPagamento || '' } });

async function enviaPendencias() {
  const juntar = await db.config('juntar');
  if (juntar) {
    try { await meu('POST', 'juntar', { segredo: juntar }); }
    catch (erro) {
      if (passageiro(erro)) throw erro;
      if (erro.codigo === 'outra_conta') await db.guardaConfig('recadoDaConta', erro.message);
    }
    await db.guardaConfig('juntar', null);
    await db.guardaConfig('sinc', { seq: 0 });
  }
  for (const id of (await db.config('apagar')) || []) {
    await meu('DELETE', 'orcamentos/' + id);
    await db.mudaConfig('apagar', (l) => (l || []).filter((x) => x !== id));
  }
  for (const { id, pendencias } of await db.todos('documentos')) {
    for (const p of pendencias || []) {
      let resumo = null;
      try {
        const corpo = p.comConteudo ? { ...p.corpo, conteudo: conteudoDe(await db.um('documentos', id), await db.config('dados')) } : p.corpo;
        resumo = await meu('POST', `orcamentos/${id}/${p.op}`, corpo);
      }
      catch (erro) {
        if (passageiro(erro) || erro.codigo === 'sem_acesso') throw erro;
        if (p.op === 'pago') {
          // O servidor não aceitou a baixa. O recibo daqui não pode ser desfeito por ele: o documento fica, sem o link.
          await db.troca('documentos', id, (d) => d && { ...d, link: null, pendencias: null });
          break;
        }
      }
      await db.troca('documentos', id, (d) => {
        if (!d) return null;
        const resto = (d.pendencias || []).slice(1);
        const sem = { ...d, pendencias: resto.length ? resto : null };
        return (resumo && aplica(sem, resumo)) || sem;
      });
    }
  }
}

async function recebe() {
  let mudou = false;
  for (let mais = true; mais;) {
    const desde = (await db.config('sinc'))?.seq || 0;
    const contadores = (await db.config('contadores')) || {};
    const r = await meu('POST', 'sincronizar', { desde, contadores: { ORC: contadores.ORC || 0, REC: contadores.REC || 0 } });
    await db.mudaConfig('contadores', (c) => ({
      ...c, ORC: Math.max(c?.ORC || 0, r.contadores.ORC), REC: Math.max(c?.REC || 0, r.contadores.REC),
    }));
    // Apagado em outro aparelho: aqui some só o link, nunca o documento.
    for (const id of r.apagados) await db.troca('documentos', id, (d) => (d?.link ? { ...d, link: null, pendencias: null } : null));
    let maisNovo = null;
    const aApagar = (await db.config('apagar')) || [];
    for (const resumo of r.orcamentos) {
      if (aApagar.includes(resumo.docId)) continue;
      const doc = await db.um('documentos', resumo.docId);
      let conteudo = null;
      if (precisaDoConteudo(doc, resumo)) {
        try { conteudo = (await meu('GET', 'orcamentos/' + resumo.docId)).conteudo; }
        catch (erro) { if (erro.codigo === 'nao_publicado') continue; throw erro; }
        if (!maisNovo || conteudo.numero > maisNovo.numero) maisNovo = conteudo;
      }
      await guarda(resumo, conteudo);
    }
    if (maisNovo && !(await db.config('dados'))) {
      await db.guardaConfig('dados', Object.fromEntries(CAMPOS_DO_EMISSOR.map((c) => [c, maisNovo.empresa[c]])));
      await db.guardaConfig('dadosPedidos', true);
    }
    const avisos = (await db.config('avisos')) || [];
    const antiga = JSON.stringify([await db.config('conta'), avisos]);
    mudou ||= r.orcamentos.length > 0 || r.apagados.length > 0 || antiga !== JSON.stringify([r.conta, r.avisos]);
    await db.guardaConfig('avisos', r.avisos);
    await guardaConta(r.conta);
    await db.guardaConfig('sinc', { seq: r.seq });
    mais = r.mais;
  }
  return mudou;
}

// ---------- Cópia na conta ----------

const LOJAS = { doc: 'documentos', cliente: 'clientes' };
const POR_PEDIDO = 100;
const PEDIDO_MAXIMO = 300 * 1024;
const REGISTRO_MAXIMO = 250 * 1024; // o servidor aceita um pouco mais
const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;

export const temConta = async () => !!(await db.config('conta'))?.email;

// Tudo o que vai para a conta, com o resumo do conteúdo de agora.
async function daqui() {
  const lista = [];
  const poe = (tipo, id, registro) => {
    const corpo = corpoDe(tipo, registro);
    lista.push({ chave: chaveDe(tipo, id), tipo, id, corpo, h: resumoDe(corpo), em: Date.parse(registro.atualizadoEm) || 0 });
  };
  for (const [tipo, loja] of Object.entries(LOJAS)) for (const r of await db.todos(loja)) poe(tipo, r.id, r);
  const dados = (await db.todos('config')).find((r) => r.chave === 'dados');
  if (dados?.valor) poe('dados', 'dados', { ...dados.valor, atualizadoEm: dados.atualizadoEm });
  return lista;
}

// Quantas mudanças ainda não chegaram à conta.
export async function quantoFalta() {
  const copiado = (await db.config('copiado')) || {};
  const apagados = Object.keys((await db.config('apagados')) || {}).length;
  return apagados + (await daqui()).filter((l) => l.h !== copiado[l.chave]?.h).length;
}

// Grava um registro que chegou da conta, se o daqui não tiver mudança própria. Devolve o resumo do que ficou, '' quando
// foi apagado, ou null quando nada foi gravado.
async function grava({ tipo, id, em, corpo }, esperado) {
  if (tipo === 'dados') {
    const atual = await db.config('dados');
    if (!corpo || (atual && resumoDe(corpoDe('dados', atual)) !== esperado)) return null;
    const novo = corpoDe('dados', corpo);
    await db.guardaConfig('dados', novo, new Date(em).toISOString());
    await db.guardaConfig('dadosPedidos', true);
    return resumoDe(novo);
  }
  if (!LOJAS[tipo]) return null;
  let resumo = null;
  await db.troca(LOJAS[tipo], id, (atual) => {
    const antes = atual && resumoDe(corpoDe(tipo, atual));
    if (atual && antes !== esperado) return null; // mudou aqui também: vai no próximo envio, e o servidor decide
    if (!corpo) { resumo = ''; return atual ? false : null; }
    const novo = tipo === 'doc' ? recebeDocumento(atual, id, corpo, em, location.origin) : recebeCliente(id, corpo, em);
    if (novo) resumo = resumoDe(corpoDe(tipo, { criadoEm: novo.atualizadoEm, ...novo }));
    else if (atual) resumo = antes;
    return novo && { ...novo, criadoEm: novo.criadoEm || novo.atualizadoEm };
  });
  return resumo;
}

// Manda o que mudou aqui e recebe o que mudou nos outros aparelhos. Devolve se algo mudou na tela.
async function copiaNaConta() {
  const jaFoi = new Set();
  let mudou = false;
  let grande = false;
  for (let mais = true; mais;) {
    const copiado = (await db.config('copiado')) || {};
    const apagados = (await db.config('apagados')) || {};
    const restaurar = new Set((await db.config('restaurar')) || []);
    const candidatos = Object.entries(apagados).map(([id, em]) => ({ chave: chaveDe('doc', id), tipo: 'doc', id, em }));
    candidatos.push(...(await daqui()).filter((l) => l.h !== copiado[l.chave]?.h && !Object.hasOwn(apagados, l.id)));

    const enviados = new Map();
    const mudancas = [];
    let tamanho = 0;
    let sobrou = false;
    for (const l of candidatos) {
      if (jaFoi.has(l.chave)) continue;
      const base = copiado[l.chave];
      const m = {
        tipo: l.tipo, id: l.id, base: base?.v || 0, em: l.tipo === 'dados' && !base ? 0 : l.em, corpo: l.corpo, restaura: l.tipo === 'doc' && restaurar.has(l.id),
      };
      const n = bytes(m);
      if (n > REGISTRO_MAXIMO) { grande = true; continue; }
      if (mudancas.length === POR_PEDIDO || tamanho + n > PEDIDO_MAXIMO) { sobrou = true; break; }
      tamanho += n;
      mudancas.push(m);
      enviados.set(l.chave, l);
      jaFoi.add(l.chave);
    }

    const r = await meu('POST', 'copia', { desde: (await db.config('copiaSeq')) || 0, mudancas });
    if (r.reinicia) jaFoi.clear();
    const novos = {};
    for (const a of r.aceitos) {
      const chave = chaveDe(a.tipo, a.id);
      const { h } = enviados.get(chave);
      novos[chave] = h ? { h, v: a.versao } : null;
    }
    const agoraApagados = (await db.config('apagados')) || {};
    for (const registro of r.registros) {
      const chave = chaveDe(registro.tipo, registro.id);
      const enviado = enviados.get(chave);
      if (!enviado && registro.tipo === 'doc' && Object.hasOwn(agoraApagados, registro.id)) continue;
      const h = await grava(registro, enviado ? enviado.h : copiado[chave]?.h);
      if (h === null) continue;
      novos[chave] = h ? { h, v: registro.versao } : null;
      mudou = true;
    }
    // O ponteiro é o último a ser gravado: se o app fechar no meio, recebe de novo.
    await db.mudaConfig('copiado', (c) => Object.fromEntries(Object.entries({ ...(r.reinicia ? {} : c), ...novos }).filter(([, v]) => v)));
    if (enviados.size) {
      await db.mudaConfig('apagados', (m) => Object.fromEntries(Object.entries(m || {}).filter(([id, em]) => enviados.get(chaveDe('doc', id))?.em !== em)));
      await db.mudaConfig('restaurar', (l) => (l || []).filter((id) => !enviados.has(chaveDe('doc', id))));
    }
    await db.guardaConfig('copiaSeq', r.seq);
    mais = r.mais || sobrou || r.reinicia;
  }
  if (grande) throw new ErroDoServidor('grande_demais', 'Um documento é grande demais e ficou só neste aparelho.', 413);
  return mudou;
}

async function umaVez() {
  if (!(await temAcesso())) return false;
  await enviaPendencias();
  if (!(await temConta())) return recebe();
  // Primeiro a cópia: num aparelho novo, o documento inteiro chega antes da situação do link.
  let mudou = false;
  let falha = null;
  try { mudou = await copiaNaConta(); } catch (erro) { if (passageiro(erro) || erro.codigo === 'sem_acesso') throw erro; falha = erro; }
  const situacao = await recebe();
  if (falha) throw falha;
  if (situacao && (await quantoFalta())) await copiaNaConta(); // a aprovação ou o pagamento que acabou de chegar
  return situacao || mudou;
}

// Guarda por que a conta está desatualizada, para a tela contar.
async function anotaFalha(erro) {
  if (!(await temConta())) return;
  if (erro?.codigo === 'sem_acesso') await db.guardaConfig('desligado', true);
  const texto = erro && (await quantoFalta())
    ? passageiro(erro) ? 'Há mudanças que ainda não foram salvas na sua conta. Elas vão sozinhas quando a conexão voltar.' : erro.message
    : null;
  if (texto !== (await db.config('semSalvar'))) await db.guardaConfig('semSalvar', texto);
}

let emAndamento = null;
let repete = false;

// Envia o que ficou pendente e recebe o que há de novo. Devolve se algo mudou. Chamada no meio de outra, garante mais uma
// volta: a mudança de agora pode não ter entrado na que está correndo.
export function sincroniza() {
  if (emAndamento) { repete = true; return emAndamento; }
  emAndamento = (async () => {
    let mudou = false;
    try {
      do { repete = false; mudou = (await umaVez()) || mudou; } while (repete);
      await anotaFalha(null);
    } catch (erro) { await anotaFalha(erro); throw erro; }
    return mudou;
  })().finally(() => { emAndamento = null; });
  return emAndamento;
}

export async function avisoVisto(id) {
  await db.mudaConfig('avisos', (l) => (l || []).filter((a) => a.id !== id));
  await meu('POST', `avisos/${id}/visto`);
}

export async function compra(plano) {
  const { url } = await meu('POST', 'pro/comprar', { plano });
  await db.guardaConfig('compra', { antes: (await db.config('conta'))?.proAte || 0 });
  return url;
}

export { alterado, carrega, impressao };
