//! Servidor do Orçamento e recibo. `main.rs` cuida do HTTP e das threads; aqui cada pedido vira um [`Pedido`] e sai uma
//! [`Resposta`], então tudo é testável sem rede.
//!
//! Do app (cabeçalho `Authorization: Bearer <segredo do aparelho>`):
//!   POST   /api/empresa                      cria a empresa e devolve o segredo
//!   DELETE /api/empresa                      apaga tudo da empresa
//!   POST   /api/sincronizar                  conta, situação dos orçamentos e avisos
//!   POST   /api/copia                        manda e recebe documentos, clientes e dados (só conta com e-mail)
//!   PUT    /api/orcamentos/{doc}             publica (ou publica de novo) o orçamento
//!   GET    /api/orcamentos/{doc}             conteúdo publicado
//!   DELETE /api/orcamentos/{doc}             apaga do servidor
//!   POST   /api/orcamentos/{doc}/{ativo|aprovado|pago|desfazer}
//!   POST   /api/avisos/{id}/visto
//!   PUT    /api/tag        PUT e GET /api/aparencia
//!   POST   /api/entrar/codigo   POST /api/entrar/confirmar   POST /api/sair   POST /api/sair-dos-outros   POST /api/juntar
//!   POST   /api/pro/comprar
//!
//! Da página do cliente (`Authorization: Link <código>`, para o código não aparecer em endereço nem em log):
//!   GET /api/publico   POST /api/publico/{aberto|aprovar|pagar}
//!
//! Abertos:
//!   GET /api/saude   GET /api/planos   POST /api/aviso (InfinitePay)   GET /api/volta (retorno do pagamento)   GET /o/{código}

pub mod banco;
mod cliente;
mod conta;
pub mod conteudo;
mod copia;
pub mod imagem;
pub mod limite;
mod orcamentos;
mod pagamentos;
pub mod rede;
pub mod segredo;
pub mod tempo;

use std::collections::VecDeque;
use std::net::IpAddr;
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use limite::{Limites, chave_do_ip};
use rede::{Carta, Rede};

/// Maior corpo aceito: a logo em base64. Cada rota tem o seu teto, menor.
pub const CORPO_MAXIMO: usize = 420 * 1024;
const CORPO_COMUM: usize = 128 * 1024;

#[derive(Clone)]
pub struct Config {
    /// Endereço público, sem barra no fim.
    pub site: String,
    pub infinitepay: String,
    pub brevo: String,
    /// InfiniteTag que recebe as compras do Pro. Sem ela, a compra fica indisponível.
    pub pro_tag: Option<String>,
    pub pro_mensal: i64,
    pub pro_anual: i64,
    pub links_gratis: i64,
    pub brevo_chave: Option<String>,
    pub remetente: String,
    pub emails_por_dia: i64,
    /// Mostra o código de entrada no terminal quando não há chave da Brevo. Nunca em produção.
    pub desenvolvimento: bool,
    /// Versão publicada, para o deploy conferir que subiu a certa.
    pub versao: String,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            site: "https://orcamento.rascunhos.app".into(),
            infinitepay: rede::INFINITEPAY.into(),
            brevo: rede::BREVO.into(),
            pro_tag: None,
            pro_mensal: 1500,
            pro_anual: 14_000,
            links_gratis: 3,
            brevo_chave: None,
            remetente: "nao-responda@rascunhos.app".into(),
            emails_por_dia: 100,
            desenvolvimento: false,
            versao: "dev".into(),
        }
    }
}

pub struct Pedido<'a> {
    pub metodo: &'a str,
    /// Caminho e, se houver, a query: "/api/volta?slug=x".
    pub url: &'a str,
    pub ip: IpAddr,
    pub autorizacao: Option<&'a str>,
    pub corpo: &'a [u8],
}

#[derive(Debug)]
pub struct Resposta {
    pub status: u16,
    pub corpo: String,
    pub cabecalhos: Vec<(&'static str, String)>,
}

impl Resposta {
    fn json(status: u16, v: &Value) -> Resposta {
        Resposta {
            status,
            corpo: v.to_string(),
            cabecalhos: vec![
                ("Content-Type", "application/json; charset=utf-8".into()),
                ("Cache-Control", "no-store".into()),
            ],
        }
    }

