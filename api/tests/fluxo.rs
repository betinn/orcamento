//! As rotas de ponta a ponta, com SQLite de verdade e InfinitePay e Brevo falsas. Sem rede e sem espera: o relógio
//! dos testes anda quando o teste manda.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use orcamento_api::conteudo::Conteudo;
use orcamento_api::rede::Rede;
use orcamento_api::{App, Config, Pedido, banco, tempo};
use serde_json::{Value, json};

const DIA: i64 = 86_400;
const NADA: Value = Value::Null;

#[derive(Default)]
struct Mundo {
    /// Links criados: (tag, order_nsu, valor).
    links: Vec<(String, String, i64)>,
    /// Pagamentos que a InfinitePay reconhece: transaction_nsu (minúsculas) -> (tag, order_nsu, valor).
    pagos: HashMap<String, (String, String, i64)>,
    /// E-mails enviados: (para, assunto).
    cartas: Vec<(String, String)>,
    consultas: usize,
    infinitepay_fora: bool,
    brevo_fora: bool,
}

#[derive(Clone, Default)]
struct Falsa(Arc<Mutex<Mundo>>);

impl Rede for Falsa {
    fn post(&self, url: &str, cabecalhos: &[(&str, &str)], c: &Value) -> Option<(u16, String)> {
        let mut m = self.0.lock().unwrap();
        let t = |campo: &str| c[campo].as_str().unwrap_or("").to_string();
        if url.ends_with("/v3/smtp/email") {
            assert_eq!(cabecalhos, [("api-key", "chave-de-teste")]);
            if m.brevo_fora {
                return Some((500, String::new()));
            }
            let para = c["to"][0]["email"].as_str().unwrap().to_string();
            m.cartas.push((para, t("subject")));
            return Some((201, json!({ "messageId": "1" }).to_string()));
        }
        if m.infinitepay_fora {
            return None;
        }
        if url.ends_with("/links") {
            if t("handle") == "desligada" {
                return Some((404, json!({ "error": "external_checkout_not_enabled" }).to_string()));
            }
            assert_eq!(c["items"].as_array().unwrap().len(), 1, "um item só, com o total");
            m.links
                .push((t("handle"), t("order_nsu"), c["items"][0]["price"].as_i64().unwrap()));
            let url = format!("https://checkout.infinitepay.com.br/{}", m.links.len());
            return Some((200, json!({ "url": url }).to_string()));
        }
        assert!(url.ends_with("/payment_check"));
        m.consultas += 1;
        // Não liga para maiúsculas no transaction_nsu, como a de verdade pode não ligar.
        let r = match m.pagos.get(&t("transaction_nsu").to_lowercase()) {
            Some((tag, nsu, valor)) if *tag == t("handle") && *nsu == t("order_nsu") => json!({
                "success": true, "paid": true, "amount": valor,
                // Transação "parcial-…": cobrança do valor certo, paga só com R$ 1,00.
                "paid_amount": if t("transaction_nsu").starts_with("parcial") { 100 } else { valor + 10 },
                "installments": 1, "capture_method": "pix"
            }),
            _ => json!({ "success": false, "paid": false }),
        };
        Some((200, r.to_string()))
    }
}

struct Mesa {
    app: App,
    rede: Falsa,
}

fn config() -> Config {
    Config {
        pro_tag: Some("dono".into()),
        brevo_chave: Some("chave-de-teste".into()),
        ..Config::default()
    }
}

fn mesa_com(cfg: Config) -> Mesa {
    let rede = Falsa::default();
    let app = App::novo(banco::abre_na_memoria().unwrap(), cfg, Box::new(rede.clone()));
    let m = Mesa { app, rede };
    // Meio-dia em São Paulo, dia 10: longe das viradas de dia e de mês.
    m.vai_para(tempo::de_iso("2027-03-10T15:00:00.000Z").unwrap());
    m
}

fn mesa() -> Mesa {
    mesa_com(config())
}

impl Mesa {
    fn pede_de(&self, ip: &str, metodo: &str, url: &str, quem: &str, corpo: Value) -> (u16, Value, String) {
        let corpo = if corpo.is_null() { String::new() } else { corpo.to_string() };
        let r = self.app.responde(&Pedido {
            metodo,
            url,
            ip: ip.parse::<IpAddr>().unwrap(),
            autorizacao: Some(quem).filter(|a| !a.is_empty()),
            corpo: corpo.as_bytes(),
        });
        let destino = r
            .cabecalhos
            .iter()
            .find(|(n, _)| *n == "Location")
            .map(|(_, v)| v.clone())
            .unwrap_or_default();
        (r.status, serde_json::from_str(&r.corpo).unwrap_or(NADA), destino)
    }

    fn pede(&self, metodo: &str, url: &str, quem: &str, corpo: Value) -> (u16, Value) {
        let (s, v, _) = self.pede_de("203.0.113.7", metodo, url, quem, corpo);
        (s, v)
    }

    fn ok(&self, metodo: &str, url: &str, quem: &str, corpo: Value) -> Value {
        let (s, v) = self.pede(metodo, url, quem, corpo);
        assert_eq!(s, 200, "{metodo} {url}: {v}");
        v
    }

    fn erro(&self, metodo: &str, url: &str, quem: &str, corpo: Value) -> String {
        let (s, v) = self.pede(metodo, url, quem, corpo);
        assert!(s >= 400, "{metodo} {url} devia falhar: {v}");
        assert!(!v["mensagem"].as_str().unwrap().is_empty());
        v["erro"].as_str().unwrap().to_string()
    }

    fn empresa(&self) -> String {
        format!("Bearer {}", self.ok("POST", "/api/empresa", "", NADA)["segredo"].as_str().unwrap())
    }

    fn empresa_com_tag(&self, tag: &str) -> String {
        let e = self.empresa();
        self.ok("PUT", "/api/tag", &e, json!({ "tag": tag }));
        e
    }

    fn anda(&self, segundos: i64) {
        self.app.adianta.fetch_add(segundos, Ordering::Relaxed);
    }

    fn vai_para(&self, instante: i64) {
        self.anda(instante - self.app.agora());
    }

    fn conteudo(&self, numero: i64, valor: i64) -> Value {
        json!({
            "numero": numero, "emitidoEm": "2027-03-10T15:00:00.000Z", "cliente": { "nome": "Maria", "telefone": "" },
            "itens": [{ "descricao": "Pintura", "quantidade": 1.5, "valor": valor }], "desconto": 0, "validadeDias": 15,
            "prazo": "", "formaPagamento": "", "observacao": "",
            "empresa": { "nome": "Tintas <b>João</b>", "cpfCnpj": "", "telefone": "", "cidade": "", "pixTipo": "", "pixChave": "" }
        })
    }

    /// Publica e devolve a autorização do cliente.
    fn publica(&self, empresa: &str, doc: &str, valor: i64) -> String {
        let v = self.ok("PUT", &format!("/api/orcamentos/{doc}"), empresa, self.conteudo(1, valor));
        format!("Link {}", v["codigo"].as_str().unwrap())
    }

    fn visto(&self, link: &str) -> Value {
        self.ok("GET", "/api/publico", link, NADA)
    }

    fn aprova(&self, link: &str) {
        let corpo = json!({ "nome": "Maria", "versao": self.visto(link)["versao"] });
        self.ok("POST", "/api/publico/aprovar", link, corpo);
    }

    /// O cliente toca em "Pagar". Devolve o order_nsu da última cobrança criada.
    fn abre_pagamento(&self, link: &str) -> String {
        self.ok("POST", "/api/publico/pagar", link, json!({ "versao": self.visto(link)["versao"] }));
        self.ultimo_link().1
    }

