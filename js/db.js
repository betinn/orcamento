// Dados no aparelho (IndexedDB): documentos, clientes e configurações. Tudo funciona sem internet.
// Chaves de config: dados (da empresa), contadores, acesso (segredo deste aparelho no servidor), conta e logo (última
// resposta do servidor), sinc (até onde já recebeu), apagar (pedidos de apagar que ainda não chegaram ao servidor).
// Com e-mail, a cópia na conta usa: copiado (resumo e versão de cada registro salvo), copiaSeq (até onde já recebeu),
// apagados (documentos apagados aqui, a avisar), restaurar (documentos que vieram de um arquivo importado), semSalvar
// (por que ainda há mudança só aqui) e desligado (o servidor não reconhece mais este aparelho).

const NOME = 'orcamento';
const VERSAO = 1;
export const FORMATO_DO_BACKUP = 1;

let aberto;

function abre() {
  aberto ??= new Promise((ok, erro) => {
    const pedido = indexedDB.open(NOME, VERSAO);
    pedido.onupgradeneeded = () => {
      const db = pedido.result;
      if (!db.objectStoreNames.contains('documentos')) db.createObjectStore('documentos', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('clientes')) db.createObjectStore('clientes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('config')) db.createObjectStore('config', { keyPath: 'chave' });
    };
    pedido.onsuccess = () => ok(pedido.result);
    pedido.onerror = () => erro(pedido.error);
  });
  return aberto;
}

const espera = (pedido) => new Promise((ok, erro) => {
  pedido.onsuccess = () => ok(pedido.result);
  pedido.onerror = () => erro(pedido.error);
});

async function loja(nome, modo = 'readonly') {
  return (await abre()).transaction(nome, modo).objectStore(nome);
}

export const novoId = () => (crypto.randomUUID ? crypto.randomUUID()
  : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12));

const agora = () => new Date().toISOString();

export async function todos(nome) { return espera((await loja(nome)).getAll()); }
export async function um(nome, id) { return espera((await loja(nome)).get(id)); }

export async function salva(nome, registro) {
  const quando = agora();
  const completo = { ...registro, id: registro.id || novoId(), criadoEm: registro.criadoEm || quando, atualizadoEm: quando };
  await espera((await loja(nome, 'readwrite')).put(completo));
  return completo;
}

// Lê e grava numa transação só: a sincronização e a pessoa podem mexer no mesmo documento ao mesmo tempo.
// `fn` recebe o registro (ou undefined) e devolve o novo, ou null para não mudar nada.
export async function muda(nome, id, fn) {
  const t = (await abre()).transaction(nome, 'readwrite');
  const s = t.objectStore(nome);
  return new Promise((ok, erro) => {
    let novo = null;
    let falha = null;
    const pedido = s.get(id);
    pedido.onsuccess = () => {
      try {
        novo = fn(pedido.result);
        if (!novo) return;
        const quando = agora();
        novo = { ...novo, id, criadoEm: novo.criadoEm || quando, atualizadoEm: quando };
        s.put(novo);
      } catch (e) { falha = e; t.abort(); }
    };
    t.oncomplete = () => ok(novo);
    t.onabort = t.onerror = () => erro(falha || t.error);
  });
}

// Como `muda`, para o que vem do servidor: não mexe nas datas, porque ninguém editou nada aqui. `false` apaga.
export async function troca(nome, id, fn) {
  const t = (await abre()).transaction(nome, 'readwrite');
  const s = t.objectStore(nome);
  return new Promise((ok, erro) => {
    let novo = null;
    let falha = null;
    const pedido = s.get(id);
    pedido.onsuccess = () => {
      try {
        novo = fn(pedido.result);
        if (novo === false) s.delete(id);
        else if (novo) {
          const criadoEm = novo.criadoEm || agora();
          novo = { ...novo, id, criadoEm, atualizadoEm: novo.atualizadoEm || criadoEm };
          s.put(novo);
        }
      } catch (e) { falha = e; t.abort(); }
    };
    t.oncomplete = () => ok(novo || null);
    t.onabort = t.onerror = () => erro(falha || t.error);
  });
}

export async function mudaConfig(chave, fn) {
  const t = (await abre()).transaction('config', 'readwrite');
  const s = t.objectStore('config');
  return new Promise((ok, erro) => {
    let valor;
    const pedido = s.get(chave);
    pedido.onsuccess = () => {
      valor = fn(pedido.result?.valor);
      s.put({ chave, valor, atualizadoEm: agora() });
    };
    t.oncomplete = () => ok(valor);
    t.onabort = t.onerror = () => erro(t.error);
  });
}

export async function apaga(nome, id) { await espera((await loja(nome, 'readwrite')).delete(id)); }

export async function config(chave, padrao = null) {
  const r = await espera((await loja('config')).get(chave));
  return r ? r.valor : padrao;
}

export async function guardaConfig(chave, valor, quando = agora()) {
  await espera((await loja('config', 'readwrite')).put({ chave, valor, atualizadoEm: quando }));
}