    fn vai_para(destino: String) -> Resposta {
        Resposta {
            status: 303,
            corpo: String::new(),
            cabecalhos: vec![("Location", destino), ("Cache-Control", "no-store".into())],
        }
    }
}

/// O que impede um pedido: uma recusa com código e mensagem para a tela, ou um erro do banco.
#[derive(Debug)]
pub(crate) enum Falha {
    Recusa(u16, &'static str, String),
    Banco(rusqlite::Error),
}

impl From<rusqlite::Error> for Falha {
    fn from(e: rusqlite::Error) -> Self {
        Falha::Banco(e)
    }
}

pub(crate) fn recusa<T>(status: u16, codigo: &'static str, mensagem: impl Into<String>) -> Result<T, Falha> {
    Err(Falha::Recusa(status, codigo, mensagem.into()))
}

pub(crate) type Feito = Result<Value, Falha>;

pub(crate) const MINUTO: i64 = 60;
pub(crate) const HORA: i64 = 3600;

/// Instantes saem em milissegundos, como o `Date` do navegador usa.
pub(crate) fn ms(t: Option<i64>) -> Value {
    t.map_or(Value::Null, |t| (t * 1000).into())
}

pub struct App {
    banco: Mutex<Connection>,
    pub(crate) cfg: Config,
    pub(crate) rede: Box<dyn Rede>,
    limites: Limites,
    /// Cartas com código de entrada: ficam só na memória, porque levam o código aberto.
    pub(crate) cartas: Mutex<VecDeque<Carta>>,
    pub(crate) campainha_cartas: Condvar,
    ha_conferencia: Mutex<bool>,
    campainha_conferencia: Condvar,
    saidas: AtomicUsize,
    /// Segundos somados ao relógio. Só os testes mexem.
    pub adianta: AtomicI64,
}

/// Chamadas à InfinitePay ao mesmo tempo dentro de pedidos: sobra thread para o resto quando ela está lenta.
const SAIDAS_JUNTAS: usize = 4;

pub(crate) struct Saida<'a>(&'a AtomicUsize);

impl Drop for Saida<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl App {
    pub fn novo(banco: Connection, cfg: Config, rede: Box<dyn Rede>) -> App {
        App {
            banco: Mutex::new(banco),
            cfg,
            rede,
            limites: Limites::default(),
            cartas: Mutex::default(),
            campainha_cartas: Condvar::new(),
            ha_conferencia: Mutex::new(true),
            campainha_conferencia: Condvar::new(),
            saidas: AtomicUsize::new(0),
            adianta: AtomicI64::new(0),
        }
    }

    pub(crate) fn db(&self) -> MutexGuard<'_, Connection> {
        self.banco.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn agora(&self) -> i64 {
        let s = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64);
        s + self.adianta.load(Ordering::Relaxed)
    }

    pub(crate) fn limita(&self, tipo: &'static str, chave: &str, limite: u32, janela: i64) -> Result<(), Falha> {
        if self.limites.permite(tipo, chave, limite, janela, self.agora()) {
            return Ok(());
        }
        recusa(429, "muitas_tentativas", "Muitas tentativas. Espere um pouco e tente de novo.")
    }