    fn ultimo_link(&self) -> (String, String, i64) {
        self.rede.0.lock().unwrap().links.last().unwrap().clone()
    }

    /// O dinheiro entrou na InfinitePay, mas ninguém avisou ainda.
    fn entra_dinheiro(&self, tag: &str, nsu: &str, transacao: &str, valor: i64) {
        self.rede
            .0
            .lock()
            .unwrap()
            .pagos
            .insert(transacao.into(), (tag.into(), nsu.into(), valor));
    }

    fn avisa(&self, nsu: &str, transacao: &str) {
        let corpo = json!({ "invoice_slug": "abc", "amount": 1, "transaction_nsu": transacao, "order_nsu": nsu, "items": [] });
        self.ok("POST", "/api/aviso", "", corpo);
    }

    fn confere(&self) {
        while self.app.confere_um() {}
    }

    fn paga(&self, tag: &str, nsu: &str, transacao: &str, valor: i64) {
        self.entra_dinheiro(tag, nsu, transacao, valor);
        self.avisa(nsu, transacao);
        self.confere();
    }

    fn sincroniza(&self, empresa: &str) -> Value {
        self.ok("POST", "/api/sincronizar", empresa, json!({ "desde": 0 }))
    }

    fn cartas(&self) -> Vec<(String, String)> {
        self.app.envia_cartas();
        std::mem::take(&mut self.rede.0.lock().unwrap().cartas)
    }

    fn assuntos(&self) -> Vec<String> {
        self.cartas().into_iter().map(|c| c.1).collect()
    }

    /// Pede o código e devolve (pedido, código que chegou no e-mail).
    fn codigo(&self, email: &str) -> (String, String) {
        let v = self.ok("POST", "/api/entrar/codigo", "", json!({ "email": email }));
        (v["pedido"].as_str().unwrap().into(), self.assuntos()[0][..6].into())
    }

    /// Entra com e-mail. Devolve a autorização (nova ou a mesma).
    fn entra(&self, quem: &str, email: &str) -> String {
        let (pedido, codigo) = self.codigo(email);
        let v = self.ok("POST", "/api/entrar/confirmar", quem, json!({ "pedido": pedido, "codigo": codigo }));
        v["segredo"].as_str().map_or(quem.to_string(), |s| format!("Bearer {s}"))
    }

    fn compra(&self, empresa: &str, plano: &str, transacao: &str) {
        self.ok("POST", "/api/pro/comprar", empresa, json!({ "plano": plano }));
        let (tag, nsu, valor) = self.ultimo_link();
        self.paga(&tag, &nsu, transacao, valor);
    }

    fn pro_ate(&self, empresa: &str) -> i64 {
        self.sincroniza(empresa)["conta"]["proAte"].as_i64().unwrap_or(0) / 1000
    }
}

fn avisos(v: &Value) -> Vec<String> {
    v["avisos"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["tipo"].as_str().unwrap().into())
        .collect()
}

fn quantos(v: &Value) -> usize {
    v["orcamentos"].as_array().unwrap().len()
}

#[test]
fn a_conta_bate_com_a_do_app() {
    let casos: Vec<Value> = serde_json::from_str(include_str!("../../tests/contas.json")).unwrap();
    assert!(casos.len() > 50);
    for caso in casos {
        let c: Conteudo = serde_json::from_value(caso.clone()).unwrap();
        assert_eq!(c.total(), caso["total"].as_i64().unwrap(), "{caso}");
    }
}

#[test]
fn do_link_ao_recibo() {
    let m = mesa();
    let e = m.empresa_com_tag("$Tintas-Joao");
    let link = m.publica(&e, "doc-00001", 1001);

    let v = m.visto(&link);
    assert_eq!((v["situacao"].as_str(), v["total"].as_i64()), (Some("aberto"), Some(1502)));
    assert_eq!(v["pagamentoOnline"], true);
    assert_eq!(v["aparencia"]["pro"], false);

    // Ver a página ou os dados não conta como aberto. O JavaScript da página conta.
    assert_eq!(m.pede("GET", &format!("/o/{}", &link[5..]), "", NADA).0, 200);
    assert_eq!(m.sincroniza(&e)["orcamentos"][0]["abertoEm"], NADA);
    m.ok("POST", "/api/publico/aberto", &link, NADA);
    assert!(m.sincroniza(&e)["orcamentos"][0]["abertoEm"].is_i64());

    let aprova = |nome: &str| json!({ "nome": nome, "versao": 1 });
    let pagar = json!({ "versao": 1 });
    assert_eq!(m.erro("POST", "/api/publico/pagar", &link, pagar.clone()), "nao_aprovado");
    assert_eq!(m.erro("POST", "/api/publico/aprovar", &link, aprova(" ")), "sem_nome");
    m.ok("POST", "/api/publico/aprovar", &link, aprova("  Maria   Silva "));
    // Aprovar de novo não troca o nome.
    let v = m.ok("POST", "/api/publico/aprovar", &link, aprova("Outra"));
    assert_eq!(
        (v["situacao"].as_str(), v["aprovadoPor"].as_str()),
        (Some("aprovado"), Some("Maria Silva"))
    );

    let a = m.ok("POST", "/api/publico/pagar", &link, pagar.clone());
    let b = m.ok("POST", "/api/publico/pagar", &link, pagar.clone());
    assert_eq!(a, b, "o mesmo link de pagamento é reaproveitado");
    let (tag, nsu, valor) = m.ultimo_link();
    assert_eq!((tag.as_str(), valor), ("Tintas-Joao", 1502));

    m.paga(&tag, &nsu, "tx-1", 1502);
    let v = m.visto(&link);
    assert_eq!((&v["situacao"], &v["pago"]["forma"]), (&json!("pago"), &json!("PIX")));
    let recibo = v["pago"]["recibo"].clone();
    assert_eq!(recibo.as_str().unwrap().len(), "REC-0000-0000".len());
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"]["recibo"], recibo);
    assert!(avisos(&s).is_empty());

    // Aviso repetido, do mesmo jeito ou com a transação escrita de outra forma: nada muda.
    for t in ["tx-1", "TX-1", "TX1"] {
        m.avisa(&nsu, t);
    }
    m.anda(60);
    m.confere();
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"]["recibo"], recibo);
    assert!(avisos(&s).is_empty());
    assert_eq!(m.erro("POST", "/api/publico/pagar", &link, pagar), "ja_pago");
}

#[test]
fn volta_do_checkout_tambem_dispara_a_conferencia() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.entra_dinheiro("loja", &nsu, "tx-1", 1500);
    let url = format!("/api/volta?receipt_url=https%3A%2F%2Fx&order_nsu={nsu}&slug=abc&capture_method=pix&transaction_nsu=tx%2D1");
    let (s, _, destino) = m.pede_de("203.0.113.7", "GET", &url, "", NADA);
    assert_eq!(s, 303);
    assert_eq!(destino, format!("https://orcamento.rascunhos.app/o/{}#pagamento", &link[5..]));
    assert_eq!(m.visto(&link)["conferindo"], true);
    m.confere();
    assert_eq!(m.visto(&link)["situacao"], "pago");
    // Retorno inventado volta para a página inicial do site, nunca para fora.
    let url = "/api/volta?order_nsu=https://golpe.com&slug=a&transaction_nsu=b";
    let (s, _, destino) = m.pede_de("203.0.113.7", "GET", url, "", NADA);
    assert_eq!((s, destino.as_str()), (303, "https://orcamento.rascunhos.app/"));
}

