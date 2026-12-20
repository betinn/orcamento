//! Publicação e situação dos orçamentos, do lado da empresa.

use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::conteudo::Conteudo;
use crate::{App, Falha, Feito, HORA, banco, ms, recusa, segredo, tempo};

/// Um orçamento publicado com a versão que vale agora.
pub(crate) struct Publicado {
    pub id: i64,
    pub empresa: i64,
    pub doc: String,
    pub codigo: String,
    pub versao: i64,
    pub ativo: bool,
    pub aberto_em: Option<i64>,
    pub pago_em: Option<i64>,
    pub pago_forma: Option<String>,
    pub pago_online: bool,
    pub recibo: Option<String>,
    pub seq: i64,
    pub conteudo: String,
    pub total: i64,
    pub vence_em: Option<i64>,
    pub aprovado_em: Option<i64>,
    pub aprovado_por: Option<String>,
    pub pro: bool,
    pub logo_id: Option<i64>,
    pub cor: Option<String>,
    pub modelo: String,
}

const COLUNAS: &str = "SELECT o.id, o.empresa_id, o.doc_id, o.codigo, o.versao, o.ativo, o.aberto_em, o.pago_em, o.pago_forma,
  o.pago_online, o.recibo, o.seq, v.conteudo, v.total, v.vence_em, v.aprovado_em, v.aprovado_por, v.pro, v.logo_id, v.cor, v.modelo
  FROM orcamentos o JOIN versoes v ON v.orcamento_id = o.id AND v.versao = o.versao";

fn le(r: &Row) -> rusqlite::Result<Publicado> {
    Ok(Publicado {
        id: r.get(0)?,
        empresa: r.get(1)?,
        doc: r.get(2)?,
        codigo: r.get(3)?,
        versao: r.get(4)?,
        ativo: r.get(5)?,
        aberto_em: r.get(6)?,
        pago_em: r.get(7)?,
        pago_forma: r.get(8)?,
        pago_online: r.get(9)?,
        recibo: r.get(10)?,
        seq: r.get(11)?,
        conteudo: r.get(12)?,
        total: r.get(13)?,
        vence_em: r.get(14)?,
        aprovado_em: r.get(15)?,
        aprovado_por: r.get(16)?,
        pro: r.get(17)?,
        logo_id: r.get(18)?,
        cor: r.get(19)?,
        modelo: r.get(20)?,
    })
}

impl Publicado {
    pub fn pelo_codigo(c: &Connection, codigo: &str) -> rusqlite::Result<Option<Publicado>> {
        c.prepare_cached(&format!("{COLUNAS} WHERE o.codigo = ?1"))?
            .query_row([codigo], le)
            .optional()
    }

    pub fn pelo_id(c: &Connection, id: i64) -> rusqlite::Result<Option<Publicado>> {
        c.prepare_cached(&format!("{COLUNAS} WHERE o.id = ?1"))?
            .query_row([id], le)
            .optional()
    }

    /// Sempre com a empresa no filtro: uma empresa nunca alcança o orçamento de outra.
    fn da_empresa(c: &Connection, empresa: i64, doc: &str) -> rusqlite::Result<Option<Publicado>> {
        c.prepare_cached(&format!("{COLUNAS} WHERE o.empresa_id = ?1 AND o.doc_id = ?2"))?
            .query_row(params![empresa, doc], le)
            .optional()
    }

    /// O que o app precisa para mostrar a situação.
    fn resumo(&self, site: &str) -> Value {
        json!({
            "docId": self.doc,
            "codigo": self.codigo,
            "url": format!("{site}/o/{}", self.codigo),
            "versao": self.versao,
            "ativo": self.ativo,
            "total": self.total,
            "venceEm": ms(self.vence_em),
            "abertoEm": ms(self.aberto_em),
            "aprovadoEm": ms(self.aprovado_em),
            "aprovadoPor": self.aprovado_por,
            "pago": self.pago(),
        })
    }

    pub fn pago(&self) -> Value {
        match (self.pago_em, &self.recibo) {
            (Some(em), Some(recibo)) => {
                json!({ "em": em * 1000, "recibo": recibo, "forma": self.pago_forma, "online": self.pago_online })
            }
            _ => Value::Null,
        }
    }
}

/// Marca a mudança, para o app receber na próxima sincronização.
pub(crate) fn toca(t: &Transaction, id: i64, agora: i64) -> rusqlite::Result<()> {
    let seq = banco::seq(t)?;
    t.execute("UPDATE orcamentos SET seq = ?2, atualizado_em = ?3 WHERE id = ?1", [id, seq, agora])?;
    Ok(())
}

