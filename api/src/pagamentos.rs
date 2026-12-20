//! Baixa de pagamento. O aviso da InfinitePay não tem assinatura e o retorno do navegador é só um endereço: os dois
//! apenas põem uma conferência na fila. Quem decide é o `payment_check`, com a tag e o valor guardados na cobrança.

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde_json::{Value, json};

use crate::orcamentos::{Publicado, toca};
use crate::rede::{self, Conferencia};
use crate::{App, Falha, Feito, HORA, MINUTO, Resposta, ms, recusa, segredo, tempo};

/// Espera antes de cada nova tentativa. Depois da última, desiste.
const ESPERAS: [i64; 12] = [
    10,
    30,
    2 * MINUTO,
    10 * MINUTO,
    HORA,
    3 * HORA,
    6 * HORA,
    12 * HORA,
    24 * HORA,
    24 * HORA,
    24 * HORA,
    24 * HORA,
];
/// "Não pago" pode ser demora da InfinitePay, mas não por dias.
const RECUSAS: usize = 7;
const PENDENTES_POR_COBRANCA: i64 = 20;
const PENDENTES_POR_EMPRESA: i64 = 60;
/// Com a InfinitePay fora do ar, continua uma vez por dia, por cerca de um mês.
const SEM_RESPOSTA: usize = 40;

struct Cobranca {
    id: i64,
    tipo: String,
    empresa: Option<i64>,
    orcamento: Option<i64>,
    versao: Option<i64>,
    plano: Option<String>,
    valor: i64,
}