#[test]
fn aviso_forjado_nao_da_baixa() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.avisa(&nsu, "inventada");
    m.avisa("outro-nsu-qualquer", "inventada");
    // Pagamento real, mas de outra conta ou de outra cobrança.
    m.entra_dinheiro("golpista", &nsu, "de-outra-conta", 1500);
    m.avisa(&nsu, "de-outra-conta");
    m.entra_dinheiro("loja", "outra-cobranca", "de-outra-cobranca", 1500);
    m.avisa(&nsu, "de-outra-cobranca");
    for _ in 0..40 {
        m.confere();
        m.anda(12 * 3600);
    }
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"], NADA);
    assert!(avisos(&s).is_empty());
    // Desiste depois de algumas tentativas, em vez de consultar para sempre.
    let consultas = || m.rede.0.lock().unwrap().consultas;
    let antes = consultas();
    assert!(antes <= 3 * 9, "{antes} consultas");
    m.anda(30 * DIA);
    m.confere();
    assert_eq!(consultas(), antes);
    assert_eq!(m.pede("POST", "/api/aviso", "", json!({ "order_nsu": nsu })).0, 400);
}

#[test]
fn muitos_avisos_falsos_nao_enchem_o_banco_nem_escondem_o_verdadeiro() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    let aviso = |t: &str| {
        let corpo = json!({ "invoice_slug": "a", "transaction_nsu": t, "order_nsu": nsu });
        m.pede("POST", "/api/aviso", "", corpo).0
    };
    assert_eq!((0..50).filter(|i| aviso(&format!("falsa{i}")) == 429).count(), 30);
    // O verdadeiro é recusado agora, a InfinitePay manda de novo, e entra quando os falsos saem da fila.
    m.entra_dinheiro("loja", &nsu, "boa", 1500);
    assert_eq!(aviso("boa"), 429);
    for _ in 0..8 {
        m.confere();
        m.anda(12 * 3600);
    }
    assert_eq!(aviso("boa"), 200);
    m.confere();
    assert_eq!(m.visto(&link)["situacao"], "pago");
}

#[test]
fn valor_menor_nao_da_baixa_e_aparece() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.paga("loja", &nsu, "tx-barata", 100);
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"], NADA);
    assert_eq!(avisos(&s), ["menor"]);
    let aviso = &s["avisos"][0];
    assert_eq!((aviso["valor"].as_i64(), aviso["cobrado"].as_i64()), (Some(100), Some(1500)));
    // O pagamento certo continua entrando depois.
    m.paga("loja", &nsu, "tx-certa", 1500);
    assert_eq!(m.visto(&link)["situacao"], "pago");
    let visto = format!("/api/avisos/{}/visto", aviso["id"]);
    m.ok("POST", &visto, &m.empresa(), NADA);
    assert_eq!(avisos(&m.sincroniza(&e)), ["menor"], "outra empresa não apaga o aviso");
    m.ok("POST", &visto, &e, NADA);
    assert!(avisos(&m.sincroniza(&e)).is_empty());
}

#[test]
fn cobranca_certa_paga_em_parte_nao_da_baixa() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.paga("loja", &nsu, "parcial-1", 1500);
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"], NADA);
    assert_eq!(avisos(&s), ["menor"]);
    let aviso = &s["avisos"][0];
    assert_eq!((aviso["valor"].as_i64(), aviso["cobrado"].as_i64()), (Some(100), Some(1500)));
    m.paga("loja", &nsu, "inteira", 1500);
    assert_eq!(m.visto(&link)["situacao"], "pago");
}

#[test]
fn segundo_pagamento_aparece_sem_segundo_recibo() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.paga("loja", &nsu, "tx-1", 1500);
    let recibo = m.visto(&link)["pago"]["recibo"].clone();
    m.paga("loja", &nsu, "tx-2", 1500);
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"]["recibo"], recibo);
    assert_eq!(avisos(&s), ["segundo"]);
}

#[test]
fn versao_antiga_paga_nao_quita_a_nova() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    let v = m.ok("PUT", "/api/orcamentos/doc-00001", &e, m.conteudo(1, 9000));
    assert_eq!(v["versao"], 2);
    assert_eq!(v["aprovadoEm"], NADA, "a versão nova pede aprovação de novo");
    assert_eq!(v["codigo"], link[5..], "o endereço não muda");
    let velha = json!({ "nome": "Maria", "versao": 1 });
    assert_eq!(m.erro("POST", "/api/publico/aprovar", &link, velha), "versao_nova");
    m.paga("loja", &nsu, "tx-1", 1500);
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"], NADA);
    assert_eq!(avisos(&s), ["versao_antiga"]);
    // A cobrança da versão nova é outra.
    m.aprova(&link);
    let novo = m.abre_pagamento(&link);
    assert_ne!(novo, nsu);
    m.paga("loja", &novo, "tx-2", 13500);
    assert_eq!(m.visto(&link)["situacao"], "pago");
    assert_eq!(m.erro("PUT", "/api/orcamentos/doc-00001", &e, m.conteudo(1, 1)), "ja_pago");
}

#[test]
fn pagamento_depois_de_vencido_desativado_ou_apagado() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let abre = |doc: &str| {
        let link = m.publica(&e, doc, 1000);
        m.aprova(&link);
        let nsu = m.abre_pagamento(&link);
        (link, nsu)
    };
    let (_, vencido) = abre("doc-vencido");
    let (link_desativado, desativado) = abre("doc-desativado");
    let (link_apagado, apagado) = abre("doc-apagado");

    m.ok("POST", "/api/orcamentos/doc-desativado/ativo", &e, json!({ "ativo": false }));
    assert_eq!(m.erro("GET", "/api/publico", &link_desativado, NADA), "link_desativado");
    let pagar = json!({ "versao": 1 });
    assert_eq!(m.erro("POST", "/api/publico/pagar", &link_desativado, pagar), "link_desativado");
    m.ok("DELETE", "/api/orcamentos/doc-apagado", &e, NADA);
    assert_eq!(m.erro("GET", "/api/publico", &link_apagado, NADA), "link_inexistente");

    m.paga("loja", &desativado, "tx-d", 1500);
    m.paga("loja", &apagado, "tx-a", 1500);
    m.anda(40 * DIA);
    m.paga("loja", &vencido, "tx-v", 1500);
    let s = m.sincroniza(&e);
    assert_eq!(avisos(&s), ["vencido", "apagado", "desativado"]);
    assert_eq!(s["avisos"][1]["rotulo"], "ORC-0001");
    assert_eq!(quantos(&s), 2);
    for o in s["orcamentos"].as_array().unwrap() {
        assert_eq!(o["pago"]["online"], true, "o dinheiro entrou: fica pago, com recibo e com o aviso");
    }
    assert_eq!(s["apagados"], json!(["doc-apagado"]));
}

#[test]
fn troca_de_tag_confere_com_a_tag_da_cobranca() {
    let m = mesa();
    let e = m.empresa_com_tag("velha");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.ok("PUT", "/api/tag", &e, json!({ "tag": "nova" }));
    assert_ne!(nsu, m.abre_pagamento(&link), "tag nova, cobrança nova");
    m.paga("velha", &nsu, "tx-1", 1500);
    assert_eq!(m.visto(&link)["situacao"], "pago");
}

