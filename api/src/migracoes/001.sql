-- Instantes em segundos desde 1970 (UTC). Dinheiro em centavos.
CREATE TABLE meta (chave TEXT PRIMARY KEY, valor INTEGER NOT NULL) WITHOUT ROWID;
INSERT INTO meta VALUES ('seq', 0);

CREATE TABLE logos (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  tipo TEXT NOT NULL,
  dados BLOB NOT NULL
);

CREATE TABLE empresas (
  id INTEGER PRIMARY KEY,
  criado_em INTEGER NOT NULL,
  visto_em INTEGER NOT NULL,
  email TEXT UNIQUE,
  pro_ate INTEGER,
  tag TEXT,
  logo_id INTEGER REFERENCES logos(id),
  cor TEXT,
  modelo TEXT NOT NULL DEFAULT 'classico',
  orc_max INTEGER NOT NULL DEFAULT 0,
  rec_max INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX empresas_logo ON empresas(logo_id);
CREATE INDEX empresas_pro ON empresas(pro_ate);

CREATE TABLE aparelhos (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  segredo_hash TEXT NOT NULL UNIQUE,
  criado_em INTEGER NOT NULL
);
CREATE INDEX aparelhos_empresa ON aparelhos(empresa_id);

-- Um registro por link novo. Fica mesmo depois de apagar o orçamento: é o que conta no limite do mês.
CREATE TABLE usos (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  criado_em INTEGER NOT NULL
);
CREATE INDEX usos_empresa ON usos(empresa_id, criado_em);

CREATE TABLE orcamentos (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  codigo TEXT NOT NULL UNIQUE,
  versao INTEGER NOT NULL,
  ativo INTEGER NOT NULL DEFAULT 1,
  aberto_em INTEGER,
  pago_em INTEGER,
  pago_forma TEXT,
  pago_online INTEGER NOT NULL DEFAULT 0,
  recibo TEXT,
  criado_em INTEGER NOT NULL,
  atualizado_em INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  UNIQUE (empresa_id, doc_id)
);
CREATE INDEX orcamentos_seq ON orcamentos(empresa_id, seq);
CREATE INDEX orcamentos_recibo ON orcamentos(recibo);

-- Cada versão guarda o conteúdo e a aparência do jeito que foi enviada.
CREATE TABLE versoes (
  id INTEGER PRIMARY KEY,
  orcamento_id INTEGER NOT NULL REFERENCES orcamentos(id) ON DELETE CASCADE,
  versao INTEGER NOT NULL,
  conteudo TEXT NOT NULL,
  total INTEGER NOT NULL,
  vence_em INTEGER,
  publicado_em INTEGER NOT NULL,
  aprovado_em INTEGER,
  aprovado_por TEXT,
  pro INTEGER NOT NULL DEFAULT 0,
  logo_id INTEGER REFERENCES logos(id),
  cor TEXT,
  modelo TEXT NOT NULL DEFAULT 'classico',
  UNIQUE (orcamento_id, versao)
);
CREATE INDEX versoes_logo ON versoes(logo_id);

CREATE TABLE apagados (
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  em INTEGER NOT NULL,
  PRIMARY KEY (empresa_id, doc_id)
) WITHOUT ROWID;

-- A cobrança sobrevive ao orçamento apagado, porque o link da InfinitePay não se cancela.
CREATE TABLE cobrancas (
  id INTEGER PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('orcamento', 'pro')),
  empresa_id INTEGER REFERENCES empresas(id) ON DELETE SET NULL,
  orcamento_id INTEGER REFERENCES orcamentos(id) ON DELETE SET NULL,
  versao INTEGER,
  rotulo TEXT NOT NULL,
  plano TEXT,
  order_nsu TEXT NOT NULL UNIQUE,
  tag TEXT NOT NULL,
  valor INTEGER NOT NULL,
  url TEXT NOT NULL,
  criado_em INTEGER NOT NULL,
  encerrada INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX cobrancas_orcamento ON cobrancas(orcamento_id);
CREATE INDEX cobrancas_empresa ON cobrancas(empresa_id);

-- Pedidos de conferência: nascem do aviso ou do retorno do navegador e só valem depois do payment_check.
CREATE TABLE conferencias (
  id INTEGER PRIMARY KEY,
  cobranca_id INTEGER NOT NULL REFERENCES cobrancas(id) ON DELETE CASCADE,
  transaction_nsu TEXT NOT NULL,
  slug TEXT NOT NULL,
  situacao TEXT NOT NULL DEFAULT 'pendente',
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_em INTEGER NOT NULL,
  ultima_em INTEGER NOT NULL DEFAULT 0,
  criado_em INTEGER NOT NULL,
  UNIQUE (cobranca_id, transaction_nsu, slug)
);
CREATE INDEX conferencias_fila ON conferencias(situacao, proxima_em);

CREATE TABLE pagamentos (
  id INTEGER PRIMARY KEY,
  cobranca_id INTEGER NOT NULL REFERENCES cobrancas(id) ON DELETE CASCADE,
  chave TEXT NOT NULL,
  transaction_nsu TEXT NOT NULL,
  valor INTEGER NOT NULL,
  valor_pago INTEGER NOT NULL,
  parcelas INTEGER NOT NULL,
  metodo TEXT NOT NULL,
  aviso TEXT,
  visto INTEGER NOT NULL DEFAULT 0,
  em INTEGER NOT NULL,
  UNIQUE (cobranca_id, chave)
);

CREATE TABLE codigos (
  pedido_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  hash TEXT NOT NULL,
  criado_em INTEGER NOT NULL,
  vence_em INTEGER NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE emails (
  id INTEGER PRIMARY KEY,
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL,
  referencia INTEGER NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_em INTEGER NOT NULL,
  resolvido INTEGER NOT NULL DEFAULT 0,
  UNIQUE (empresa_id, tipo, referencia)
);
CREATE TABLE envios (dia INTEGER PRIMARY KEY, quantos INTEGER NOT NULL);
