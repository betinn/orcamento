//! A página do cliente: ver, aprovar e pagar. Quem tem o código do link tem acesso, e só a este orçamento.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::conteudo::Conteudo;
use crate::orcamentos::{Publicado, toca};
use crate::rede::{self, FalhaDoLink, PedidoDeLink};
use crate::{App, Falha, Feito, HORA, Resposta, codigo_valido, imagem, ms, recusa, segredo};

const MODELO: &str = include_str!("pagina.html");
/// Menor cobrança que a InfinitePay aceita: R$ 1,00.
const COBRANCA_MINIMA: i64 = 100;

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Aprovar {
    nome: String,
    versao: i64,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Pagar {
    versao: i64,
}

fn aberto(c: &Connection, codigo: &str) -> Result<Publicado, Falha> {
    match Publicado::pelo_codigo(c, codigo)? {
        Some(p) if p.ativo => Ok(p),
        Some(_) => recusa(
            410,
            "link_desativado",
            "A empresa desativou este link. Fale com ela para receber outro.",
        ),
        None => recusa(404, "link_inexistente", "Este link não existe."),
    }
}

fn tag_da(c: &Connection, empresa: i64) -> rusqlite::Result<Option<String>> {
    c.query_row("SELECT tag FROM empresas WHERE id = ?1", [empresa], |r| r.get(0))
}

impl App {
    /// O HTML da página. Só o nome da empresa entra aqui, para a prévia do WhatsApp. O resto vem por JavaScript.
    pub(crate) fn pagina(&self, codigo: &str) -> Result<Resposta, Falha> {
        let nome = if codigo_valido(codigo) {
            Publicado::pelo_codigo(&self.db(), codigo)?
                .filter(|p| p.ativo)
                .map(|p| serde_json::from_str::<Conteudo>(&p.conteudo).unwrap_or_default().empresa.nome)
        } else {
            None
        };
        let titulo = match nome.as_deref().map(str::trim) {
            None => "Orçamento não encontrado".to_string(),
            Some("") => "Orçamento".to_string(),
            Some(n) => format!("Orçamento de {n}"),
        };
        Ok(Resposta {
            status: if nome.is_some() { 200 } else { 404 },
            corpo: MODELO.replace("{{titulo}}", &rede::escapa(&titulo)),
            cabecalhos: vec![
                ("Content-Type", "text/html; charset=utf-8".into()),
                ("Cache-Control", "no-store".into()),
            ],
        })
    }

    pub(crate) fn mostra_ao_cliente(&self, codigo: &str) -> Feito {
        let c = self.db();
        let p = aberto(&c, codigo)?;
        self.visao(&c, &p)
    }

    fn visao(&self, c: &Connection, p: &Publicado) -> Feito {
        let situacao = if p.pago_em.is_some() {
            "pago"
        } else if p.aprovado_em.is_some() {
            "aprovado"
        } else if p.vence_em.is_some_and(|v| v < self.agora()) {
            "vencido"
        } else {
            "aberto"
        };
        let logo: Option<(String, Vec<u8>)> = match p.logo_id {
            Some(id) => c
                .query_row("SELECT tipo, dados FROM logos WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?,
            None => None,
        };
        let conferindo: bool = c.query_row(
            "SELECT EXISTS (SELECT 1 FROM conferencias f JOIN cobrancas b ON b.id = f.cobranca_id
             WHERE b.orcamento_id = ?1 AND f.situacao = 'pendente')",
            [p.id],
            |r| r.get(0),
        )?;
        Ok(json!({
            "situacao": situacao,
            "versao": p.versao,
            "conteudo": serde_json::from_str::<Value>(&p.conteudo).unwrap_or_default(),
            "total": p.total,
            "venceEm": ms(p.vence_em),
            "aprovadoEm": ms(p.aprovado_em),
            "aprovadoPor": p.aprovado_por,
            "pago": p.pago(),
            "pagamentoOnline": p.total >= COBRANCA_MINIMA && tag_da(c, p.empresa)?.is_some(),
            "conferindo": conferindo,
            "aparencia": {
                "pro": p.pro,
                "logo": logo.map(|(tipo, dados)| format!("data:{tipo};base64,{}", imagem::para_base64(&dados))),
                "cor": p.cor,
                "modelo": p.modelo,
            },
        }))
    }

    /// Chamado pelo JavaScript da página: a prévia do WhatsApp não roda JavaScript e por isso não conta.
    pub(crate) fn cliente_abriu(&self, codigo: &str) -> Feito {
        let mut c = self.db();
        let p = aberto(&c, codigo)?;
        if p.aberto_em.is_none() {
            let agora = self.agora();
            let t = c.transaction()?;
            t.execute("UPDATE orcamentos SET aberto_em = ?2 WHERE id = ?1", [p.id, agora])?;
            toca(&t, p.id, agora)?;
            t.commit()?;
        }
        Ok(json!({ "ok": true }))
    }

    pub(crate) fn cliente_aprova(&self, codigo: &str, corpo: &Aprovar) -> Feito {
        let nome = corpo.nome.split_whitespace().collect::<Vec<_>>().join(" ");
        if !(2..=120).contains(&nome.chars().count()) || nome.chars().any(char::is_control) {
            return recusa(422, "sem_nome", "Escreva o seu nome.");
        }
        let agora = self.agora();
        let mut c = self.db();
        let t = c.transaction()?;
        let p = aberto(&t, codigo)?;
        if p.versao != corpo.versao {
            return recusa(
                409,
                "versao_nova",
                "A empresa mudou este orçamento. Confira de novo antes de aprovar.",
            );
        }
        if p.aprovado_em.is_none() && p.pago_em.is_none() {
            if p.vence_em.is_some_and(|v| v < agora) {
                return recusa(409, "vencido", "Este orçamento venceu. Peça um novo à empresa.");
            }
            t.execute(
                "UPDATE versoes SET aprovado_em = ?3, aprovado_por = ?4 WHERE orcamento_id = ?1 AND versao = ?2",
                params![p.id, p.versao, agora, nome],
            )?;
            t.execute(
                "UPDATE orcamentos SET aberto_em = COALESCE(aberto_em, ?2) WHERE id = ?1",
                [p.id, agora],
            )?;
            toca(&t, p.id, agora)?;
        }
        let p = aberto(&t, codigo)?;
        let v = self.visao(&t, &p)?;
        t.commit()?;
        Ok(v)
    }

    /// Cria o link de pagamento só agora, e reaproveita o mesmo enquanto versão, valor e tag não mudarem.
    pub(crate) fn cliente_paga(&self, codigo: &str, corpo: &Pagar) -> Feito {
        self.limita("pagar_link", codigo, 30, HORA)?;
        let (p, tag) = {
            let c = self.db();
            let p = aberto(&c, codigo)?;
            if p.versao != corpo.versao {
                return recusa(
                    409,
                    "versao_nova",
                    "A empresa mudou este orçamento. Confira de novo antes de pagar.",
                );
            }
            if p.pago_em.is_some() {
                return recusa(409, "ja_pago", "Este orçamento já está pago.");
            }
            if p.aprovado_em.is_none() {
                return recusa(409, "nao_aprovado", "Aprove o orçamento antes de pagar.");
            }
            let Some(tag) = tag_da(&c, p.empresa)?.filter(|_| p.total >= COBRANCA_MINIMA) else {
                return recusa(409, "sem_pagamento_online", "Combine o pagamento com a empresa.");
            };
            let ja: Option<String> = c
                .query_row(
                    "SELECT url FROM cobrancas WHERE orcamento_id = ?1 AND versao = ?2 AND tag = ?3 AND valor = ?4 AND encerrada = 0
                     ORDER BY id LIMIT 1",
                    params![p.id, p.versao, tag, p.total],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(url) = ja {
                return Ok(json!({ "url": url }));
            }
            (p, tag)
        };

        // Daqui até a resposta da InfinitePay o banco fica livre.
        let rotulo = serde_json::from_str::<Conteudo>(&p.conteudo).unwrap_or_default().rotulo();
        let order_nsu = segredo::identificador();
        let url = self.cria_cobranca(&PedidoDeLink {
            tag: &tag,
            valor: p.total,
            descricao: &format!("Orçamento {rotulo}"),
            order_nsu: &order_nsu,
            site: Some(&self.cfg.site),
        })?;
        let gravou = self.db().execute(
            "INSERT INTO cobrancas (tipo, empresa_id, orcamento_id, versao, rotulo, order_nsu, tag, valor, url, criado_em)
             SELECT 'orcamento', empresa_id, id, ?2, ?3, ?4, ?5, ?6, ?7, ?8 FROM orcamentos WHERE id = ?1",
            params![p.id, p.versao, rotulo, order_nsu, tag, p.total, url, self.agora()],
        )?;
        if gravou == 0 {
            return recusa(404, "link_inexistente", "Este link não existe.");
        }
        Ok(json!({ "url": url }))
    }

    pub(crate) fn cria_cobranca(&self, pedido: &PedidoDeLink) -> Result<String, Falha> {
        let _vaga = self.sai()?;
        rede::cria_link(&*self.rede, &self.cfg.infinitepay, pedido).or_else(|f| match f {
            FalhaDoLink::CheckoutDesligado => recusa(409, "checkout_desligado", "O pagamento online está desligado. Fale com a empresa."),
            FalhaDoLink::ForaDoAr => recusa(502, "infinitepay_fora", "A InfinitePay não respondeu. Tente de novo em instantes."),
        })
    }
}