#[test]
fn tag_so_e_guardada_quando_a_infinitepay_aceita() {
    let m = mesa();
    let e = m.empresa();
    let tag = |t: &str| json!({ "tag": t });
    assert_eq!(m.erro("PUT", "/api/tag", &e, tag("desligada")), "checkout_desligado");
    assert_eq!(m.erro("PUT", "/api/tag", &e, tag("com espaço")), "tag_invalida");
    m.rede.0.lock().unwrap().infinitepay_fora = true;
    assert_eq!(m.erro("PUT", "/api/tag", &e, tag("boa")), "infinitepay_fora");
    assert_eq!(m.sincroniza(&e)["conta"]["tag"], NADA);
    m.rede.0.lock().unwrap().infinitepay_fora = false;
    m.ok("PUT", "/api/tag", &e, tag("$boa"));
    assert_eq!(m.sincroniza(&e)["conta"]["tag"], "boa");
    assert_eq!(m.ultimo_link().2, 100, "validação de R$ 1,00");
    m.ok("PUT", "/api/tag", &e, tag(""));
    assert_eq!(m.sincroniza(&e)["conta"]["tag"], NADA);
}

#[test]
fn reinicio_com_conferencia_pendente_e_restauracao_da_copia() {
    let pasta = std::env::temp_dir().join(format!("orcamento-teste-{}", std::process::id()));
    std::fs::create_dir_all(&pasta).unwrap();
    let arquivo = pasta.join("banco.db");
    let caminho = arquivo.to_str().unwrap();
    let rede = Falsa::default();
    let abre = || Mesa {
        app: App::novo(banco::abre(caminho).unwrap(), config(), Box::new(rede.clone())),
        rede: rede.clone(),
    };

    let m = abre();
    let e = m.empresa_com_tag("loja");
    let mut conteudo = m.conteudo(1, 1000);
    conteudo["validadeDias"] = 0.into();
    let v = m.ok("PUT", "/api/orcamentos/doc-00001", &e, conteudo);
    let link = format!("Link {}", v["codigo"].as_str().unwrap());
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.entra_dinheiro("loja", &nsu, "tx-1", 1500);
    m.rede.0.lock().unwrap().infinitepay_fora = true;
    m.avisa(&nsu, "tx-1");
    m.confere();
    assert_eq!(m.visto(&link)["situacao"], "aprovado");

    // Cópia com o banco em uso, e o servidor cai.
    let copia = pasta.join("copia.db");
    banco::copia(caminho, &copia).unwrap();
    drop(m);

    let m = abre();
    m.rede.0.lock().unwrap().infinitepay_fora = false;
    m.anda(11);
    m.confere();
    assert_eq!(m.visto(&link)["situacao"], "pago");
    drop(m);

    // Restauração de verdade: a cópia vira o banco, o servidor sobe e a conferência pendente se resolve.
    for resto in ["banco.db-wal", "banco.db-shm"] {
        let _ = std::fs::remove_file(pasta.join(resto));
    }
    std::fs::copy(&copia, &arquivo).unwrap();
    let m = abre();
    assert_eq!(m.visto(&link)["situacao"], "aprovado");
    m.anda(11);
    m.confere();
    assert_eq!(m.visto(&link)["situacao"], "pago");
    // O app tinha visto o banco mais adiante: recebe tudo de novo.
    let s = m.ok("POST", "/api/sincronizar", &e, json!({ "desde": 999_999 }));
    assert_eq!(quantos(&s), 1);
    drop(m);

    for dia in 0..20 {
        banco::copia_do_dia(caminho, &pasta, 14, 1_800_000_000 + dia * DIA).unwrap();
    }
    let copias = std::fs::read_dir(&pasta)
        .unwrap()
        .flatten()
        .filter(|f| f.file_name().to_string_lossy().starts_with("orcamento-20"))
        .count();
    assert_eq!(copias, 14);
    std::fs::remove_dir_all(&pasta).unwrap();
}