/// Apaga o orçamento e todas as versões. As cobranças ficam, sem ligação com ele.
pub(crate) fn remove(t: &Transaction, empresa: i64, id: i64, doc: &str, agora: i64) -> rusqlite::Result<()> {
    t.execute("DELETE FROM orcamentos WHERE id = ?1", [id])?;
    let seq = banco::seq(t)?;
    t.execute(
        "INSERT OR REPLACE INTO apagados (empresa_id, doc_id, seq, em) VALUES (?1, ?2, ?3, ?4)",
        params![empresa, doc, seq, agora],
    )?;
    Ok(())
}

fn doc_valido(doc: &str) -> Result<(), Falha> {
    if (8..=64).contains(&doc.len()) && doc.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Ok(());
    }
    recusa(400, "pedido_invalido", "Orçamento inválido.")
}

/// Número do recibo dado pelo aparelho: "REC-0005".
fn recibo_do_aparelho(s: &str) -> Option<i64> {
    let n = s.strip_prefix("REC-")?;
    if !(4..=7).contains(&n.len()) || !n.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    n.parse().ok()
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Ativo {
    ativo: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Pago {
    recibo: String,
    pago_em: String,
    forma: String,
    /// O orçamento mudou depois do último envio: a baixa é do que está na tela da empresa.
    conteudo: Option<Conteudo>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Sincronizar {
    desde: i64,
    contadores: Contadores,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Contadores {
    #[serde(rename = "ORC")]
    orc: i64,
    #[serde(rename = "REC")]
    rec: i64,
}

/// Orçamentos por resposta na sincronização. O resto vem no pedido seguinte.
const POR_VEZ: usize = 300;

fn achado(c: &Connection, empresa: i64, doc: &str) -> Result<Publicado, Falha> {
    match Publicado::da_empresa(c, empresa, doc)? {
        Some(p) => Ok(p),
        None => recusa(404, "nao_publicado", "Este orçamento não está no servidor."),
    }
}

impl App {
    pub(crate) fn publica(&self, empresa: i64, doc: &str, conteudo: &Conteudo) -> Feito {
        doc_valido(doc)?;
        self.limita("publica", &empresa.to_string(), 120, HORA)?;
        if let Err(m) = conteudo.confere() {
            return recusa(422, "conteudo_invalido", m);
        }
        let mut c = self.db();
        let t = c.transaction()?;
        self.grava_versao(&t, empresa, doc, conteudo, false)?;
        let resumo = achado(&t, empresa, doc)?.resumo(&self.cfg.site);
        t.commit()?;
        Ok(resumo)
    }

    fn grava_versao(&self, t: &Transaction, empresa: i64, doc: &str, conteudo: &Conteudo, aceita_vencido: bool) -> Result<(), Falha> {
        let agora = self.agora();
        let texto = serde_json::to_string(conteudo).expect("conteúdo vira JSON");
        let pro = self.pro_ativo(t, empresa)?;
        // A aparência é a da empresa agora e vai junto com a versão: o link continua igual depois que o Pro vence.
        let (logo, cor, modelo): (Option<i64>, Option<String>, String) = if pro {
            t.query_row("SELECT logo_id, cor, modelo FROM empresas WHERE id = ?1", [empresa], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
        } else {
            (None, None, "classico".into())
        };

        let atual = Publicado::da_empresa(t, empresa, doc)?;
        let igual = atual.as_ref().is_some_and(|a| a.conteudo == texto);
        let vence_em = conteudo.vence_em();
        if !igual {
            if atual.as_ref().is_some_and(|a| a.pago_em.is_some()) {
                return recusa(409, "ja_pago", "Este orçamento já foi pago e não pode mudar.");
            }
            if !aceita_vencido && vence_em.is_some_and(|v| v < agora) {
                return recusa(422, "vencido", "A validade deste orçamento já passou.");
            }
        }

        let id = match atual {
            Some(a) if igual => {
                // Mesmo conteúdo: nada de versão nova. Só reativa e, se ninguém aprovou, atualiza a aparência.
                if a.aprovado_em.is_none() && (a.pro, a.logo_id, &a.cor, &a.modelo) != (pro, logo, &cor, &modelo) {
                    t.execute(
                        "UPDATE versoes SET pro = ?3, logo_id = ?4, cor = ?5, modelo = ?6 WHERE orcamento_id = ?1 AND versao = ?2",
                        params![a.id, a.versao, pro, logo, cor, modelo],
                    )?;
                }
                a.id
            }
            outro => {
                let (id, versao) = match outro {
                    Some(a) => {
                        // Versão trocada que não virou cobrança não serve para nada: some, e o banco não cresce sem fim.
                        t.execute(
                            "DELETE FROM versoes WHERE orcamento_id = ?1
                             AND NOT EXISTS (SELECT 1 FROM cobrancas c WHERE c.orcamento_id = ?1 AND c.versao = versoes.versao)",
                            [a.id],
                        )?;
                        t.execute(
                            "UPDATE orcamentos SET versao = ?2, aberto_em = NULL WHERE id = ?1",
                            [a.id, a.versao + 1],
                        )?;
                        (a.id, a.versao + 1)
                    }
                    None => {
                        if !pro && self.links_no_mes(t, empresa, agora)? >= self.cfg.links_gratis {
                            return recusa(
                                402,
                                "limite_do_mes",
                                format!("O plano grátis tem {} links por mês.", self.cfg.links_gratis),
                            );
                        }
                        t.execute("INSERT INTO usos (empresa_id, criado_em) VALUES (?1, ?2)", [empresa, agora])?;
                        t.execute("DELETE FROM apagados WHERE empresa_id = ?1 AND doc_id = ?2", params![empresa, doc])?;
                        t.execute(
                            "INSERT INTO orcamentos (empresa_id, doc_id, codigo, versao, criado_em, atualizado_em, seq)
                             VALUES (?1, ?2, ?3, 1, ?4, ?4, 0)",
                            params![empresa, doc, segredo::codigo_do_link(), agora],
                        )?;
                        (t.last_insert_rowid(), 1)
                    }
                };
                t.execute(
                    "INSERT INTO versoes (orcamento_id, versao, conteudo, total, vence_em, publicado_em, pro, logo_id, cor, modelo)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![id, versao, texto, conteudo.total(), vence_em, agora, pro, logo, cor, modelo],
                )?;
                id
            }
        };
        t.execute("UPDATE orcamentos SET ativo = 1 WHERE id = ?1", [id])?;
        t.execute(
            "UPDATE empresas SET orc_max = MAX(orc_max, ?2) WHERE id = ?1",
            [empresa, conteudo.numero],
        )?;
        toca(t, id, agora)?;
        Ok(())
    }

    pub(crate) fn le_publicado(&self, empresa: i64, doc: &str) -> Feito {
        let c = self.db();
        let p = achado(&c, empresa, doc)?;
        let mut v = p.resumo(&self.cfg.site);
        v["conteudo"] = serde_json::from_str(&p.conteudo).unwrap_or_default();
        Ok(v)
    }

    pub(crate) fn apaga_orcamento(&self, empresa: i64, doc: &str) -> Feito {
        let mut c = self.db();
        let t = c.transaction()?;
        if let Some(p) = Publicado::da_empresa(&t, empresa, doc)? {
            remove(&t, empresa, p.id, doc, self.agora())?;
        }
        t.commit()?;
        Ok(json!({ "ok": true }))
    }

    /// Faz uma mudança num orçamento da empresa e devolve a situação nova.
    fn muda(&self, empresa: i64, doc: &str, f: impl FnOnce(&Transaction, &Publicado) -> Result<(), Falha>) -> Feito {
        let mut c = self.db();
        let t = c.transaction()?;
        let p = achado(&t, empresa, doc)?;
        f(&t, &p)?;
        toca(&t, p.id, self.agora())?;
        let resumo = achado(&t, empresa, doc)?.resumo(&self.cfg.site);
        t.commit()?;
        Ok(resumo)
    }

    pub(crate) fn muda_ativo(&self, empresa: i64, doc: &str, corpo: &Ativo) -> Feito {
        self.muda(empresa, doc, |t, p| {
            t.execute("UPDATE orcamentos SET ativo = ?2 WHERE id = ?1", params![p.id, corpo.ativo])?;
            Ok(())
        })
    }

    /// A empresa marcou como aprovado por conta própria (o cliente disse sim por telefone).
    pub(crate) fn empresa_aprova(&self, empresa: i64, doc: &str) -> Feito {
        let agora = self.agora();
        self.muda(empresa, doc, |t, p| {
            t.execute(
                "UPDATE versoes SET aprovado_em = ?3 WHERE orcamento_id = ?1 AND versao = ?2 AND aprovado_em IS NULL",
                [p.id, p.versao, agora],
            )?;
            Ok(())
        })
    }

    /// Baixa manual. Quem chega primeiro ao servidor dá o número do recibo: se o pagamento online já entrou, o
    /// recibo dele continua valendo e o aparelho troca o seu.
    pub(crate) fn marca_pago(&self, empresa: i64, doc: &str, corpo: &Pago) -> Feito {
        let Some(numero) = recibo_do_aparelho(&corpo.recibo).filter(|_| corpo.forma.chars().count() <= 100) else {
            return recusa(422, "conteudo_invalido", "Recibo inválido.");
        };
        if let Some(Err(m)) = corpo.conteudo.as_ref().map(Conteudo::confere) {
            return recusa(422, "conteudo_invalido", m);
        }
        self.limita("publica", &empresa.to_string(), 120, HORA)?;
        let agora = self.agora();
        let em = tempo::de_iso(&corpo.pago_em).unwrap_or(agora).min(agora);
        self.muda(empresa, doc, |t, p| {
            // Numa transação só: ou entram a versão nova e a baixa, ou nenhuma. Validade vencida não impede receber.
            if let (None, Some(conteudo)) = (p.pago_em, &corpo.conteudo) {
                let ativo = p.ativo;
                self.grava_versao(t, empresa, doc, conteudo, true)?;
                t.execute("UPDATE orcamentos SET ativo = ?2 WHERE id = ?1", params![p.id, ativo])?;
            }
            t.execute("UPDATE empresas SET rec_max = MAX(rec_max, ?2) WHERE id = ?1", [empresa, numero])?;
            t.execute(
                "UPDATE orcamentos SET pago_em = ?2, pago_forma = NULLIF(?3, ''), pago_online = 0, recibo = ?4
                 WHERE id = ?1 AND pago_em IS NULL",
                params![p.id, em, corpo.forma, corpo.recibo],
            )?;
            Ok(())
        })
    }

    /// Só desfaz o recibo que o aparelho viu. Se no meio do caminho entrou outro, ele fica.
    pub(crate) fn desfaz_pago(&self, empresa: i64, doc: &str, corpo: &Pago) -> Feito {
        self.muda(empresa, doc, |t, p| {
            if p.recibo.as_deref() == Some(corpo.recibo.as_str()) {
                t.execute(
                    "UPDATE orcamentos SET pago_em = NULL, pago_forma = NULL, pago_online = 0, recibo = NULL WHERE id = ?1",
                    [p.id],
                )?;
                // O link antigo já foi usado: o próximo "Pagar" cria outra cobrança.
                t.execute("UPDATE cobrancas SET encerrada = 1 WHERE orcamento_id = ?1", [p.id])?;
            }
            Ok(())
        })
    }

    pub(crate) fn sincroniza(&self, empresa: i64, corpo: &Sincronizar) -> Feito {
        let mut c = self.db();
        let t = c.transaction()?;
        let dentro = |n: i64| n.clamp(0, 9_999_999);
        let (orc, rec): (i64, i64) = t.query_row(
            "UPDATE empresas SET orc_max = MAX(orc_max, ?2), rec_max = MAX(rec_max, ?3) WHERE id = ?1 RETURNING orc_max, rec_max",
            [empresa, dentro(corpo.contadores.orc), dentro(corpo.contadores.rec)],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let ultimo: i64 = t.query_row("SELECT valor FROM meta WHERE chave = 'seq'", [], |r| r.get(0))?;
        // Ponteiro à frente do banco: ele foi restaurado de uma cópia. Manda tudo de novo.
        let desde = if corpo.desde > ultimo { 0 } else { corpo.desde };

        let mut mudados: Vec<Publicado> = t
            .prepare_cached(&format!(
                "{} WHERE o.empresa_id = ?1 AND o.seq > ?2 ORDER BY o.seq LIMIT ?3",
                COLUNAS.replace("v.conteudo", "''") // o resumo não usa, e são até 300 por vez
            ))?
            .query_map([empresa, desde, POR_VEZ as i64 + 1], le)?
            .collect::<Result<_, _>>()?;
        let mais = mudados.len() > POR_VEZ;
        mudados.truncate(POR_VEZ);
        // Com mais páginas, o ponteiro para no último entregue. Sem mais, vai para o fim da fila.
        let ate = match mudados.last() {
            Some(p) if mais => p.seq,
            _ => ultimo,
        };
        let apagados: Vec<String> = t
            .prepare_cached("SELECT doc_id FROM apagados WHERE empresa_id = ?1 AND seq > ?2 AND seq <= ?3")?
            .query_map([empresa, desde, ate], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        let resposta = json!({
            "conta": self.conta(&t, empresa)?,
            "contadores": { "ORC": orc, "REC": rec },
            "orcamentos": mudados.iter().map(|p| p.resumo(&self.cfg.site)).collect::<Vec<_>>(),
            "apagados": apagados,
            "avisos": self.avisos(&t, empresa)?,
            "seq": ate,
            "mais": mais,
        });
        t.commit()?;
        Ok(resposta)
    }
}
