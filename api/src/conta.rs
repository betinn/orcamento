//! Empresa, aparelhos, entrada por e-mail, Pro e os e-mails que saem daqui.

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::rede::{self, Carta, FalhaDoLink, PedidoDeLink};
use crate::{App, Feito, HORA, MINUTO, Pedido, banco, imagem, ms, recusa, segredo, segredo_do, tempo};

const CODIGO_VALE: i64 = 10 * MINUTO;
const TENTATIVAS: i64 = 5;
const MODELOS: [&str; 3] = ["classico", "faixa", "simples"];

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Email {
    email: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Confirmar {
    pedido: String,
    codigo: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Tag {
    tag: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Aparencia {
    /// `null` deixa a logo como está, "" tira.
    logo: Option<String>,
    cor: String,
    modelo: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Comprar {
    plano: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Juntar {
    segredo: String,
}

fn email_limpo(s: &str) -> Option<String> {
    let e = s.trim().to_lowercase();
    let (antes, dominio) = e.split_once('@')?;
    let ok = e.len() <= 200
        && !antes.is_empty()
        && e.bytes().all(|b| b.is_ascii_graphic() && !b"<>()[]\\,;:\"".contains(&b))
        && !dominio.contains('@')
        && dominio.contains('.')
        && dominio.split('.').all(|p| !p.is_empty());
    ok.then_some(e)
}

/// Regra da InfinitePay: começa com letra; letras, números, "_" e "-"; até 24. O tamanho aqui tem folga.
fn tag_limpa(s: &str) -> Option<String> {
    let t = s.trim().trim_start_matches('$');
    let ok = (1..=40).contains(&t.len())
        && t.as_bytes()[0].is_ascii_alphabetic()
        && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    ok.then(|| t.to_string())
}

impl App {
    pub(crate) fn planos(&self) -> Value {
        json!({
            "mensal": self.cfg.pro_mensal,
            "anual": self.cfg.pro_anual,
            "linksGratis": self.cfg.links_gratis,
            "compra": self.compra_ligada(),
            "email": self.email_ligado(),
        })
    }

    pub fn compra_ligada(&self) -> bool {
        self.cfg.pro_tag.is_some()
    }

    pub fn email_ligado(&self) -> bool {
        self.cfg.brevo_chave.is_some() || self.cfg.desenvolvimento
    }

    fn novo_aparelho(&self, t: &Transaction, empresa: i64) -> rusqlite::Result<String> {
        let s = segredo::do_aparelho();
        t.execute(
            "INSERT INTO aparelhos (empresa_id, segredo_hash, criado_em) VALUES (?1, ?2, ?3)",
            params![empresa, segredo::hash(&[s.as_bytes()]), self.agora()],
        )?;
        Ok(s)
    }

    pub(crate) fn cria_empresa(&self) -> Feito {
        let mut c = self.db();
        let t = c.transaction()?;
        t.execute("INSERT INTO empresas (criado_em, visto_em) VALUES (?1, ?1)", [self.agora()])?;
        let s = self.novo_aparelho(&t, t.last_insert_rowid())?;
        t.commit()?;
        Ok(json!({ "segredo": s }))
    }

    pub(crate) fn apaga_empresa(&self, empresa: i64) -> Feito {
        let mut c = self.db();
        let t = c.transaction()?;
        t.execute(
            "DELETE FROM codigos WHERE email = (SELECT email FROM empresas WHERE id = ?1)",
            [empresa],
        )?;
        t.execute("DELETE FROM empresas WHERE id = ?1", [empresa])?;
        t.commit()?;
        Ok(json!({ "ok": true }))
    }

    pub(crate) fn pro_ativo(&self, c: &Connection, empresa: i64) -> rusqlite::Result<bool> {
        let ate: Option<i64> = c.query_row("SELECT pro_ate FROM empresas WHERE id = ?1", [empresa], |r| r.get(0))?;
        Ok(ate.is_some_and(|a| a > self.agora()))
    }

    pub(crate) fn links_no_mes(&self, c: &Connection, empresa: i64, agora: i64) -> rusqlite::Result<i64> {
        c.query_row(
            "SELECT COUNT(*) FROM usos WHERE empresa_id = ?1 AND criado_em >= ?2",
            [empresa, tempo::inicio_do_mes(agora)],
            |r| r.get(0),
        )
    }

    pub(crate) fn conta(&self, c: &Connection, empresa: i64) -> rusqlite::Result<Value> {
        let agora = self.agora();
        let usados = self.links_no_mes(c, empresa, agora)?;
        c.query_row(
            "SELECT e.email, e.pro_ate, e.tag, e.cor, e.modelo, l.hash FROM empresas e LEFT JOIN logos l ON l.id = e.logo_id WHERE e.id = ?1",
            [empresa],
            |r| {
                let ate: Option<i64> = r.get(1)?;
                Ok(json!({
                    "email": r.get::<_, Option<String>>(0)?,
                    "pro": ate.is_some_and(|a| a > agora),
                    "proAte": ms(ate),
                    "tag": r.get::<_, Option<String>>(2)?,
                    "linksNoMes": usados,
                    "linksGratis": self.cfg.links_gratis,
                    "aparencia": {
                        "cor": r.get::<_, Option<String>>(3)?,
                        "modelo": r.get::<_, String>(4)?,
                        "logoHash": r.get::<_, Option<String>>(5)?,
                    },
                }))
            },
        )
    }

    // ---------- Entrada por e-mail ----------

    /// A resposta é a mesma com ou sem conta: não dá para descobrir quem usa o app.
    pub(crate) fn pede_codigo(&self, ip: &str, corpo: &Email) -> Feito {
        let Some(email) = email_limpo(&corpo.email) else {
            return recusa(422, "email_invalido", "Confira o e-mail.");
        };
        if !self.email_ligado() {
            return recusa(503, "email_indisponivel", "A entrada por e-mail está indisponível agora.");
        }
        self.limita("email_curto", &email, 3, 15 * MINUTO)?;
        // Por endereço e origem: pedir códigos para o e-mail de alguém não tranca a pessoa para fora.
        self.limita("email_dia", &format!("{email} {ip}"), 8, 24 * HORA)?;
        self.limita("email_total", &email, 20, 24 * HORA)?;
        let agora = self.agora();
        let pedido = segredo::identificador();
        let codigo = format!("{:06}", segredo::numero(1_000_000));
        {
            let mut c = self.db();
            let t = c.transaction()?;
            // A última parte da cota fica para os avisos de vencimento.
            if !self.reserva_envio(&t, self.cfg.emails_por_dia * 8 / 10, agora)? {
                eprintln!("entrada: a cota de códigos de hoje acabou");
                return recusa(503, "email_indisponivel", "Muitos pedidos de código hoje. Tente de novo amanhã.");
            }
            // O pedido, que só quem pediu conhece, entra no hash: os 6 números sozinhos seriam fáceis de achar.
            t.execute(
                "INSERT INTO codigos (pedido_hash, email, hash, criado_em, vence_em) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    segredo::hash(&[pedido.as_bytes()]),
                    email,
                    segredo::hash(&[pedido.as_bytes(), codigo.as_bytes()]),
                    agora,
                    agora + CODIGO_VALE
                ],
            )?;
            t.commit()?;
        }
        self.poe_carta(Carta {
            para: email,
            assunto: format!("{codigo} é o seu código"),
            paragrafos: vec![
                format!("Seu código para entrar no Orçamento e recibo: {codigo}"),
                "Ele vale por 10 minutos e só pode ser usado uma vez.".into(),
                "Se não foi você que pediu, ignore este e-mail. Não passe o código a ninguém.".into(),
            ],
        });
        Ok(json!({ "pedido": pedido }))
    }

    pub(crate) fn confirma_codigo(&self, segredo_atual: Option<&str>, corpo: &Confirmar) -> Feito {
        let errado = || recusa(422, "codigo_errado", "Código errado ou vencido. Confira ou peça outro.");
        let codigo: String = corpo.codigo.chars().filter(char::is_ascii_digit).collect();
        if corpo.pedido.len() > 100 || codigo.len() != 6 {
            return errado();
        }
        let agora = self.agora();
        let mut c = self.db();
        let pedido = segredo::hash(&[corpo.pedido.as_bytes()]);
        // Conta a tentativa antes de comparar, e grava mesmo quando o código está errado.
        let achado: Option<(String, String)> = c
            .query_row(
                "UPDATE codigos SET tentativas = tentativas + 1 WHERE pedido_hash = ?1 AND vence_em > ?2 AND tentativas < ?3
                 RETURNING email, hash",
                params![pedido, agora, TENTATIVAS],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((email, hash)) = achado else { return errado() };
        if segredo::hash(&[corpo.pedido.as_bytes(), codigo.as_bytes()]) != hash {
            return errado();
        }

        let t = c.transaction()?;
        t.execute("DELETE FROM codigos WHERE pedido_hash = ?1", [&pedido])?;
        let dona: Option<i64> = t
            .query_row("SELECT id FROM empresas WHERE email = ?1", [&email], |r| r.get(0))
            .optional()?;
        let atual = match segredo_atual {
            Some(s) => empresa_do_segredo(&t, s)?,
            None => None,
        };
        let mut novo_segredo = None;
        let empresa = match (atual, dona) {
            (Some((id, Some(_))), Some(dona)) if id == dona => id,
            // Aparelho sem e-mail e conta existente: os links do aparelho passam para a conta.
            (Some((id, None)), Some(dona)) => {
                so_este_aparelho(&t, id, segredo_atual)?;
                junta(&t, id, dona, true)?;
                dona
            }
            // Primeira entrada: a empresa do aparelho ganha o e-mail.
            (Some((id, None)), None) => {
                so_este_aparelho(&t, id, segredo_atual)?;
                t.execute("UPDATE empresas SET email = ?2 WHERE id = ?1", params![id, email])?;
                id
            }
            // Aparelho novo, ou que estava em outra conta: esta conta ganha um aparelho e a outra fica como está.
            (_, dona) => {
                let id = match dona {
                    Some(id) => id,
                    None => {
                        t.execute(
                            "INSERT INTO empresas (criado_em, visto_em, email) VALUES (?1, ?1, ?2)",
                            params![agora, email],
                        )?;
                        t.last_insert_rowid()
                    }
                };
                novo_segredo = Some(self.novo_aparelho(&t, id)?);
                id
            }
        };
        let conta = self.conta(&t, empresa)?;
        t.commit()?;
        Ok(json!({ "segredo": novo_segredo, "conta": conta }))
    }

    /// Backup importado num aparelho que já tem empresa: traz os links do backup quando ele não é de uma conta com
    /// e-mail. O arquivo pode ter vindo de outra pessoa, então nada dele ganha poder sobre esta empresa.
    pub(crate) fn junta_com_segredo(&self, empresa: i64, corpo: &Juntar) -> Feito {
        self.limita("juntar", &empresa.to_string(), 20, HORA)?;
        let mut c = self.db();
        let t = c.transaction()?;
        match empresa_do_segredo(&t, &corpo.segredo)? {
            None => return recusa(404, "sem_acesso", "Os links deste backup não estão mais no servidor."),
            Some((id, _)) if id == empresa => {}
            Some((id, None)) => junta(&t, id, empresa, false)?,
            Some(_) => {
                return recusa(
                    409,
                    "outra_conta",
                    "Os links deste backup são de outra conta. Entre com o e-mail dela para ver.",
                );
            }
        }
        t.commit()?;
        Ok(json!({ "ok": true }))
    }

    pub(crate) fn sai_do_aparelho(&self, p: &Pedido) -> Feito {
        let hash = segredo::hash(&[segredo_do(p).unwrap_or("").as_bytes()]);
        // Sem e-mail não há como voltar: o aparelho continua ligado.
        let saiu = self.db().execute(
            "DELETE FROM aparelhos WHERE segredo_hash = ?1 AND empresa_id IN (SELECT id FROM empresas WHERE email IS NOT NULL)",
            [hash],
        )?;
        if saiu == 0 {
            return recusa(409, "sem_email", "Confirme um e-mail antes de sair, para poder voltar.");
        }
        Ok(json!({ "ok": true }))
    }

    pub(crate) fn sai_dos_outros(&self, empresa: i64, p: &Pedido) -> Feito {
        let hash = segredo::hash(&[segredo_do(p).unwrap_or("").as_bytes()]);
        let n = self.db().execute(
            "DELETE FROM aparelhos WHERE empresa_id = ?1 AND segredo_hash <> ?2",
            params![empresa, hash],
        )?;
        Ok(json!({ "sairam": n }))
    }

    // ---------- InfiniteTag e aparência ----------

    /// Só guarda a tag depois que a InfinitePay criou um link de R$ 1,00 com ela. O link nunca é mostrado a ninguém.
    pub(crate) fn guarda_tag(&self, empresa: i64, corpo: &Tag) -> Feito {
        let tag = if corpo.tag.trim().is_empty() {
            None
        } else {
            let Some(tag) = tag_limpa(&corpo.tag) else {
                return recusa(422, "tag_invalida", "Confira a InfiniteTag: só letras, números, “_” e “-”.");
            };
            self.limita("tag", &empresa.to_string(), 10, HORA)?;
            let _vaga = self.sai()?;
            let pedido = PedidoDeLink {
                tag: &tag,
                valor: 100,
                descricao: "Teste da InfiniteTag",
                order_nsu: &segredo::identificador(),
                site: None,
            };
            match rede::cria_link(&*self.rede, &self.cfg.infinitepay, &pedido) {
                Ok(_) => Some(tag),
                Err(FalhaDoLink::CheckoutDesligado) => {
                    return recusa(
                        409,
                        "checkout_desligado",
                        "A InfinitePay recusou: ligue o checkout integrado e confira a tag.",
                    );
                }
                Err(FalhaDoLink::ForaDoAr) => {
                    return recusa(
                        502,
                        "infinitepay_fora",
                        "A InfinitePay não respondeu. A tag não foi salva. Tente de novo.",
                    );
                }
            }
        };
        self.db()
            .execute("UPDATE empresas SET tag = ?2 WHERE id = ?1", params![empresa, tag])?;
        Ok(json!({ "tag": tag }))
    }

    pub(crate) fn le_aparencia(&self, empresa: i64) -> Feito {
        let c = self.db();
        let logo: Option<(String, Vec<u8>)> = c
            .query_row(
                "SELECT l.tipo, l.dados FROM empresas e JOIN logos l ON l.id = e.logo_id WHERE e.id = ?1",
                [empresa],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let logo = logo.map(|(t, d)| format!("data:{t};base64,{}", imagem::para_base64(&d)));
        Ok(json!({ "logo": logo }))
    }

    pub(crate) fn guarda_aparencia(&self, empresa: i64, corpo: &Aparencia) -> Feito {
        self.limita("aparencia", &empresa.to_string(), 60, HORA)?;
        let cor = corpo.cor.to_ascii_lowercase();
        let cor_ok = cor.is_empty() || (cor.len() == 7 && cor.starts_with('#') && cor.bytes().skip(1).all(|b| b.is_ascii_hexdigit()));
        if !cor_ok || !MODELOS.contains(&corpo.modelo.as_str()) {
            return recusa(422, "aparencia_invalida", "Confira a cor e o modelo.");
        }
        let logo = match corpo.logo.as_deref() {
            None => None,
            Some("") => Some(None),
            Some(url) => match imagem::de_data_url(url) {
                Some(l) => Some(Some(l)),
                None => {
                    return recusa(422, "logo_invalida", "Use uma imagem PNG, JPEG ou WebP de até 300 KB.");
                }
            },
        };
        let mut c = self.db();
        let t = c.transaction()?;
        if !self.pro_ativo(&t, empresa)? {
            return recusa(402, "so_no_pro", "Logo, cor e modelo fazem parte do Pro.");
        }
        t.execute(
            "UPDATE empresas SET cor = NULLIF(?2, ''), modelo = ?3 WHERE id = ?1",
            params![empresa, cor, corpo.modelo],
        )?;
        if let Some(logo) = logo {
            let id = match logo {
                Some((tipo, dados)) => Some(banco::guarda_logo(&t, tipo, &dados)?),
                None => None,
            };
            t.execute("UPDATE empresas SET logo_id = ?2 WHERE id = ?1", params![empresa, id])?;
        }
        let conta = self.conta(&t, empresa)?;
        t.commit()?;
        Ok(json!({ "conta": conta }))
    }

    // ---------- Pro ----------

    pub(crate) fn compra_pro(&self, empresa: i64, corpo: &Comprar) -> Feito {
        self.limita("comprar", &empresa.to_string(), 20, HORA)?;
        let (valor, nome) = match corpo.plano.as_str() {
            "mensal" => (self.cfg.pro_mensal, "1 mês"),
            "anual" => (self.cfg.pro_anual, "1 ano"),
            _ => return recusa(422, "plano_invalido", "Escolha o plano mensal ou anual."),
        };
        let Some(tag) = &self.cfg.pro_tag else {
            return recusa(503, "compra_indisponivel", "A assinatura está indisponível agora.");
        };
        {
            let c = self.db();
            let email: Option<String> = c.query_row("SELECT email FROM empresas WHERE id = ?1", [empresa], |r| r.get(0))?;
            if email.is_none() {
                return recusa(409, "sem_email", "Confirme o seu e-mail antes de pagar.");
            }
            // Voltou do checkout sem pagar: usa o mesmo link por um dia.
            let ja: Option<String> = c
                .query_row(
                    "SELECT url FROM cobrancas b WHERE empresa_id = ?1 AND tipo = 'pro' AND plano = ?2 AND tag = ?3 AND valor = ?4
                     AND criado_em > ?5 AND NOT EXISTS (SELECT 1 FROM pagamentos p WHERE p.cobranca_id = b.id) ORDER BY id DESC LIMIT 1",
                    params![empresa, corpo.plano, tag, valor, self.agora() - 24 * HORA],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(url) = ja {
                return Ok(json!({ "url": url }));
            }
        }
        let order_nsu = segredo::identificador();
        let url = self.cria_cobranca(&PedidoDeLink {
            tag,
            valor,
            descricao: &format!("Orçamento e recibo Pro, {nome}"),
            order_nsu: &order_nsu,
            site: Some(&self.cfg.site),
        })?;
        self.db().execute(
            "INSERT INTO cobrancas (tipo, empresa_id, rotulo, plano, order_nsu, tag, valor, url, criado_em)
             VALUES ('pro', ?1, 'Pro', ?2, ?3, ?4, ?5, ?6, ?7)",
            params![empresa, corpo.plano, order_nsu, tag, valor, url, self.agora()],
        )?;
        Ok(json!({ "url": url }))
    }

    /// Ajuste feito pelo dono na linha de comando: devolução, cortesia ou correção.
    pub fn define_pro(&self, email: &str, ate: i64) -> Result<bool, String> {
        let email = email_limpo(email).ok_or("e-mail inválido")?;
        let n = self
            .db()
            .execute("UPDATE empresas SET pro_ate = ?2 WHERE email = ?1", params![email, ate])
            .map_err(|e| e.to_string())?;
        Ok(n == 1)
    }

    // ---------- E-mails ----------

    fn reserva_envio(&self, c: &Connection, teto: i64, agora: i64) -> rusqlite::Result<bool> {
        let dia = tempo::dia_local(agora);
        c.execute("INSERT OR IGNORE INTO envios (dia, quantos) VALUES (?1, 0)", [dia])?;
        let n = c.execute(
            "UPDATE envios SET quantos = quantos + 1 WHERE dia = ?1 AND quantos < ?2",
            [dia, teto],
        )?;
        Ok(n == 1)
    }

    fn manda(&self, carta: &Carta) -> bool {
        match &self.cfg.brevo_chave {
            Some(chave) => rede::envia_carta(&*self.rede, &self.cfg.brevo, chave, &self.cfg.remetente, carta),
            None if self.cfg.desenvolvimento => {
                eprintln!("[desenvolvimento] e-mail: {} | {}", carta.assunto, carta.paragrafos.join(" "));
                true
            }
            None => false,
        }
    }

    /// Esvazia a fila de códigos e manda os avisos do Pro que estiverem na hora.
    pub fn envia_cartas(&self) {
        loop {
            let carta = self.cartas.lock().unwrap_or_else(|e| e.into_inner()).pop_front();
            let Some(carta) = carta else { break };
            self.manda(&carta);
        }
        if self.email_ligado()
            && let Err(e) = self.envia_avisos_do_pro()
        {
            eprintln!("avisos do Pro: {e}");
        }
    }

    fn envia_avisos_do_pro(&self) -> rusqlite::Result<()> {
        let agora = self.agora();
        let hoje = tempo::dia_local(agora);
        if (9..21).contains(&tempo::hora_local(agora)) {
            let c = self.db();
            for (tipo, de, ate) in [("vence7", hoje + 1, hoje + 7), ("vence0", hoje, hoje)] {
                c.execute(
                    "INSERT OR IGNORE INTO emails (empresa_id, tipo, referencia, proxima_em)
                     SELECT id, ?1, pro_ate, ?2 FROM empresas WHERE email IS NOT NULL AND pro_ate > ?3 AND pro_ate <= ?4",
                    params![tipo, agora, tempo::fim_do_dia(de - 1), tempo::fim_do_dia(ate)],
                )?;
            }
        }
        loop {
            type Fila = (i64, String, i64, i64, String, Option<i64>);
            let c = self.db();
            let achado: Option<Fila> = c
                .query_row(
                    "SELECT m.id, m.tipo, m.referencia, m.tentativas, e.email, e.pro_ate
                     FROM emails m JOIN empresas e ON e.id = m.empresa_id
                     WHERE m.resolvido = 0 AND m.proxima_em <= ?1 AND e.email IS NOT NULL ORDER BY m.id LIMIT 1",
                    [agora],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .optional()?;
            let Some((id, tipo, referencia, tentativas, email, pro_ate)) = achado else {
                return Ok(());
            };
            // Renovou antes de o aviso sair, ou o aviso perdeu a hora: não manda mais.
            let perdeu_a_hora = match tipo.as_str() {
                "vence7" => tempo::dia_local(referencia) <= hoje,
                "vence0" => tempo::dia_local(referencia) < hoje,
                _ => referencia < agora,
            };
            if pro_ate != Some(referencia) || perdeu_a_hora || tentativas >= 8 {
                c.execute("UPDATE emails SET resolvido = 1 WHERE id = ?1", [id])?;
                continue;
            }
            if !self.reserva_envio(&c, self.cfg.emails_por_dia, agora)? {
                return Ok(()); // a cota de hoje acabou: amanhã continua
            }
            // Conta a tentativa antes de enviar: se o servidor cair no meio, o pior caso é um aviso repetido.
            c.execute(
                "UPDATE emails SET tentativas = tentativas + 1, proxima_em = ?2 WHERE id = ?1",
                [id, agora + 10 * MINUTO * (tentativas + 1)],
            )?;
            drop(c);
            if self.manda(&self.carta_do_pro(&tipo, referencia, email)) {
                self.db().execute("UPDATE emails SET resolvido = 1 WHERE id = ?1", [id])?;
            }
        }
    }

    fn carta_do_pro(&self, tipo: &str, ate: i64, para: String) -> Carta {
        let dia = tempo::data_br(ate);
        let tela = format!("{}/#/pro", self.cfg.site);
        let renovar = format!("Não há renovação automática. Para continuar, compre mais tempo em {tela}. O prazo novo soma ao que resta.");
        let (assunto, paragrafos) = match tipo {
            "ativado" => (
                "Pro ativado".to_string(),
                vec![
                    format!("Seu Pro do Orçamento e recibo está ativo até {dia}."),
                    format!("Para usar em outro aparelho, abra {tela} e toque em “Entrar com e-mail”."),
                    "Não há renovação automática: avisamos por e-mail antes de vencer. Você tem 7 dias para desistir da compra e receber o dinheiro de volta.".into(),
                ],
            ),
            "vence7" => (
                format!("Seu Pro vence em {dia}"),
                vec![format!("Seu Pro do Orçamento e recibo vence em {dia}."), renovar],
            ),
            _ => (
                "Seu Pro vence hoje".to_string(),
                vec![
                    "Seu Pro do Orçamento e recibo vence hoje.".into(),
                    renovar,
                    "Depois disso nada se apaga: os links enviados continuam funcionando, e a logo e a cor ficam guardadas.".into(),
                ],
            ),
        };
        Carta { para, assunto, paragrafos }
    }
}

/// Empresa dona do aparelho e o e-mail dela, se tiver.
fn empresa_do_segredo(c: &Connection, s: &str) -> rusqlite::Result<Option<(i64, Option<String>)>> {
    c.query_row(
        "SELECT e.id, e.email FROM aparelhos a JOIN empresas e ON e.id = a.empresa_id WHERE a.segredo_hash = ?1",
        [segredo::hash(&[s.as_bytes()])],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// Um segredo sem e-mail pode estar num backup que passou por outras mãos. Quando a empresa ganha e-mail, só o
/// aparelho que digitou o código continua. Os outros entram com o e-mail.
fn so_este_aparelho(t: &Transaction, empresa: i64, segredo_atual: Option<&str>) -> rusqlite::Result<()> {
    t.execute(
        "DELETE FROM aparelhos WHERE empresa_id = ?1 AND segredo_hash <> ?2",
        params![empresa, segredo::hash(&[segredo_atual.unwrap_or("").as_bytes()])],
    )?;
    Ok(())
}

/// Passa os links de uma empresa sem e-mail para outra. Nenhum link muda de endereço.
/// Os aparelhos e a tag só vão junto quando é a mesma pessoa, provada pelo código do e-mail.
fn junta(t: &Transaction, de: i64, para: i64, mesma_pessoa: bool) -> rusqlite::Result<()> {
    let docs: Vec<(i64, String)> = t
        .prepare("SELECT id, doc_id FROM orcamentos WHERE empresa_id = ?1")?
        .query_map([de], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    for (id, doc) in docs {
        // O mesmo documento nas duas (veio de um backup): os dois links continuam, um com outra identificação.
        let repetido: bool = t.query_row(
            "SELECT EXISTS (SELECT 1 FROM orcamentos WHERE empresa_id = ?1 AND doc_id = ?2)",
            params![para, doc],
            |r| r.get(0),
        )?;
        let doc = if repetido { segredo::identificador() } else { doc };
        let seq = banco::seq(t)?;
        t.execute(
            "UPDATE orcamentos SET empresa_id = ?2, doc_id = ?3, seq = ?4 WHERE id = ?1",
            params![id, para, doc, seq],
        )?;
    }
    if mesma_pessoa {
        t.execute("UPDATE aparelhos SET empresa_id = ?2 WHERE empresa_id = ?1", [de, para])?;
    }
    for tabela in ["usos", "cobrancas"] {
        t.execute(&format!("UPDATE {tabela} SET empresa_id = ?2 WHERE empresa_id = ?1"), [de, para])?;
    }
    t.execute(
        "UPDATE empresas SET tag = COALESCE(empresas.tag, CASE WHEN ?3 THEN d.tag END),
           orc_max = MAX(empresas.orc_max, d.orc_max), rec_max = MAX(empresas.rec_max, d.rec_max)
         FROM (SELECT tag, orc_max, rec_max FROM empresas WHERE id = ?1) AS d WHERE empresas.id = ?2",
        params![de, para, mesma_pessoa],
    )?;
    t.execute("DELETE FROM empresas WHERE id = ?1", [de])?;
    Ok(())
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn limpeza_de_campos() {
        assert_eq!(email_limpo(" Ana@Exemplo.com.br "), Some("ana@exemplo.com.br".into()));
        for ruim in [
            "",
            "a",
            "a@b",
            "@b.com",
            "a@b@c.com",
            "a b@c.com",
            "a@b..com",
            "<a@b.com>",
            "a@b.com,c@d.com",
            "a\r\n@b.com",
        ] {
            assert_eq!(email_limpo(ruim), None, "{ruim}");
        }
        assert_eq!(tag_limpa(" $Minha-loja_1 "), Some("Minha-loja_1".into()));
        for ruim in ["", "$", "1a", "a b", "a/b", "é"] {
            assert_eq!(tag_limpa(ruim), None, "{ruim}");
        }
    }
}