#[test]
fn baixa_manual_e_online() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    // Marcado como pago primeiro; o pagamento online chega depois: o recibo do aparelho fica e o dinheiro aparece.
    let link = m.publica(&e, "doc-manual", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    let pago = json!({ "recibo": "REC-0005", "pagoEm": "2027-03-10T14:00:00.000Z", "forma": "Dinheiro" });
    let v = m.ok("POST", "/api/orcamentos/doc-manual/pago", &e, pago);
    assert_eq!(
        (v["pago"]["recibo"].as_str(), v["pago"]["online"].as_bool()),
        (Some("REC-0005"), Some(false))
    );
    m.paga("loja", &nsu, "tx-1", 1500);
    let s = m.sincroniza(&e);
    assert_eq!(s["orcamentos"][0]["pago"]["recibo"], "REC-0005");
    assert_eq!(avisos(&s), ["segundo"]);
    assert_eq!(s["contadores"]["REC"], 5);

    // Marcado offline, mas o online entrou antes no servidor: vale o recibo online.
    let link = m.publica(&e, "doc-online", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.paga("loja", &nsu, "tx-2", 1500);
    let online = m.visto(&link)["pago"]["recibo"].clone();
    let recibo = |r: &Value| json!({ "recibo": r });
    let v = m.ok("POST", "/api/orcamentos/doc-online/pago", &e, recibo(&json!("REC-0006")));
    assert_eq!(v["pago"]["recibo"], online);

    // Desfazer o recibo que já não vale não mexe no que vale.
    let v = m.ok("POST", "/api/orcamentos/doc-online/desfazer", &e, recibo(&json!("REC-0006")));
    assert_eq!(v["pago"]["recibo"], online);
    let v = m.ok("POST", "/api/orcamentos/doc-online/desfazer", &e, recibo(&online));
    assert_eq!(v["pago"], NADA);
    assert!(v["aprovadoEm"].is_i64());
    // O mesmo aviso de novo não ressuscita o pagamento desfeito, e o próximo "Pagar" é uma cobrança nova.
    m.avisa(&nsu, "tx-2");
    m.confere();
    assert_eq!(m.visto(&link)["situacao"], "aprovado");
    assert_ne!(m.abre_pagamento(&link), nsu);
    let falso = recibo(&json!("REC-1234-5678"));
    assert_eq!(m.erro("POST", "/api/orcamentos/doc-online/pago", &e, falso), "conteudo_invalido");
}

#[test]
fn vencido_nao_pode_ser_aprovado() {
    let m = mesa();
    let e = m.empresa();
    let link = m.publica(&e, "doc-00001", 1000);
    // Vale até o fim do 15º dia em São Paulo.
    let fim = tempo::de_iso("2027-03-26T02:59:59.000Z").unwrap();
    m.vai_para(fim - 5);
    assert_eq!(m.visto(&link)["situacao"], "aberto");
    m.vai_para(fim + 5);
    assert_eq!(m.visto(&link)["situacao"], "vencido");
    let aprova = json!({ "nome": "Maria", "versao": 1 });
    assert_eq!(m.erro("POST", "/api/publico/aprovar", &link, aprova), "vencido");
    assert_eq!(m.erro("PUT", "/api/orcamentos/doc-00001", &e, m.conteudo(1, 2000)), "vencido");
}

#[test]
fn limite_do_gratis() {
    let m = mesa();
    let e = m.empresa();
    for i in 1..=3 {
        m.publica(&e, &format!("doc-0000{i}"), 1000);
    }
    let quarto = || m.erro("PUT", "/api/orcamentos/doc-00004", &e, m.conteudo(4, 1000));
    assert_eq!(quarto(), "limite_do_mes");
    // Versão nova não gasta link. Apagar não devolve.
    m.publica(&e, "doc-00001", 2000);
    m.ok("DELETE", "/api/orcamentos/doc-00002", &e, NADA);
    assert_eq!(quarto(), "limite_do_mes");
    assert_eq!(m.sincroniza(&e)["conta"]["linksNoMes"], 3);
    m.vai_para(tempo::de_iso("2027-04-01T03:00:10.000Z").unwrap());
    let mut c = m.conteudo(4, 1000);
    c["validadeDias"] = 60.into();
    m.ok("PUT", "/api/orcamentos/doc-00004", &e, c);
    assert_eq!(m.sincroniza(&e)["conta"]["linksNoMes"], 1);
}

#[test]
fn uma_empresa_nao_alcanca_a_outra() {
    let m = mesa();
    let (a, b) = (m.empresa(), m.empresa());
    let link = m.publica(&a, "doc-00001", 1000);
    for (metodo, acao, corpo) in [
        ("GET", "", NADA),
        ("POST", "/ativo", json!({ "ativo": false })),
        ("POST", "/aprovado", NADA),
        ("POST", "/pago", json!({ "recibo": "REC-0001" })),
        ("POST", "/desfazer", json!({ "recibo": "REC-0001" })),
    ] {
        let url = format!("/api/orcamentos/doc-00001{acao}");
        assert_eq!(m.erro(metodo, &url, &b, corpo), "nao_publicado", "{url}");
    }
    m.ok("DELETE", "/api/orcamentos/doc-00001", &b, NADA);
    assert_eq!(quantos(&m.sincroniza(&b)), 0);
    assert_eq!(m.visto(&link)["situacao"], "aberto");
    // O mesmo id de documento em outra empresa é outro orçamento, com outro endereço.
    assert_ne!(m.publica(&b, "doc-00001", 1000), link);
    for ruim in ["", "Bearer curto", "Bearer 000000000000000000000000000000", &link, "Basic x"] {
        assert_eq!(m.pede("POST", "/api/sincronizar", ruim, json!({})).0, 401);
    }
    // O segredo da empresa não serve de link.
    assert_eq!(m.pede("GET", "/api/publico", &a, NADA).0, 404);
}

#[test]
fn entrada_por_email() {
    let m = mesa();
    let ana = "ana@exemplo.com";
    let confirma = |pedido: &str, codigo: &str| {
        let corpo = json!({ "pedido": pedido, "codigo": codigo });
        m.pede("POST", "/api/entrar/confirmar", "", corpo).0
    };

    // Cinco erros queimam o código, até o certo.
    let (pedido, certo) = m.codigo(ana);
    let errado = if certo == "000000" { "111111" } else { "000000" };
    for _ in 0..5 {
        assert_eq!(confirma(&pedido, errado), 422);
    }
    assert_eq!(confirma(&pedido, &certo), 422);

    // Vencido depois de 10 minutos.
    let (pedido, certo) = m.codigo(ana);
    m.anda(601);
    assert_eq!(confirma(&pedido, &certo), 422);

    // Uso único, e o código só vale com o pedido dele.
    let (pedido, certo) = m.codigo(ana);
    assert_eq!(confirma("outro-pedido", &certo), 422);
    assert_eq!(confirma(&pedido, &certo), 200);
    assert_eq!(confirma(&pedido, &certo), 422);

    // Quem não tem conta recebe a mesma resposta de quem tem, e o limite por e-mail vale para os dois.
    for email in [ana, "ninguem@exemplo.com"] {
        m.anda(3601);
        let pede = || m.pede("POST", "/api/entrar/codigo", "", json!({ "email": email }));
        for _ in 0..3 {
            let (s, v) = pede();
            assert_eq!((s, v.as_object().unwrap().len()), (200, 1));
        }
        assert_eq!(pede().1["erro"], "muitas_tentativas");
    }
}

#[test]
fn teto_diario_de_emails() {
    let m = mesa_com(Config {
        emails_por_dia: 10,
        ..config()
    });
    let pede = |i: usize| {
        let corpo = json!({ "email": format!("p{i}@exemplo.com") });
        m.pede_de(&format!("198.51.100.{i}"), "POST", "/api/entrar/codigo", "", corpo).0
    };
    assert_eq!(
        (1..=20).filter(|i| pede(*i) == 200).count(),
        8,
        "os 20% finais ficam para os avisos do Pro"
    );
    m.anda(DIA);
    assert_eq!(pede(30), 200);
    // Sem chave da Brevo, a entrada avisa que está fora e o resto funciona.
    let m = mesa_com(Config {
        brevo_chave: None,
        ..config()
    });
    let corpo = json!({ "email": "a@b.com" });
    assert_eq!(m.erro("POST", "/api/entrar/codigo", "", corpo), "email_indisponivel");
    m.publica(&m.empresa(), "doc-00001", 1000);
}

#[test]
fn entrar_em_outro_aparelho_junta_os_links() {
    let m = mesa();
    let celular = m.empresa_com_tag("loja");
    let link1 = m.publica(&celular, "doc-celular", 1000);
    assert_eq!(
        m.entra(&celular, "ana@exemplo.com"),
        celular,
        "a empresa do aparelho ganha o e-mail, com o mesmo segredo"
    );

    // Aparelho com links próprios: passam para a conta, com o mesmo endereço.
    let tablet = m.empresa();
    let link2 = m.publica(&tablet, "doc-tablet", 2000);
    let link3 = m.publica(&tablet, "doc-celular", 3000);
    m.ok("POST", "/api/orcamentos/doc-tablet/pago", &tablet, json!({ "recibo": "REC-0009" }));
    assert_eq!(m.entra(&tablet, " Ana@Exemplo.com "), tablet);
    for aparelho in [&celular, &tablet] {
        let s = m.sincroniza(aparelho);
        assert_eq!(quantos(&s), 3);
        let c = &s["conta"];
        assert_eq!((c["email"].as_str(), c["tag"].as_str()), (Some("ana@exemplo.com"), Some("loja")));
        assert_eq!(c["linksNoMes"], 3);
        assert_eq!(s["contadores"]["REC"], 9);
    }
    for l in [&link1, &link2, &link3] {
        m.visto(l);
    }

    // Aparelho vazio recebe um segredo próprio.
    let novo = m.entra("", "ana@exemplo.com");
    assert_ne!(novo, celular);
    assert_eq!(quantos(&m.sincroniza(&novo)), 3);

    // Entrar em outra conta não mistura as duas.
    let outra = m.entra(&novo, "bia@exemplo.com");
    assert_ne!(outra, novo);
    assert_eq!(quantos(&m.sincroniza(&outra)), 0);

    let entra = |quem: &str| m.pede("POST", "/api/sincronizar", quem, json!({})).0;
    m.ok("POST", "/api/sair-dos-outros", &celular, NADA);
    assert_eq!((entra(&celular), entra(&tablet), entra(&novo)), (200, 401, 401));
    m.ok("POST", "/api/sair", &celular, NADA);
    assert_eq!(entra(&celular), 401);
    assert_eq!(m.erro("POST", "/api/sair", &m.empresa(), NADA), "sem_email");
}

#[test]
fn backup_importado_junta_empresas() {
    let m = mesa();
    let segredo = |quem: &str| json!({ "segredo": quem.strip_prefix("Bearer ").unwrap_or(quem) });
    let (a, b) = (m.empresa(), m.empresa());
    let link = m.publica(&b, "doc-do-backup", 1000);
    m.ok("PUT", "/api/tag", &b, json!({ "tag": "do-backup" }));
    m.ok("POST", "/api/juntar", &a, segredo(&b));
    let s = m.sincroniza(&a);
    assert_eq!(quantos(&s), 1);
    m.visto(&link);

    // O arquivo pode ter vindo de outra pessoa: ele traz links, mas não traz a tag nem abre esta empresa.
    assert!(s["conta"]["tag"].is_null());
    assert_eq!(m.pede("POST", "/api/sincronizar", &b, json!({})).0, 401);
    assert_eq!(m.erro("POST", "/api/juntar", &a, segredo(&b)), "sem_acesso");

    // Conta com e-mail só se junta com o código do e-mail, nos dois sentidos.
    let com_email = m.entra(&m.empresa(), "ana@exemplo.com");
    assert_eq!(m.erro("POST", "/api/juntar", &a, segredo(&com_email)), "outra_conta");
    let outra = m.entra(&m.empresa(), "bia@exemplo.com");
    assert_eq!(m.erro("POST", "/api/juntar", &outra, segredo(&com_email)), "outra_conta");
    assert_eq!(m.erro("POST", "/api/juntar", &outra, segredo("nada")), "sem_acesso");
}

#[test]
fn baixa_manual_leva_a_mudanca_mesmo_vencida() {
    let m = mesa();
    let e = m.empresa();
    let link = m.publica(&e, "doc-vencido", 1000);
    m.anda(400 * DIA);
    assert_eq!(m.erro("PUT", "/api/orcamentos/doc-vencido", &e, m.conteudo(1, 2000)), "vencido");
    let pago = json!({ "recibo": "REC-0001", "conteudo": m.conteudo(1, 2000) });
    let v = m.ok("POST", "/api/orcamentos/doc-vencido/pago", &e, pago);
    assert_eq!((v["total"].as_i64(), v["pago"]["recibo"].as_str()), (Some(3000), Some("REC-0001")));
    assert_eq!(m.visto(&link)["total"], 3000);

    // Já pago: nem o conteúdo nem o recibo mudam.
    let outro = json!({ "recibo": "REC-0002", "conteudo": m.conteudo(1, 9000) });
    let v = m.ok("POST", "/api/orcamentos/doc-vencido/pago", &e, outro);
    assert_eq!((v["total"].as_i64(), v["pago"]["recibo"].as_str()), (Some(3000), Some("REC-0001")));
}

#[test]
fn uma_transacao_paga_uma_cobranca_so() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let nsus = ["doc-trans-1", "doc-trans-2"].map(|doc| {
        let link = m.publica(&e, doc, 1000);
        m.aprova(&link);
        m.abre_pagamento(&link)
    });
    // Aqui a InfinitePay de mentira confirma a mesma transação para as duas cobranças.
    for nsu in &nsus {
        m.paga("loja", nsu, "a-mesma", 1500);
    }
    let pagos = m.sincroniza(&e)["orcamentos"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|o| !o["pago"].is_null())
        .count();
    assert_eq!(pagos, 1);
}