// Numeração por tipo. O contador só sobe, então um número nunca volta, mesmo depois de apagar.
export async function proximoNumero(tipo) {
  const db = await abre();
  return new Promise((ok, erro) => {
    const t = db.transaction('config', 'readwrite');
    const s = t.objectStore('config');
    let n;
    const pedido = s.get('contadores');
    pedido.onsuccess = () => {
      const valor = pedido.result?.valor || {};
      n = (valor[tipo] || 0) + 1;
      s.put({ chave: 'contadores', valor: { ...valor, [tipo]: n }, atualizadoEm: agora() });
    };
    t.oncomplete = () => ok(n);
    t.onerror = () => erro(t.error);
  });
}

// Só valem neste aparelho, neste momento: não vão no backup nem entram por ele.
const SO_DAQUI = [
  'sinc', 'apagar', 'juntar', 'compra', 'avisos', 'planos', 'recadoDaConta', 'copiado', 'copiaSeq', 'apagados', 'restaurar', 'semSalvar', 'desligado',
];

// O arquivo pode ter sido mexido: número tem de ser número, e o link tem de ser deste site.
export function documentoValido(d, site) {
  if (!d || typeof d.id !== 'string' || !/^[\w-]{1,64}$/.test(d.id) || typeof d.cliente?.nome !== 'string' || !Array.isArray(d.itens)) return null;
  const inteiro = (n) => (Number.isSafeInteger(n) ? n : null);
  const url = d.link?.url;
  const bom = typeof url === 'string' && url.startsWith(site + '/o/') && /^[A-Za-z0-9_-]+$/.test(url.slice(site.length + 3));
  return { ...d, numero: inteiro(d.numero), numeroRecibo: inteiro(d.numeroRecibo), link: bom ? d.link : null, pendencias: bom ? d.pendencias || null : null };
}

export async function exporta() {
  const cfg = (await todos('config')).filter((r) => !SO_DAQUI.includes(r.chave));
  return {
    app: 'orcamento.rascunhos.app',
    formato: FORMATO_DO_BACKUP,
    exportadoEm: agora(),
    documentos: await todos('documentos'),
    clientes: await todos('clientes'),
    config: cfg,
  };
}

// Junta o backup com o que já existe: em cada registro vale o mais recente; os contadores ficam com o maior.
// O acesso ao servidor nunca é trocado: se este aparelho já tem o seu, o do backup fica em `juntar`, para o servidor
// reunir os links dos dois.
export async function importa(backup) {
  if (!backup || backup.app !== 'orcamento.rascunhos.app' || !Array.isArray(backup.documentos)) {
    throw new Error('Este arquivo não é um backup do Orçamento e recibo.');
  }
  const db = await abre();
  const atuais = {
    documentos: new Map((await todos('documentos')).map((r) => [r.id, r])),
    clientes: new Map((await todos('clientes')).map((r) => [r.id, r])),
    config: new Map((await todos('config')).map((r) => [r.chave, r])),
  };
  const t = db.transaction(['documentos', 'clientes', 'config'], 'readwrite');
  const entraram = [];
  for (const nome of ['documentos', 'clientes']) {
    for (const lido of backup[nome] || []) {
      const r = nome === 'documentos' ? documentoValido(lido, location.origin) : lido;
      if (!r || !r.id) continue;
      const atual = atuais[nome].get(r.id);
      if (atual && String(atual.atualizadoEm) >= String(r.atualizadoEm)) continue;
      t.objectStore(nome).put(r);
      if (nome === 'documentos') entraram.push(r.id);
    }
  }
  for (const r of backup.config || []) {
    if (!r || !r.chave || SO_DAQUI.includes(r.chave)) continue;
    const atual = atuais.config.get(r.chave);
    if (['acesso', 'conta', 'logo'].includes(r.chave) && atuais.config.has('acesso')) {
      if (r.chave === 'acesso' && r.valor?.segredo && r.valor.segredo !== atuais.config.get('acesso').valor?.segredo) {
        t.objectStore('config').put({ chave: 'juntar', valor: r.valor.segredo, atualizadoEm: agora() });
      }
    } else if (r.chave === 'contadores') {
      const junto = { ...(atual?.valor || {}) };
      for (const [tipo, n] of Object.entries(r.valor || {})) junto[tipo] = Math.max(junto[tipo] || 0, Number(n) || 0);
      t.objectStore('config').put({ chave: 'contadores', valor: junto, atualizadoEm: agora() });
    } else if (!atual || String(atual.atualizadoEm) < String(r.atualizadoEm)) {
      t.objectStore('config').put(r);
    }
  }
  // O que entrou por arquivo volta para a conta, mesmo que já tenha sido apagado nela.
  t.objectStore('config').put({ chave: 'restaurar', valor: [...new Set([...(atuais.config.get('restaurar')?.valor || []), ...entraram])], atualizadoEm: agora() });
  const apagados = Object.entries(atuais.config.get('apagados')?.valor || {}).filter(([id]) => !entraram.includes(id));
  t.objectStore('config').put({ chave: 'apagados', valor: Object.fromEntries(apagados), atualizadoEm: agora() });
  t.objectStore('config').delete('sinc'); // na próxima sincronização, recebe tudo de novo
  await new Promise((ok, erro) => { t.oncomplete = ok; t.onerror = () => erro(t.error); });
  return entraram.length;
}
