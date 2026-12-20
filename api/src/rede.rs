//! Saída para a internet: InfinitePay e Brevo. Nada de dado pessoal nem segredo vai para o log.

use std::time::Duration;

use serde_json::{Value, json};

/// Uma chamada POST com corpo JSON. `None` quando não houve resposta. Os testes trocam por uma falsa.
pub trait Rede: Send + Sync {
    fn post(&self, url: &str, cabecalhos: &[(&str, &str)], corpo: &Value) -> Option<(u16, String)>;
}

pub struct Internet(ureq::Agent);

impl Internet {
    pub fn nova(so_https: bool) -> Internet {
        // Erra só quando já foi instalado, o que dá no mesmo.
        // O aviso de obsoleto é sobre criptografia pós-quântica, que o outro provedor traria com um build bem maior.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        Internet(
            ureq::Agent::config_builder()
                .timeout_global(Some(Duration::from_secs(10)))
                .http_status_as_error(false)
                .max_redirects(0)
                .https_only(so_https)
                .max_idle_connections(2)
                .user_agent("orcamento-api")
                .build()
                .into(),
        )
    }
}

impl Rede for Internet {
    fn post(&self, url: &str, cabecalhos: &[(&str, &str)], corpo: &Value) -> Option<(u16, String)> {
        let mut pedido = self
            .0
            .post(url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json");
        for (nome, valor) in cabecalhos {
            pedido = pedido.header(*nome, *valor);
        }
        let mut r = pedido.send(corpo.to_string()).ok()?;
        let texto = r.body_mut().with_config().limit(64 * 1024).read_to_string().ok()?;
        Some((r.status().as_u16(), texto))
    }
}

pub const INFINITEPAY: &str = "https://api.checkout.infinitepay.io";
pub const BREVO: &str = "https://api.brevo.com";

#[derive(Debug, PartialEq)]
pub enum FalhaDoLink {
    /// A conta não existe com essa tag ou está com o checkout integrado desligado.
    CheckoutDesligado,
    ForaDoAr,
}

pub struct PedidoDeLink<'a> {
    pub tag: &'a str,
    pub valor: i64,
    pub descricao: &'a str,
    pub order_nsu: &'a str,
    /// Endereço do site, para o retorno e o aviso. `None` na validação da tag, que não é para ser paga.
    pub site: Option<&'a str>,
}

/// Cria o link de pagamento. Um item só, com o total: desconto e quantidade fracionada não geram diferença.
pub fn cria_link(rede: &dyn Rede, base: &str, p: &PedidoDeLink) -> Result<String, FalhaDoLink> {
    let mut corpo = json!({
        "handle": p.tag,
        "items": [{ "quantity": 1, "price": p.valor, "description": p.descricao }],
        "order_nsu": p.order_nsu,
    });
    if let Some(site) = p.site {
        corpo["redirect_url"] = format!("{site}/api/volta").into();
        corpo["webhook_url"] = format!("{site}/api/aviso").into();
    }
    let (status, texto) = rede.post(&format!("{base}/links"), &[], &corpo).ok_or(FalhaDoLink::ForaDoAr)?;
    if texto.contains("external_checkout_not_enabled") {
        return Err(FalhaDoLink::CheckoutDesligado);
    }
    let v: Value = serde_json::from_str(&texto).unwrap_or_default();
    let url = ["url", "checkout_url", "link"].iter().find_map(|c| v[*c].as_str()).unwrap_or("");
    if (200..300).contains(&status) && endereco_de_pagamento(url, base) {
        return Ok(url.to_string());
    }
    eprintln!("infinitepay: criação de link recusada (status {status})");
    Err(FalhaDoLink::ForaDoAr)
}

/// O cliente é mandado para este endereço: só aceita o domínio da InfinitePay (ou o do servidor falso, nos testes).
fn endereco_de_pagamento(url: &str, base: &str) -> bool {
    if base != INFINITEPAY {
        return url.starts_with(base);
    }
    let Some(resto) = url.strip_prefix("https://") else {
        return false;
    };
    let dono = resto.split(['/', '?', '#']).next().unwrap_or("");
    dono.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && ["infinitepay.com.br", "infinitepay.io"]
            .iter()
            .any(|d| dono == *d || dono.strip_suffix(d).is_some_and(|s| s.ends_with('.')))
}