#[test]
fn compra_vencimento_e_renovacao_do_pro() {
    let m = mesa();
    let e = m.empresa();
    let mensal = json!({ "plano": "mensal" });
    assert_eq!(m.erro("POST", "/api/pro/comprar", &e, mensal.clone()), "sem_email");
    m.entra(&e, "ana@exemplo.com");
    let outro = json!({ "plano": "vitalicio" });
    assert_eq!(m.erro("POST", "/api/pro/comprar", &e, outro), "plano_invalido");

    // Pagar R$ 1,00 por fora, com o mesmo order_nsu, não libera.
    let inicio = m.app.agora();
    let antes = m.ok("POST", "/api/pro/comprar", &e, mensal.clone());
    assert_eq!(antes, m.ok("POST", "/api/pro/comprar", &e, mensal));
    let (tag, nsu, valor) = m.ultimo_link();
    assert_eq!((tag.as_str(), valor), ("dono", 1500));
    m.paga("dono", &nsu, "barata", 100);
    assert_eq!(m.pro_ate(&e), 0);
    assert_eq!(avisos(&m.sincroniza(&e)), ["menor"]);
    m.paga("dono", &nsu, "parcial-pro", 1500);
    assert_eq!(m.pro_ate(&e), 0);

    m.paga("dono", &nsu, "certa", 1500);
    let um_mes = m.pro_ate(&e);
    assert!((um_mes - tempo::mais_meses(inicio, 1)).abs() < 60);
    assert_eq!(m.assuntos(), ["Pro ativado"]);

    // O mesmo pagamento com outra escrita não estende de novo.
    for t in ["certa", "CERTA", "cer-ta"] {
        m.avisa(&nsu, t);
    }
    m.confere();
    assert_eq!(m.pro_ate(&e), um_mes);

    // Outra transação pela mesma compra não soma tempo: a pessoa é avisada.
    m.paga("dono", &nsu, "repetida", 1500);
    assert_eq!(m.pro_ate(&e), um_mes);
    assert!(avisos(&m.sincroniza(&e)).iter().any(|a| a == "segundo"));

    // Comprar antes do fim soma ao prazo.
    m.compra(&e, "anual", "anual-1");
    let ate = tempo::mais_meses(um_mes, 12);
    assert_eq!(m.pro_ate(&e), ate);
    assert_eq!(m.assuntos(), ["Pro ativado"]);

    // Links sem limite enquanto vale.
    for i in 0..6 {
        m.publica(&e, &format!("doc-pro-{i}"), 1000);
    }

    // Avisos: 7 dias antes e no dia, um de cada. O de 7 dias não sai de madrugada.
    m.vai_para(ate - 8 * DIA);
    assert!(m.assuntos().is_empty());
    m.vai_para(ate - 7 * DIA - 9 * 3600);
    assert!(m.assuntos().is_empty());
    m.vai_para(ate - 7 * DIA);
    assert_eq!(m.assuntos(), [format!("Seu Pro vence em {}", tempo::data_br(ate))]);
    m.anda(3600);
    assert!(m.assuntos().is_empty());
    m.vai_para(ate - 2 * 3600);
    m.rede.0.lock().unwrap().brevo_fora = true;
    assert!(m.assuntos().is_empty());
    m.rede.0.lock().unwrap().brevo_fora = false;
    m.anda(601);
    assert_eq!(m.assuntos(), ["Seu Pro vence hoje"], "tenta de novo quando a Brevo falha");

    m.vai_para(ate + 3 * DIA);
    assert_eq!(m.sincroniza(&e)["conta"]["pro"], false);
    assert!(m.assuntos().is_empty());
    let agora = m.app.agora();
    m.compra(&e, "mensal", "renova");
    let diferenca = m.pro_ate(&e) - tempo::mais_meses(agora, 1);
    assert!(diferenca.abs() < 60, "vencido, conta a partir de agora");

    assert!(m.app.define_pro("ana@exemplo.com", agora - 1).unwrap());
    assert_eq!(m.sincroniza(&e)["conta"]["pro"], false);
    assert!(!m.app.define_pro("ninguem@exemplo.com", agora).unwrap());
}

#[test]
fn aparencia_so_no_pro_e_o_link_enviado_nao_muda() {
    let m = mesa();
    let e = m.empresa();
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    let visual = |logo: Value, cor: &str, modelo: &str| json!({ "logo": logo, "cor": cor, "modelo": modelo });
    let bom = visual(json!(png), "#AA3300", "faixa");
    assert_eq!(m.erro("PUT", "/api/aparencia", &e, bom.clone()), "so_no_pro");
    m.entra(&e, "ana@exemplo.com");
    m.compra(&e, "mensal", "tx-1");
    for (ruim, erro) in [
        (visual(NADA, "red;x:y", "faixa"), "aparencia_invalida"),
        (visual(NADA, "#ééé", "faixa"), "aparencia_invalida"),
        (visual(NADA, "", "outro"), "aparencia_invalida"),
        (visual(json!("data:image/svg+xml;base64,PHN2Zz4="), "", "faixa"), "logo_invalida"),
        (visual(json!("https://golpe.com/x.png"), "", "faixa"), "logo_invalida"),
    ] {
        assert_eq!(m.erro("PUT", "/api/aparencia", &e, ruim), erro);
    }
    m.ok("PUT", "/api/aparencia", &e, bom);
    assert_eq!(m.ok("GET", "/api/aparencia", &e, NADA)["logo"], png);
    let link = m.publica(&e, "doc-00001", 1000);
    let esperado = json!({ "pro": true, "logo": png, "cor": "#aa3300", "modelo": "faixa" });
    assert_eq!(m.visto(&link)["aparencia"], esperado);
    m.aprova(&link);

    // Venceu: o link enviado fica como foi, o próximo sai como grátis, e a aparência continua guardada.
    m.anda(40 * DIA);
    assert_eq!(m.visto(&link)["aparencia"], esperado);
    let mut c = m.conteudo(2, 1000);
    c["validadeDias"] = 0.into();
    let v = m.ok("PUT", "/api/orcamentos/doc-00002", &e, c);
    let novo = m.visto(&format!("Link {}", v["codigo"].as_str().unwrap()));
    let gratis = json!({ "pro": false, "logo": null, "cor": null, "modelo": "classico" });
    assert_eq!(novo["aparencia"], gratis);
    assert_eq!(m.sincroniza(&e)["conta"]["aparencia"]["modelo"], "faixa");
    m.app.limpa().unwrap();
    assert_eq!(m.ok("GET", "/api/aparencia", &e, NADA)["logo"], png);
}

