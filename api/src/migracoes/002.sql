-- Cópia dos documentos, clientes e dados de quem entrou com e-mail. Uma linha por registro; `corpo` nulo = apagado.
-- `seq` vem da mesma fila dos orçamentos e serve de versão do registro. `em` é a hora da mudança, em milissegundos.
CREATE TABLE copias (
  empresa_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK (tipo IN ('doc', 'cliente', 'dados')),
  registro TEXT NOT NULL,
  seq INTEGER NOT NULL,
  em INTEGER NOT NULL,
  tamanho INTEGER NOT NULL,
  corpo TEXT,
  PRIMARY KEY (empresa_id, tipo, registro)
);
CREATE INDEX copias_seq ON copias(empresa_id, seq);