fn sinal_valido(s: &str) -> bool {
    (1..=100).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

/// O mesmo pagamento escrito de outro jeito (maiúsculas, sem hífen) não pode contar duas vezes.
fn chave(transaction_nsu: &str) -> String {
    transaction_nsu
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn decodifica(valor: &str) -> String {
    let b = valor.as_bytes();
    let hex = |i: usize| b.get(i).and_then(|c| (*c as char).to_digit(16)).map(|d| d as u8);
    let mut saida = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(a), Some(c)) => {
                saida.push(a * 16 + c);
                i += 3;
            }
            (c, ..) => {
                saida.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8(saida).unwrap_or_default()
}

impl App {
    /// Responde na hora: grava o pedido de conferência e deixa a consulta para depois.
    pub(crate) fn aviso_da_infinitepay(&self, corpo: &Value) -> Feito {
        let campo = |nome: &str| corpo[nome].as_str().unwrap_or("").trim();
        let slug = if corpo["invoice_slug"].is_string() {
            campo("invoice_slug")
        } else {
            campo("slug")
        };
        self.pede_conferencia(campo("order_nsu"), campo("transaction_nsu"), slug)?;
        Ok(json!({ "ok": true }))
    }

    /// A pessoa tocou em "Continuar" no checkout. Serve de segundo gatilho, se o aviso não chegar.
    pub(crate) fn volta_do_pagamento(&self, query: &str) -> Result<Resposta, Falha> {
        let campo = |nome: &str| {
            query
                .split('&')
                .filter_map(|p| p.split_once('='))
                .find(|(n, _)| *n == nome)
                .map(|(_, v)| decodifica(v))
                .unwrap_or_default()
        };
        let order_nsu = campo("order_nsu");
        // Um retorno incompleto ou repetido não impede a pessoa de voltar para a página.
        if let Err(Falha::Banco(e)) = self.pede_conferencia(&order_nsu, &campo("transaction_nsu"), &campo("slug")) {
            return Err(Falha::Banco(e));
        }
        let destino: Option<(String, Option<String>)> = self
            .db()
            .query_row(
                "SELECT c.tipo, o.codigo FROM cobrancas c LEFT JOIN orcamentos o ON o.id = c.orcamento_id WHERE c.order_nsu = ?1",
                [&order_nsu],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let site = &self.cfg.site;
        Ok(Resposta::vai_para(match destino {
            Some((_, Some(codigo))) => format!("{site}/o/{codigo}#pagamento"),
            Some((tipo, None)) if tipo == "pro" => format!("{site}/#/pro/pagamento"),
            _ => format!("{site}/"),
        }))
    }

    fn pede_conferencia(&self, order_nsu: &str, transaction_nsu: &str, slug: &str) -> Result<(), Falha> {
        if ![order_nsu, transaction_nsu, slug].iter().all(|s| sinal_valido(s)) || chave(transaction_nsu).is_empty() {
            return recusa(400, "pedido_invalido", "Aviso incompleto.");
        }
        let agora = self.agora();
        let mut c = self.db();
        let t = c.transaction()?;
        let achada: Option<i64> = t
            .query_row("SELECT id FROM cobrancas WHERE order_nsu = ?1", [order_nsu], |r| r.get(0))
            .optional()?;
        let Some(cobranca) = achada else {
            return Ok(()); // não é nosso: responde que recebeu e esquece
        };
        let registrado: bool = t.query_row(
            "SELECT EXISTS (SELECT 1 FROM pagamentos WHERE cobranca_id = ?1 AND chave = ?2)",
            params![cobranca, chave(transaction_nsu)],
            |r| r.get(0),
        )?;
        if registrado {
            return Ok(()); // aviso repetido
        }
        let existe: bool = t.query_row(
            "SELECT EXISTS (SELECT 1 FROM conferencias WHERE cobranca_id = ?1 AND transaction_nsu = ?2 AND slug = ?3)",
            params![cobranca, transaction_nsu, slug],
            |r| r.get(0),
        )?;
        if existe {
            // Já está na fila: adianta a próxima tentativa, mas no máximo uma vez a cada 30 segundos.
            t.execute(
                "UPDATE conferencias SET situacao = 'pendente', proxima_em = ?4
                 WHERE cobranca_id = ?1 AND transaction_nsu = ?2 AND slug = ?3 AND situacao <> 'confirmada' AND ultima_em < ?4 - 30",
                params![cobranca, transaction_nsu, slug, agora],
            )?;
        } else {
            let abertas: i64 = t.query_row(
                "SELECT COUNT(*) FROM conferencias WHERE cobranca_id = ?1 AND situacao = 'pendente'",
                [cobranca],
                |r| r.get(0),
            )?;
            let da_empresa: i64 = t.query_row(
                "SELECT COUNT(*) FROM conferencias f JOIN cobrancas b ON b.id = f.cobranca_id
                 WHERE f.situacao = 'pendente' AND b.empresa_id = (SELECT empresa_id FROM cobrancas WHERE id = ?1)",
                [cobranca],
                |r| r.get(0),
            )?;
            // Recusar faz a InfinitePay mandar de novo mais tarde: o aviso verdadeiro não se perde no meio de falsos.
            if abertas >= PENDENTES_POR_COBRANCA || da_empresa >= PENDENTES_POR_EMPRESA {
                return recusa(429, "muitas_tentativas", "Muitos avisos para a mesma cobrança.");
            }
            t.execute(
                "INSERT INTO conferencias (cobranca_id, transaction_nsu, slug, proxima_em, criado_em) VALUES (?1, ?2, ?3, ?4, ?4)",
                params![cobranca, transaction_nsu, slug, agora],
            )?;
        }
        t.commit()?;
        drop(c);
        self.toca_conferencia();
        Ok(())
    }

    /// Faz uma conferência que estiver na hora: aviso novo primeiro, repetição depois. `false` quando não há nenhuma.
    pub fn confere_um(&self) -> bool {
        self.tenta_conferir().unwrap_or_else(|e| {
            eprintln!("conferência: {e}");
            false
        })
    }

    fn tenta_conferir(&self) -> rusqlite::Result<bool> {
        type Fila = (i64, i64, String, String, i64, String, String);
        let achada: Option<Fila> = self
            .db()
            .prepare_cached(
                "SELECT f.id, f.cobranca_id, f.transaction_nsu, f.slug, f.tentativas, b.tag, b.order_nsu
                 FROM conferencias f JOIN cobrancas b ON b.id = f.cobranca_id
                 WHERE f.situacao = 'pendente' AND f.proxima_em <= ?1 ORDER BY f.tentativas > 0, f.proxima_em, f.id LIMIT 1",
            )?
            .query_row([self.agora()], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?))
            })
            .optional()?;
        let Some((id, cobranca, transaction_nsu, slug, tentativas, tag, order_nsu)) = achada else {
            return Ok(false);
        };

        // A consulta é feita com a tag da cobrança, não com a atual da empresa, e com o banco livre.
        let resultado = rede::confere(&*self.rede, &self.cfg.infinitepay, &tag, &order_nsu, &transaction_nsu, &slug);

        let agora = self.agora();
        let mut c = self.db();
        let t = c.transaction()?;
        // Uma transação paga uma cobrança só, mesmo que a InfinitePay a confirme para duas.
        let usada: bool = t.query_row(
            "SELECT EXISTS (SELECT 1 FROM pagamentos p JOIN cobrancas b ON b.id = p.cobranca_id
             WHERE p.chave = ?1 AND b.tag = ?2 AND b.id <> ?3)",
            params![chave(&transaction_nsu), tag, cobranca],
            |r| r.get(0),
        )?;
        match resultado {
            Conferencia::Pago { .. } if usada => {
                eprintln!("conferência: a transação da cobrança {cobranca} já pagou outra; recusada");
                t.execute(
                    "UPDATE conferencias SET situacao = 'recusada', ultima_em = ?2 WHERE id = ?1",
                    [id, agora],
                )?;
            }
            Conferencia::Pago {
                valor,
                valor_pago,
                parcelas,
                metodo,
            } => {
                t.execute(
                    "UPDATE conferencias SET situacao = 'confirmada', ultima_em = ?2 WHERE id = ?1",
                    [id, agora],
                )?;
                let novo = t.execute(
                    "INSERT OR IGNORE INTO pagamentos (cobranca_id, chave, transaction_nsu, valor, valor_pago, parcelas, metodo, em)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        cobranca,
                        chave(&transaction_nsu),
                        transaction_nsu,
                        valor,
                        valor_pago,
                        parcelas,
                        metodo,
                        agora
                    ],
                )?;
                if novo == 1 {
                    let pagamento = t.last_insert_rowid();
                    let aviso = da_baixa(&t, cobranca, valor, &metodo, agora)?;
                    t.execute("UPDATE pagamentos SET aviso = ?2 WHERE id = ?1", params![pagamento, aviso])?;
                }
            }
            outro => {
                let feitas = tentativas as usize;
                let limite = if outro == Conferencia::NaoPago { RECUSAS } else { SEM_RESPOSTA };
                if outro == Conferencia::ForaDoAr && (feitas == 4 || feitas >= limite) {
                    eprintln!(
                        "conferência: cobrança {cobranca} sem resposta da InfinitePay, tentativa {}",
                        feitas + 1
                    );
                }
                let situacao = if feitas >= limite { "recusada" } else { "pendente" };
                t.execute(
                    "UPDATE conferencias SET situacao = ?2, tentativas = ?3, proxima_em = ?4, ultima_em = ?5 WHERE id = ?1",
                    params![id, situacao, tentativas + 1, agora + ESPERAS[feitas.min(ESPERAS.len() - 1)], agora],
                )?;
            }
        }
        t.commit()?;
        drop(c);
        self.campainha_cartas.notify_one();
        Ok(true)
    }

    /// Pagamentos que não deram baixa normal. Ficam até a empresa tocar em "Entendi".
    pub(crate) fn avisos(&self, c: &Connection, empresa: i64) -> rusqlite::Result<Vec<Value>> {
        c.prepare_cached(
            "SELECT p.id, p.aviso, p.valor, p.metodo, p.em, b.tipo, b.rotulo, b.valor, b.versao, o.doc_id, o.recibo
             FROM pagamentos p JOIN cobrancas b ON b.id = p.cobranca_id LEFT JOIN orcamentos o ON o.id = b.orcamento_id
             WHERE b.empresa_id = ?1 AND p.aviso IS NOT NULL AND p.visto = 0 ORDER BY p.id DESC LIMIT 100",
        )?
        .query_map([empresa], |r| {
            Ok(json!({
                "id": r.get::<_, i64>(0)?,
                "tipo": r.get::<_, String>(1)?,
                "valor": r.get::<_, i64>(2)?,
                "metodo": r.get::<_, String>(3)?,
                "em": ms(Some(r.get(4)?)),
                "de": r.get::<_, String>(5)?,
                "rotulo": r.get::<_, String>(6)?,
                "cobrado": r.get::<_, i64>(7)?,
                "versao": r.get::<_, Option<i64>>(8)?,
                "docId": r.get::<_, Option<String>>(9)?,
                "recibo": r.get::<_, Option<String>>(10)?,
            }))
        })?
        .collect()
    }

    pub(crate) fn aviso_visto(&self, empresa: i64, id: &str) -> Feito {
        let Ok(id) = id.parse::<i64>() else {
            return recusa(400, "pedido_invalido", "Aviso inválido.");
        };
        self.db().execute(
            "UPDATE pagamentos SET visto = 1 WHERE id = ?2 AND cobranca_id IN (SELECT id FROM cobrancas WHERE empresa_id = ?1)",
            [empresa, id],
        )?;
        Ok(json!({ "ok": true }))
    }
}