#[test]
fn pagina_escapa_o_nome_e_nao_vaza_dados() {
    let m = mesa();
    let link = m.publica(&m.empresa(), "doc-00001", 1000);
    let pagina = |codigo: &str| {
        m.app.responde(&Pedido {
            metodo: "GET",
            url: &format!("/o/{codigo}"),
            ip: "203.0.113.7".parse().unwrap(),
            autorizacao: None,
            corpo: b"",
        })
    };
    let r = pagina(&link[5..]);
    assert_eq!(r.status, 200);
    assert!(r.corpo.contains("Orçamento de Tintas &lt;b&gt;João&lt;/b&gt;"));
    assert!(!r.corpo.contains("Maria") && !r.corpo.contains("{{"));
    assert_eq!(pagina("naoexistenaoexistenaoexi").status, 404);
    assert_eq!(pagina("../../etc").status, 404);
}

#[test]
fn nada_daqui_vai_para_buscador() {
    let m = mesa();
    let link = m.publica(&m.empresa(), "doc-00001", 1000);
    let certo = format!("/o/{}", &link[5..]);
    for url in [
        certo.as_str(),
        "/o/naoexistenaoexistenaoexi",
        "/api/planos",
        "/api/nada",
        "/api/volta?x=1",
        "/api/publico",
    ] {
        let r = m.app.responde(&Pedido {
            metodo: "GET",
            url,
            ip: "203.0.113.7".parse().unwrap(),
            autorizacao: None,
            corpo: b"",
        });
        let marcas: Vec<_> = r.cabecalhos.iter().filter(|(n, _)| *n == "X-Robots-Tag").collect();
        assert_eq!(marcas.len(), 1, "{url}");
        assert_eq!(marcas[0].1, "noindex, nofollow");
    }
}

#[test]
fn conteudo_invalido_e_publicacao_repetida() {
    let m = mesa();
    let e = m.empresa();
    let muda = |campo: &str, v: Value| {
        let mut c = m.conteudo(1, 1000);
        c[campo] = v;
        m.pede("PUT", "/api/orcamentos/doc-00001", &e, c).0
    };
    let item = |quantidade: f64, valor: Value| json!([{ "descricao": "a", "quantidade": quantidade, "valor": valor }]);
    assert_eq!(muda("itens", json!([])), 422);
    assert_eq!(muda("itens", item(-1.0, 100.into())), 422);
    assert_eq!(muda("itens", item(1.0, (-100).into())), 422);
    assert_eq!(muda("itens", item(1.0, 1.5.into())), 400);
    assert_eq!(muda("desconto", json!(-1)), 422);
    assert_eq!(muda("numero", json!(0)), 422);
    assert_eq!(muda("emitidoEm", json!("ontem")), 422);
    assert_eq!(muda("observacao", json!("x".repeat(5001))), 422);
    assert_eq!(muda("observacao", json!("x".repeat(200_000))), 413);
    assert_eq!(m.pede("PUT", "/api/orcamentos/a%2Fb", &e, m.conteudo(1, 1000)).0, 400);

    let publica = || m.ok("PUT", "/api/orcamentos/doc-00001", &e, m.conteudo(1, 1000));
    assert_eq!(publica(), publica(), "reenviar sem mudança não cria versão");
    let v = m.ok("GET", "/api/orcamentos/doc-00001", &e, NADA);
    assert_eq!(v["conteudo"]["itens"][0]["quantidade"], 1.5);
}

