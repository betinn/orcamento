// Conversa com o servidor. Só é usado para link, pagamento e Pro: o resto do app nunca espera por aqui.

import * as db from './db.js';
import { CAMPOS_DO_EMISSOR, alterado, aplica, codigoDoRecibo, conteudoDe, impressao, precisaDoConteudo } from './situacao.js';
import { usaConta } from './plano.js';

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

async function recebeSegredo(segredo) {
  await db.guardaConfig('acesso', { segredo });
  await db.guardaConfig('sinc', { seq: 0 });
}

// Na primeira vez, o servidor cria a empresa e devolve o segredo deste aparelho. Não há cadastro.
export async function garanteAcesso() {
  if (await temAcesso()) {
    try { await sincroniza(); return; } catch (erro) { if (erro.codigo !== 'sem_acesso') throw erro; }
    await esquece(); // a conta não existe mais, ou este aparelho foi desligado dela
  }
  await recebeSegredo((await chama('POST', 'empresa')).segredo);
}

// Tira deste aparelho a ligação com o servidor. Os documentos ficam.
async function esquece() {
  for (const doc of await db.todos('documentos')) {
    if (doc.link || doc.pendencias) await db.muda('documentos', doc.id, (d) => d && { ...d, link: null, pendencias: null });
  }
  for (const chave of ['acesso', 'conta', 'logo', 'sinc', 'apagar', 'avisos', 'compra', 'juntar']) await db.guardaConfig(chave, null);
  await carrega();
}

export const planos = () => chama('GET', 'planos');
export const pedeCodigo = (email) => chama('POST', 'entrar/codigo', { email });

export async function confirmaCodigo(pedido, codigo) {
  const acesso = await db.config('acesso');
  const r = await chama('POST', 'entrar/confirmar', { pedido, codigo }, acesso?.segredo && 'Bearer ' + acesso.segredo);
  if (r.segredo) {
    if (acesso?.segredo) await esquece(); // estava em outra conta, que continua como estava
    await recebeSegredo(r.segredo);
  } else {
    await db.guardaConfig('sinc', { seq: 0 });
  }
  await guardaConta(r.conta);
  await sincroniza().catch(() => {});
}

export async function sai() { await meu('POST', 'sair'); await esquece(); }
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
  return db.muda('documentos', resumo.docId, (d) => aplica(d, resumo, conteudo));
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
  await db.muda('documentos', id, (d) => d && { ...d, link: null, pendencias: null });
}

// O documento foi apagado aqui. Sem internet, o pedido fica guardado.
export async function apagaDepois(id) {
  await db.mudaConfig('apagar', (l) => [...(l || []), id]);
  sincroniza().catch(() => {});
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
          await db.muda('documentos', id, (d) => d && { ...d, link: null, pendencias: null });
          break;
        }
      }
      await db.muda('documentos', id, (d) => {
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
    for (const id of r.apagados) await db.muda('documentos', id, (d) => (d?.link ? { ...d, link: null, pendencias: null } : null));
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

let emAndamento = null;

// Envia o que ficou pendente e recebe a situação. Devolve se algo mudou.
export function sincroniza() {
  emAndamento ??= (async () => {
    if (!(await temAcesso())) return false;
    await enviaPendencias();
    return recebe();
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