/// Aplica um pagamento que a InfinitePay confirmou. Devolve o aviso que a empresa precisa ver, se houver.
fn da_baixa(t: &Transaction, cobranca: i64, valor: i64, metodo: &str, agora: i64) -> rusqlite::Result<Option<&'static str>> {
    let b = t.query_row(
        "SELECT id, tipo, empresa_id, orcamento_id, versao, plano, valor FROM cobrancas WHERE id = ?1",
        [cobranca],
        |r| {
            Ok(Cobranca {
                id: r.get(0)?,
                tipo: r.get(1)?,
                empresa: r.get(2)?,
                orcamento: r.get(3)?,
                versao: r.get(4)?,
                plano: r.get(5)?,
                valor: r.get(6)?,
            })
        },
    )?;
    // Qualquer pessoa cria por fora um link barato com a mesma tag e o mesmo order_nsu.
    if valor < b.valor {
        return Ok(Some("menor"));
    }
    if b.tipo == "pro" {
        return estende_pro(t, &b, agora);
    }
    let publicado = match b.orcamento {
        Some(id) => Publicado::pelo_id(t, id)?,
        None => None,
    };
    let Some(p) = publicado else { return Ok(Some("apagado")) };
    if p.pago_em.is_some() {
        return Ok(Some("segundo"));
    }
    if b.versao != Some(p.versao) {
        return Ok(Some("versao_antiga"));
    }
    t.execute(
        "UPDATE orcamentos SET pago_em = ?2, pago_forma = ?3, pago_online = 1, recibo = ?4 WHERE id = ?1",
        params![p.id, agora, metodo, recibo_online(t)?],
    )?;
    toca(t, p.id, agora)?;
    Ok(if !p.ativo {
        Some("desativado")
    } else if p.vence_em.is_some_and(|v| v < agora) {
        Some("vencido")
    } else {
        None
    })
}