    pub(crate) fn sai(&self) -> Result<Saida<'_>, Falha> {
        let antes = self.saidas.fetch_add(1, Ordering::SeqCst);
        let vaga = Saida(&self.saidas);
        if antes >= SAIDAS_JUNTAS {
            return recusa(503, "ocupado", "Muitos pedidos ao mesmo tempo. Tente de novo em instantes.");
        }
        Ok(vaga)
    }

    pub fn responde(&self, p: &Pedido) -> Resposta {
        let (caminho, query) = p.url.split_once('?').unwrap_or((p.url, ""));
        let mut r = match self.encaminha(p, caminho, query) {
            Ok(r) => r,
            Err(Falha::Recusa(status, codigo, mensagem)) => Resposta::json(status, &json!({ "erro": codigo, "mensagem": mensagem })),
            Err(Falha::Banco(e)) => {
                // O erro do SQLite traz nome de coluna, nunca o conteúdo.
                eprintln!("banco: {e}");
                Resposta::json(
                    500,
                    &json!({ "erro": "interno", "mensagem": "Não deu certo agora. Tente de novo." }),
                )
            }
        };
        // Nada do que sai daqui é para buscador, nem as respostas de erro.
        r.cabecalhos.push(("X-Robots-Tag", "noindex, nofollow".into()));
        r
    }

    fn encaminha(&self, p: &Pedido, caminho: &str, query: &str) -> Result<Resposta, Falha> {
        let ip = chave_do_ip(p.ip);
        let partes: Vec<&str> = caminho.trim_start_matches('/').split('/').collect();
        let ok = |v: Feito| v.map(|v| Resposta::json(200, &v));

        match (p.metodo, &partes[..]) {
            ("GET", ["api", "saude"]) => {
                self.db()
                    .query_row("SELECT valor FROM meta WHERE chave = 'seq'", [], |r| r.get::<_, i64>(0))?;
                return Ok(Resposta::json(200, &json!({ "ok": true, "versao": self.cfg.versao })));
            }
            // Os avisos saem todos de poucos endereços da InfinitePay: o teto é bem mais alto.
            ("POST", ["api", "aviso"]) => {
                self.limita("aviso", &ip, 1200, MINUTO)?;
                return ok(self.aviso_da_infinitepay(&corpo(p, CORPO_COMUM)?));
            }
            _ => {}
        }
        self.limita("geral", &ip, 300, MINUTO)?;
        match (p.metodo, &partes[..]) {
            ("GET" | "HEAD", ["o", codigo]) => self.pagina(codigo),
            ("GET", ["api", "volta"]) => self.volta_do_pagamento(query),
            ("GET", ["api", "planos"]) => ok(Ok(self.planos())),

            ("GET", ["api", "publico"]) => ok(self.mostra_ao_cliente(link(p)?)),
            ("POST", ["api", "publico", "aberto"]) => ok(self.cliente_abriu(link(p)?)),
            ("POST", ["api", "publico", "aprovar"]) => ok(self.cliente_aprova(link(p)?, &corpo(p, 4096)?)),
            ("POST", ["api", "publico", "pagar"]) => {
                self.limita("pagar", &ip, 20, 10 * MINUTO)?;
                ok(self.cliente_paga(link(p)?, &corpo(p, 4096)?))
            }

            ("POST", ["api", "empresa"]) => {
                self.limita("empresa", &ip, 20, 24 * HORA)?;
                ok(self.cria_empresa())
            }
            ("POST", ["api", "entrar", "codigo"]) => {
                self.limita("codigo", &ip, 10, HORA)?;
                self.limita("codigo_dia", &ip, 20, 24 * HORA)?;
                ok(self.pede_codigo(&ip, &corpo(p, 4096)?))
            }
            ("POST", ["api", "entrar", "confirmar"]) => {
                self.limita("confirmar", &ip, 30, HORA)?;
                ok(self.confirma_codigo(segredo_do(p), &corpo(p, 4096)?))
            }

            (metodo, ["api", resto @ ..]) => {
                let empresa = self.empresa_do(p)?;
                ok(match (metodo, resto) {
                    ("DELETE", ["empresa"]) => self.apaga_empresa(empresa),
                    ("POST", ["sincronizar"]) => self.sincroniza(empresa, &corpo(p, 4096)?),
                    ("POST", ["copia"]) => self.copia(empresa, &corpo(p, CORPO_MAXIMO)?),
                    ("PUT", ["orcamentos", doc]) => {
                        self.limita("publica_ip", &ip, 300, HORA)?;
                        self.publica(empresa, doc, &corpo(p, CORPO_COMUM)?)
                    }
                    ("GET", ["orcamentos", doc]) => self.le_publicado(empresa, doc),
                    ("DELETE", ["orcamentos", doc]) => self.apaga_orcamento(empresa, doc),
                    ("POST", ["orcamentos", doc, "ativo"]) => self.muda_ativo(empresa, doc, &corpo(p, 4096)?),
                    ("POST", ["orcamentos", doc, "aprovado"]) => self.empresa_aprova(empresa, doc),
                    ("POST", ["orcamentos", doc, "pago"]) => self.marca_pago(empresa, doc, &corpo(p, CORPO_COMUM)?),
                    ("POST", ["orcamentos", doc, "desfazer"]) => self.desfaz_pago(empresa, doc, &corpo(p, 4096)?),
                    ("POST", ["avisos", id, "visto"]) => self.aviso_visto(empresa, id),
                    ("PUT", ["tag"]) => self.guarda_tag(empresa, &corpo(p, 4096)?),
                    ("GET", ["aparencia"]) => self.le_aparencia(empresa),
                    ("PUT", ["aparencia"]) => self.guarda_aparencia(empresa, &corpo(p, CORPO_MAXIMO)?),
                    ("POST", ["sair"]) => self.sai_do_aparelho(p),
                    ("POST", ["sair-dos-outros"]) => self.sai_dos_outros(empresa, p),
                    ("POST", ["juntar"]) => self.junta_com_segredo(empresa, &corpo(p, 4096)?),
                    ("POST", ["pro", "comprar"]) => self.compra_pro(empresa, &corpo(p, 4096)?),
                    _ => recusa(404, "nao_existe", "Endereço inexistente."),
                })
            }
            _ => recusa(404, "nao_existe", "Endereço inexistente."),
        }
    }

    /// Quem está pedindo. O segredo tem mais de 250 bits: só o hash dele é procurado no banco.
    fn empresa_do(&self, p: &Pedido) -> Result<i64, Falha> {
        let negado = || recusa(401, "sem_acesso", "Este aparelho não está mais ligado a uma conta.");
        let Some(segredo) = segredo_do(p) else { return negado() };
        let hash = segredo::hash(&[segredo.as_bytes()]);
        let c = self.db();
        let achada: Option<i64> = c
            .prepare_cached("SELECT empresa_id FROM aparelhos WHERE segredo_hash = ?1")?
            .query_row([&hash], |r| r.get(0))
            .optional()?;
        let Some(id) = achada else { return negado() };
        c.execute(
            "UPDATE empresas SET visto_em = ?2 WHERE id = ?1 AND visto_em < ?2 - 86400",
            [id, self.agora()],
        )?;
        Ok(id)
    }

    // ---------- Trabalho de fundo ----------

    pub(crate) fn toca_conferencia(&self) {
        *self.ha_conferencia.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.campainha_conferencia.notify_one();
    }

    pub(crate) fn poe_carta(&self, carta: Carta) {
        self.cartas.lock().unwrap_or_else(|e| e.into_inner()).push_back(carta);
        self.campainha_cartas.notify_one();
    }

    /// Thread que confere pagamentos. A fila está no banco: nada se perde num reinício.
    pub fn roda_conferencias(&self) {
        let mut ultima_limpeza = 0;
        loop {
            while self.confere_um() {}
            let agora = self.agora();
            if agora - ultima_limpeza >= HORA {
                ultima_limpeza = agora;
                if let Err(e) = self.limpa() {
                    eprintln!("limpeza: {e}");
                }
            }
            let g = self.ha_conferencia.lock().unwrap_or_else(|e| e.into_inner());
            let (mut g, _) = self
                .campainha_conferencia
                .wait_timeout_while(g, Duration::from_secs(5), |ha| !*ha)
                .unwrap_or_else(|e| e.into_inner());
            *g = false;
        }
    }

    /// Thread que envia e-mails: primeiro os códigos, depois os avisos do Pro que estão no banco.
    pub fn roda_cartas(&self) {
        loop {
            self.envia_cartas();
            let g = self.cartas.lock().unwrap_or_else(|e| e.into_inner());
            if g.is_empty() {
                let _ = self.campainha_cartas.wait_timeout(g, Duration::from_secs(30));
            }
        }
    }

    /// Apaga o que passou do prazo prometido na página de privacidade.
    pub fn limpa(&self) -> rusqlite::Result<()> {
        let agora = self.agora();
        let dois_anos = tempo::mais_meses(agora, -24);
        let mut c = self.db();
        let t = c.transaction()?;
        t.execute("DELETE FROM codigos WHERE criado_em < ?1", [agora - 24 * HORA])?;
        t.execute("DELETE FROM envios WHERE dia < ?1", [tempo::dia_local(agora) - 30])?;
        t.execute(
            "DELETE FROM conferencias WHERE situacao <> 'pendente' AND criado_em < ?1",
            [agora - 30 * 24 * HORA],
        )?;
        let velhos: Vec<(i64, i64, String)> = t
            .prepare("SELECT id, empresa_id, doc_id FROM orcamentos WHERE atualizado_em < ?1")?
            .query_map([dois_anos], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<_, _>>()?;
        for (id, empresa, doc) in velhos {
            orcamentos::remove(&t, empresa, id, &doc, agora)?;
        }
        t.execute("DELETE FROM apagados WHERE em < ?1", [dois_anos])?;
        t.execute("DELETE FROM copias WHERE corpo IS NULL AND em < ?1", [dois_anos * 1000])?;
        t.execute(
            "DELETE FROM empresas WHERE email IS NULL AND visto_em < ?1
             AND NOT EXISTS (SELECT 1 FROM orcamentos o WHERE o.empresa_id = empresas.id)",
            [dois_anos],
        )?;
        t.execute(
            "DELETE FROM logos WHERE NOT EXISTS (SELECT 1 FROM versoes v WHERE v.logo_id = logos.id)
             AND NOT EXISTS (SELECT 1 FROM empresas e WHERE e.logo_id = logos.id)",
            [],
        )?;
        t.commit()
    }
}

pub(crate) fn segredo_do<'a>(p: &Pedido<'a>) -> Option<&'a str> {
    p.autorizacao?
        .strip_prefix("Bearer ")
        .map(str::trim)
        .filter(|s| (20..=100).contains(&s.len()))
}

fn link<'a>(p: &Pedido<'a>) -> Result<&'a str, Falha> {
    match p.autorizacao.and_then(|a| a.strip_prefix("Link ")).map(str::trim) {
        Some(c) if codigo_valido(c) => Ok(c),
        _ => recusa(404, "link_inexistente", "Este link não existe."),
    }
}

pub(crate) fn codigo_valido(c: &str) -> bool {
    (16..=64).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn corpo<T: DeserializeOwned>(p: &Pedido, maximo: usize) -> Result<T, Falha> {
    if p.corpo.len() > maximo {
        return recusa(413, "grande_demais", "Conteúdo grande demais.");
    }
    let dados: &[u8] = if p.corpo.is_empty() { b"{}" } else { p.corpo };
    serde_json::from_slice(dados).or_else(|_| recusa(400, "pedido_invalido", "Pedido inválido."))
}
