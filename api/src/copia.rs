//! Cópia de tudo o que está no aparelho, para quem entrou com e-mail: documentos, clientes e os dados da empresa.
//! O servidor não interpreta o conteúdo. Ele guarda, numera as versões e decide qual mudança vale.

use std::collections::HashSet;

use rusqlite::{OptionalExtension, Transaction, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{App, Falha, Feito, HORA, banco, orcamentos, recusa};

const POR_PEDIDO: usize = 200;
const POR_RESPOSTA: i64 = 200;
const RESPOSTA_MAXIMA: usize = 1024 * 1024;
const REGISTRO_MAXIMO: usize = 256 * 1024;
/// Por conta. Um documento comum tem perto de 1 KB.
const CONTA_MAXIMA: i64 = 30 * 1024 * 1024;

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Copiar {
    desde: i64,
    mudancas: Vec<Mudanca>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Mudanca {
    tipo: String,
    id: String,
    /// Versão em que a mudança foi feita. Igual à do servidor: ninguém mexeu no meio do caminho.
    base: i64,
    em: i64,
    /// Veio de uma cópia importada: vale mesmo que o registro tenha sido apagado depois.
    restaura: bool,
    /// Ausente = apagado.
    corpo: Option<Value>,
}

impl Mudanca {
    fn valida(&self) -> bool {
        ["doc", "cliente", "dados"].contains(&self.tipo.as_str())
            && (1..=64).contains(&self.id.len())
            && self.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            && self.corpo.as_ref().is_none_or(Value::is_object)
    }
}

struct Guardado {
    seq: i64,
    em: i64,
    corpo: Option<String>,
}

fn guardado(t: &Transaction, empresa: i64, tipo: &str, id: &str) -> rusqlite::Result<Option<Guardado>> {
    t.prepare_cached("SELECT seq, em, corpo FROM copias WHERE empresa_id = ?1 AND tipo = ?2 AND registro = ?3")?
        .query_row(params![empresa, tipo, id], |r| {
            Ok(Guardado {
                seq: r.get(0)?,
                em: r.get(1)?,
                corpo: r.get(2)?,
            })
        })
        .optional()
}

fn registro(tipo: &str, id: &str, g: &Guardado) -> Value {
    let corpo: Value = g.corpo.as_deref().and_then(|c| serde_json::from_str(c).ok()).unwrap_or_default();
    json!({ "tipo": tipo, "id": id, "versao": g.seq, "em": g.em, "corpo": corpo })
}

/// Orçamento pago pelo cliente depois que a empresa mandou apagar: não some.
fn pago_depois(t: &Transaction, empresa: i64, doc: &str, em: i64) -> rusqlite::Result<bool> {
    t.query_row(
        "SELECT EXISTS (SELECT 1 FROM orcamentos WHERE empresa_id = ?1 AND doc_id = ?2 AND pago_em * 1000 > ?3)",
        params![empresa, doc, em],
        |r| r.get(0),
    )
}

impl App {
    /// Recebe as mudanças do aparelho e devolve as que ele ainda não tem, numa transação só.
    pub(crate) fn copia(&self, empresa: i64, pedido: &Copiar) -> Feito {
        self.limita("copia", &empresa.to_string(), 1200, HORA)?;
        if pedido.mudancas.len() > POR_PEDIDO || !pedido.mudancas.iter().all(Mudanca::valida) {
            return recusa(400, "pedido_invalido", "Pedido inválido.");
        }
        let agora = self.agora();
        let mut c = self.db();
        let t = c.transaction()?;
        let email: Option<String> = t.query_row("SELECT email FROM empresas WHERE id = ?1", [empresa], |r| r.get(0))?;
        if email.is_none() {
            return recusa(409, "sem_email", "Entre com e-mail para salvar os documentos na sua conta.");
        }

        let mut aceitos = Vec::new();
        let mut registros = Vec::new();
        let mut respondidos = HashSet::new();
        for m in &pedido.mudancas {
            respondidos.insert((m.tipo.clone(), m.id.clone()));
            let aceito = self.guarda_mudanca(&t, empresa, m, agora)?;
            match guardado(&t, empresa, &m.tipo, &m.id)? {
                Some(g) if aceito => aceitos.push(json!({ "tipo": m.tipo, "id": m.id, "versao": g.seq })),
                Some(g) => registros.push(registro(&m.tipo, &m.id, &g)),
                None => {}
            }
        }
        let total: i64 = t.query_row(
            "SELECT COALESCE(SUM(tamanho), 0) FROM copias WHERE empresa_id = ?1",
            [empresa],
            |r| r.get(0),
        )?;
        if total > CONTA_MAXIMA && pedido.mudancas.iter().any(|m| m.corpo.is_some()) {
            return recusa(
                413,
                "conta_cheia",
                "A sua conta chegou ao limite de espaço. Escreva para contato@rascunhos.app.",
            );
        }

        let ultimo: i64 = t.query_row("SELECT valor FROM meta WHERE chave = 'seq'", [], |r| r.get(0))?;
        // Ponteiro à frente do banco: ele foi restaurado de uma cópia. O aparelho manda e recebe tudo de novo.
        let reinicia = pedido.desde > ultimo;
        let mut ate = if reinicia { 0 } else { pedido.desde };
        let (mut lidos, mut tamanho, mut mais) = (0, 0, false);
        {
            let mut s = t.prepare_cached(
                "SELECT tipo, registro, seq, em, corpo, tamanho FROM copias WHERE empresa_id = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3",
            )?;
            let mut linhas = s.query(params![empresa, ate, POR_RESPOSTA + 1])?;
            while let Some(r) = linhas.next()? {
                let n: i64 = r.get(5)?;
                if lidos == POR_RESPOSTA || (lidos > 0 && tamanho + n as usize > RESPOSTA_MAXIMA) {
                    mais = true;
                    break;
                }
                let (tipo, id): (String, String) = (r.get(0)?, r.get(1)?);
                let g = Guardado {
                    seq: r.get(2)?,
                    em: r.get(3)?,
                    corpo: r.get(4)?,
                };
                lidos += 1;
                ate = g.seq;
                // O que este pedido trouxe já está respondido acima.
                if !respondidos.contains(&(tipo.clone(), id.clone())) {
                    tamanho += n as usize;
                    registros.push(registro(&tipo, &id, &g));
                }
            }
        }
        if !mais {
            ate = ultimo;
        }
        t.commit()?;
        Ok(json!({ "aceitos": aceitos, "registros": registros, "seq": ate, "mais": mais, "reinicia": reinicia }))
    }

    /// Vale a mudança feita sobre a versão que está aqui. Se dois aparelhos mudaram o mesmo registro, vale a mais nova.
    fn guarda_mudanca(&self, t: &Transaction, empresa: i64, m: &Mudanca, agora: i64) -> Result<bool, Falha> {
        // Relógio adiantado não ganha de mudanças futuras.
        let em = m.em.clamp(0, agora * 1000);
        let corpo = m.corpo.as_ref().map(Value::to_string);
        if corpo.as_ref().is_some_and(|c| c.len() > REGISTRO_MAXIMO) {
            return recusa(413, "grande_demais", "Um documento é grande demais para ser salvo na conta.");
        }
        if let Some(g) = guardado(t, empresa, &m.tipo, &m.id)? {
            if g.corpo == corpo {
                return Ok(true);
            }
            if !(g.seq == m.base || em > g.em || (g.corpo.is_none() && m.restaura)) {
                return Ok(false);
            }
        }
        if corpo.is_none() && m.tipo == "doc" {
            if pago_depois(t, empresa, &m.id, em)? {
                return Ok(false);
            }
            let publicado: Option<i64> = t
                .query_row(
                    "SELECT id FROM orcamentos WHERE empresa_id = ?1 AND doc_id = ?2",
                    params![empresa, m.id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(id) = publicado {
                orcamentos::remove(t, empresa, id, &m.id, agora)?;
            }
        }
        let seq = banco::seq(t)?;
        t.execute(
            "INSERT OR REPLACE INTO copias (empresa_id, tipo, registro, seq, em, tamanho, corpo) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![empresa, m.tipo, m.id, seq, em, corpo.as_ref().map_or(0, String::len) as i64, corpo],
        )?;
        Ok(true)
    }
}