#[test]
fn apagar_tudo() {
    let m = mesa();
    let e = m.empresa_com_tag("loja");
    let link = m.publica(&e, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.ok("DELETE", "/api/empresa", &e, NADA);
    assert_eq!(m.pede("POST", "/api/sincronizar", &e, json!({})).0, 401);
    assert_eq!(m.pede("GET", "/api/publico", &link, NADA).0, 404);
    m.paga("loja", &nsu, "tx-1", 1500); // não pode travar a fila
    assert!(!m.app.confere_um());
}

#[test]
fn paginas_da_sincronizacao() {
    let m = mesa_com(Config {
        links_gratis: 1000,
        ..config()
    });
    let e = m.empresa();
    for i in 0..310 {
        m.publica(&e, &format!("doc-{i:05}"), 1000);
        m.anda(40); // dentro do limite de publicações por hora
    }
    let pede = |desde: &Value| m.ok("POST", "/api/sincronizar", &e, json!({ "desde": desde }));
    let a = pede(&json!(0));
    assert_eq!((quantos(&a), a["mais"].as_bool()), (300, Some(true)));
    let b = pede(&a["seq"]);
    assert_eq!((quantos(&b), b["mais"].as_bool()), (10, Some(false)));
    assert_eq!(quantos(&pede(&b["seq"])), 0);
}

#[test]
fn limite_por_endereco() {
    let m = mesa();
    let pede = |ip: &str| m.pede_de(ip, "GET", "/api/publico", "Link aaaaaaaaaaaaaaaaaaaaaaaa", NADA).0;
    assert_eq!((0..400).filter(|_| pede("2001:db8::1") == 429).count(), 100);
    assert_eq!(pede("2001:db8::2"), 429, "o mesmo bloco de IPv6 conta junto");
    assert_eq!(pede("2001:db8:0:1::2"), 404);
    // Os avisos da InfinitePay não dividem esse teto.
    let aviso = json!({ "order_nsu": "a", "transaction_nsu": "b", "slug": "c" });
    assert_eq!(m.pede_de("2001:db8::1", "POST", "/api/aviso", "", aviso).0, 200);
}

// ---------- Cópia na conta ----------

fn muda(tipo: &str, id: &str, base: i64, em: i64, corpo: Value) -> Value {
    json!({ "tipo": tipo, "id": id, "base": base, "em": em, "corpo": corpo })
}

impl Mesa {
    fn copia(&self, quem: &str, desde: i64, mudancas: Value) -> Value {
        self.ok("POST", "/api/copia", quem, json!({ "desde": desde, "mudancas": mudancas }))
    }

    /// Conta com dois aparelhos.
    fn dois_aparelhos(&self) -> (String, String) {
        let a = self.entra(&self.empresa(), "ana@exemplo.com");
        let b = self.entra("", "ana@exemplo.com");
        assert_ne!(a, b);
        (a, b)
    }
}

#[test]
fn copia_so_com_email_e_so_da_propria_conta() {
    let m = mesa();
    let mudanca = || json!([muda("doc", "doc-00001", 0, 1000, json!({ "x": 1 }))]);
    assert_eq!(m.pede("POST", "/api/copia", "", json!({})).0, 401);
    let sem = m.empresa();
    assert_eq!(m.erro("POST", "/api/copia", &sem, json!({ "mudancas": mudanca() })), "sem_email");

    let (a, b) = m.dois_aparelhos();
    let outra = m.entra("", "outra@exemplo.com");
    let v = m.copia(&a, 0, mudanca());
    assert_eq!(
        (v["aceitos"].as_array().unwrap().len(), v["registros"].as_array().unwrap().len()),
        (1, 0)
    );
    assert_eq!(m.copia(&b, 0, json!([]))["registros"][0]["corpo"], json!({ "x": 1 }));
    assert!(m.copia(&outra, 0, json!([]))["registros"].as_array().unwrap().is_empty());

    // Apagar a conta leva a cópia junto.
    m.ok("DELETE", "/api/empresa", &a, NADA);
    let nova = m.entra("", "ana@exemplo.com");
    assert!(m.copia(&nova, 0, json!([]))["registros"].as_array().unwrap().is_empty());
}

#[test]
fn copia_com_dois_aparelhos_mudando_o_mesmo_documento() {
    let m = mesa();
    let (a, b) = m.dois_aparelhos();
    let manda = |quem: &str, base: i64, em: i64, corpo: Value| m.copia(quem, 0, json!([muda("doc", "doc-00001", base, em, corpo)]));
    let v1 = manda(&a, 0, 1000, json!({ "v": 1 }))["aceitos"][0]["versao"].as_i64().unwrap();
    // Em cima da versão atual vale sempre, mesmo com o relógio do aparelho atrasado.
    let v2 = manda(&b, v1, 500, json!({ "v": 2 }))["aceitos"][0]["versao"].as_i64().unwrap();
    assert!(v2 > v1);
    // Em cima da versão velha: só se for mais nova. A recusa devolve o que vale.
    let r = manda(&a, v1, 400, json!({ "v": 3 }));
    assert!(r["aceitos"].as_array().unwrap().is_empty());
    assert_eq!(r["registros"][0]["corpo"], json!({ "v": 2 }));
    assert_eq!(manda(&a, v1, 2000, json!({ "v": 4 }))["aceitos"].as_array().unwrap().len(), 1);
    // O mesmo conteúdo não cria versão.
    let seq = m.copia(&b, 0, json!([]))["seq"].clone();
    manda(&b, 0, 1, json!({ "v": 4 }));
    assert_eq!(m.copia(&b, 0, json!([]))["seq"], seq);
    // Relógio adiantado não vence para sempre.
    manda(&a, 0, i64::MAX, json!({ "v": 5 }));
    m.anda(10);
    assert_eq!(
        manda(&b, 0, m.app.agora() * 1000, json!({ "v": 6 }))["aceitos"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn copia_apagada_some_dos_outros_e_so_volta_por_importacao() {
    let m = mesa();
    let (a, b) = m.dois_aparelhos();
    let agora = m.app.agora() * 1000;
    let link = m.publica(&a, "doc-00001", 1000);
    m.copia(&a, 0, json!([muda("doc", "doc-00001", 0, agora - 5000, json!({ "v": 1 }))]));
    m.copia(&a, 0, json!([muda("doc", "doc-00001", 0, agora - 1000, NADA)]));
    assert_eq!(m.copia(&b, 0, json!([]))["registros"][0]["corpo"], NADA);
    assert_eq!(m.pede("GET", "/api/publico", &link, NADA).0, 404, "o link apagado junto não abre");

    let velho = muda("doc", "doc-00001", 0, agora - 5000, json!({ "v": 1 }));
    assert!(m.copia(&b, 0, json!([velho.clone()]))["aceitos"].as_array().unwrap().is_empty());
    let mut importado = velho;
    importado["restaura"] = json!(true);
    assert_eq!(m.copia(&b, 0, json!([importado]))["aceitos"].as_array().unwrap().len(), 1);

    // A marca de apagado sai depois de dois anos. O documento, nunca.
    m.copia(&a, 0, json!([muda("doc", "doc-00002", 0, agora, NADA)]));
    m.anda(800 * DIA);
    m.app.limpa().unwrap();
    let v = m.copia(&b, 0, json!([]));
    assert_eq!(v["registros"].as_array().unwrap().len(), 1);
    assert_eq!(v["registros"][0]["id"], "doc-00001");
}

#[test]
fn copia_nao_apaga_o_que_o_cliente_pagou_depois() {
    let m = mesa();
    let (a, b) = m.dois_aparelhos();
    m.ok("PUT", "/api/tag", &a, json!({ "tag": "loja" }));
    let antes = m.app.agora() * 1000;
    m.copia(&a, 0, json!([muda("doc", "doc-00001", 0, antes, json!({ "v": 1 }))]));
    let link = m.publica(&a, "doc-00001", 1000);
    m.aprova(&link);
    let nsu = m.abre_pagamento(&link);
    m.anda(100);
    m.paga("loja", &nsu, "tx-1", 1500);
    let v = m.copia(&b, 0, json!([muda("doc", "doc-00001", 0, antes + 5000, NADA)]));
    assert_eq!(v["registros"][0]["corpo"], json!({ "v": 1 }));
    assert_eq!(m.pede("GET", "/api/publico", &link, NADA).0, 200);
}

#[test]
fn copia_em_paginas_e_com_limites() {
    let m = mesa();
    let (a, b) = m.dois_aparelhos();
    for parte in 0..3 {
        let lote: Vec<Value> = (0..150)
            .map(|i| muda("doc", &format!("doc-{parte}-{i:04}"), 0, 1000, json!({ "v": i })))
            .collect();
        assert_eq!(m.copia(&a, 0, json!(lote))["aceitos"].as_array().unwrap().len(), 150);
    }
    let (mut desde, mut vistos, mut voltas) = (0, 0, 0);
    loop {
        let v = m.copia(&b, desde, json!([]));
        vistos += v["registros"].as_array().unwrap().len();
        desde = v["seq"].as_i64().unwrap();
        voltas += 1;
        if v["mais"] == json!(false) {
            break;
        }
    }
    assert_eq!((vistos, voltas), (450, 3));
    assert_eq!(
        m.copia(&b, desde + 1, json!([]))["reinicia"],
        json!(true),
        "banco voltou de uma cópia"
    );

    for ruim in [
        muda("outro", "a", 0, 0, json!({})),
        muda("doc", "", 0, 0, json!({})),
        muda("doc", "a/b", 0, 0, json!({})),
        muda("doc", "a", 0, 0, json!([1])),
    ] {
        assert_eq!(m.erro("POST", "/api/copia", &a, json!({ "mudancas": [ruim] })), "pedido_invalido");
    }
    let grande = |n: usize| json!({ "t": "x".repeat(n) });
    assert_eq!(
        m.erro(
            "POST",
            "/api/copia",
            &a,
            json!({ "mudancas": [muda("doc", "g", 0, 0, grande(260 * 1024))] })
        ),
        "grande_demais"
    );
    let cheia = (0..200).find_map(|i| {
        let (s, v) = m.pede(
            "POST",
            "/api/copia",
            &a,
            json!({ "desde": desde, "mudancas": [muda("doc", &format!("g{i}"), 0, 0, grande(250 * 1024))] }),
        );
        (s != 200).then(|| (i, v["erro"].clone()))
    });
    assert_eq!(cheia, Some((122, json!("conta_cheia"))));
    // Apagar continua possível com a conta cheia.
    m.copia(&a, desde, json!([muda("doc", "g0", 0, 1, NADA)]));
}
