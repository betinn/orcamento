// Dados no aparelho (IndexedDB). O formato já é o que uma sincronização futura usaria:
// ids estáveis, criadoEm e atualizadoEm em todo registro.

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

export async function apaga(nome, id) { await espera((await loja(nome, 'readwrite')).delete(id)); }

export async function config(chave, padrao = null) {
  const r = await espera((await loja('config')).get(chave));
  return r ? r.valor : padrao;
}

export async function guardaConfig(chave, valor) {
  await espera((await loja('config', 'readwrite')).put({ chave, valor, atualizadoEm: agora() }));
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

export async function exporta() {
  const cfg = await todos('config');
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
  let entraram = 0;
  for (const nome of ['documentos', 'clientes']) {
    for (const r of backup[nome] || []) {
      if (!r || !r.id) continue;
      const atual = atuais[nome].get(r.id);
      if (atual && String(atual.atualizadoEm) >= String(r.atualizadoEm)) continue;
      t.objectStore(nome).put(r);
      if (nome === 'documentos') entraram++;
    }
  }
  for (const r of backup.config || []) {
    if (!r || !r.chave) continue;
    const atual = atuais.config.get(r.chave);
    if (r.chave === 'contadores') {
      const junto = { ...(atual?.valor || {}) };
      for (const [tipo, n] of Object.entries(r.valor || {})) junto[tipo] = Math.max(junto[tipo] || 0, Number(n) || 0);
      t.objectStore('config').put({ chave: 'contadores', valor: junto, atualizadoEm: agora() });
    } else if (!atual || String(atual.atualizadoEm) < String(r.atualizadoEm)) {
      t.objectStore('config').put(r);
    }
  }
  await new Promise((ok, erro) => { t.oncomplete = ok; t.onerror = () => erro(t.error); });
  return entraram;
}