#[derive(Debug, PartialEq)]
pub enum Conferencia {
    Pago {
        valor: i64,
        valor_pago: i64,
        parcelas: i64,
        metodo: String,
    },
    NaoPago,
    ForaDoAr,
}

/// Pergunta à InfinitePay se o pagamento existe. É a única prova aceita.
pub fn confere(rede: &dyn Rede, base: &str, tag: &str, order_nsu: &str, transaction_nsu: &str, slug: &str) -> Conferencia {
    let corpo = json!({ "handle": tag, "order_nsu": order_nsu, "transaction_nsu": transaction_nsu, "slug": slug });
    let Some((status, texto)) = rede.post(&format!("{base}/payment_check"), &[], &corpo) else {
        return Conferencia::ForaDoAr;
    };
    let v: Value = serde_json::from_str(&texto).unwrap_or_default();
    match status {
        200..300 if v["paid"] == true && v["success"] != false => match v["amount"].as_i64() {
            // Vale o menor dos dois: nem cobrança barata nem cobrança paga em parte dá baixa. O pago pode vir maior, com juros.
            Some(cobrado) => Conferencia::Pago {
                valor: cobrado.min(v["paid_amount"].as_i64().unwrap_or(cobrado)),
                valor_pago: v["paid_amount"].as_i64().unwrap_or(cobrado),
                parcelas: v["installments"].as_i64().unwrap_or(1),
                metodo: if v["capture_method"] == "pix" {
                    "PIX"
                } else {
                    "Cartão de crédito"
                }
                .into(),
            },
            None => Conferencia::ForaDoAr, // sem o valor não dá para dar baixa: tenta de novo
        },
        200..300 if v["paid"] == false || v["success"] == false => Conferencia::NaoPago,
        400 | 404 | 422 => Conferencia::NaoPago,
        _ => Conferencia::ForaDoAr,
    }
}

pub struct Carta {
    pub para: String,
    pub assunto: String,
    pub paragrafos: Vec<String>,
}

pub fn envia_carta(rede: &dyn Rede, base: &str, chave: &str, remetente: &str, carta: &Carta) -> bool {
    let html: String = carta.paragrafos.iter().map(|p| format!("<p>{}</p>", escapa(p))).collect();
    let corpo = json!({
        "sender": { "name": "Orçamento e recibo", "email": remetente },
        "to": [{ "email": carta.para }],
        "subject": carta.assunto,
        "textContent": carta.paragrafos.join("\n\n"),
        "htmlContent": format!(
            "<!doctype html><html lang=\"pt-BR\"><body style=\"font:16px/1.5 sans-serif;color:#111827\">{html}</body></html>"
        ),
    });
    match rede.post(&format!("{base}/v3/smtp/email"), &[("api-key", chave)], &corpo) {
        Some((200..300, _)) => true,
        outro => {
            eprintln!("brevo: envio recusado (status {:?})", outro.map(|(s, _)| s));
            false
        }
    }
}

pub fn escapa(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn so_manda_o_cliente_para_a_infinitepay() {
        for bom in ["https://checkout.infinitepay.com.br/abc?x=1", "https://infinitepay.io/a"] {
            assert!(endereco_de_pagamento(bom, INFINITEPAY), "{bom}");
        }
        for ruim in [
            "",
            "http://checkout.infinitepay.com.br/a",
            "https://infinitepay.com.br.golpe.com/a",
            "https://golpeinfinitepay.io/",
            "https://golpe.com/infinitepay.io",
            "https://infinitepay.io@golpe.com/",
            "javascript:alert(1)",
            "https://golpe.com\\.infinitepay.io/",
        ] {
            assert!(!endereco_de_pagamento(ruim, INFINITEPAY), "{ruim}");
        }
    }
}