/// Comprar antes do fim soma ao prazo.
fn estende_pro(t: &Transaction, b: &Cobranca, agora: i64) -> rusqlite::Result<Option<&'static str>> {
    let Some(empresa) = b.empresa else {
        eprintln!("pro: pagamento da cobrança {} sem empresa", b.id);
        return Ok(Some("apagado"));
    };
    // Cada compra libera uma vez. Pagar de novo pelo mesmo link não é outra compra.
    let ja: bool = t.query_row(
        "SELECT COUNT(*) > 1 FROM pagamentos WHERE cobranca_id = ?1 AND (aviso IS NULL OR aviso <> 'menor') AND valor >= ?2",
        [b.id, b.valor],
        |r| r.get(0),
    )?;
    if ja {
        return Ok(Some("segundo"));
    }
    let atual: Option<i64> = t.query_row("SELECT pro_ate FROM empresas WHERE id = ?1", [empresa], |r| r.get(0))?;
    let meses = if b.plano.as_deref() == Some("anual") { 12 } else { 1 };
    let ate = tempo::mais_meses(atual.unwrap_or(0).max(agora), meses);
    t.execute("UPDATE empresas SET pro_ate = ?2 WHERE id = ?1", [empresa, ate])?;
    t.execute(
        "INSERT OR IGNORE INTO emails (empresa_id, tipo, referencia, proxima_em) VALUES (?1, 'ativado', ?2, ?3)",
        [empresa, ate, agora],
    )?;
    Ok(None)
}

/// Recibo de pagamento online: "REC-4821-7306", sorteado e único no servidor. O aparelho numera "REC-0005", em
/// sequência e mesmo sem internet. Como os formatos são diferentes, um nunca repete o outro.
fn recibo_online(t: &Transaction) -> rusqlite::Result<String> {
    loop {
        let recibo = format!("REC-{:04}-{:04}", segredo::numero(10_000), segredo::numero(10_000));
        let existe: bool = t.query_row("SELECT EXISTS (SELECT 1 FROM orcamentos WHERE recibo = ?1)", [&recibo], |r| {
            r.get(0)
        })?;
        if !existe {
            return Ok(recibo);
        }
    }
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn sinais() {
        assert_eq!(chave("AB-cd_12"), "abcd12");
        assert!(sinal_valido("0fe1-aa") && !sinal_valido("") && !sinal_valido("a b") && !sinal_valido("a\"b"));
        assert_eq!(decodifica("a%2Db%zz%"), "a-b%zz%");
        assert_eq!(decodifica("%ff"), "");
    }
}
