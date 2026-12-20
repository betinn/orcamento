//! orcamento-api: o servidor do Orçamento e recibo, atrás do Caddy. Comandos:
//!
//!   orcamento-api                              sobe o servidor
//!   orcamento-api backup <arquivo ou pasta>    copia o banco em uso; numa pasta, guarda as últimas 14 cópias diárias
//!   orcamento-api pro <e-mail> <AAAA-MM-DD>    define até quando vale o Pro de uma conta (devolução, cortesia)
//!   orcamento-api versao
//!
//! Configuração por variável de ambiente (valores padrão em `Config`):
//!   ORCAMENTO_ESCUTA=127.0.0.1:5100  ORCAMENTO_BANCO=orcamento.db  ORCAMENTO_SITE
//!   ORCAMENTO_PRO_TAG  ORCAMENTO_PRO_MENSAL  ORCAMENTO_PRO_ANUAL (centavos)  ORCAMENTO_LINKS_GRATIS
//!   ORCAMENTO_BREVO_CHAVE  ORCAMENTO_REMETENTE  ORCAMENTO_EMAILS_POR_DIA
//!   ORCAMENTO_DESENVOLVIMENTO=1 libera ORCAMENTO_INFINITEPAY e ORCAMENTO_BREVO (servidores falsos) e mostra o código
//!   de entrada no terminal. Sem ela, só os endereços oficiais são usados.
//!
//! O HTTP é o mínimo que o Caddy precisa: HTTP/1.1, um pedido por conexão, corpo com Content-Length. Sem runtime
//! assíncrono: um número fixo de threads e poucos MB de memória.

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use orcamento_api::rede::Internet;
use orcamento_api::{App, CORPO_MAXIMO, Config, Pedido, Resposta, banco, tempo};

const CABECALHO_MAXIMO: usize = 16 * 1024;
/// Tempo total para o pedido chegar. O Caddy junta o corpo antes de repassar, então sobra.
const ESPERA: Duration = Duration::from_secs(10);
const PILHA: usize = 512 * 1024;
const COPIAS: usize = 14;

fn env(nome: &str) -> Option<String> {
    std::env::var(nome).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn inteiro(nome: &str, padrao: i64) -> i64 {
    match env(nome).map(|v| v.parse::<i64>()) {
        None => padrao,
        Some(Ok(n)) if n >= 0 => n,
        _ => sai(&format!("{nome} precisa ser um número inteiro")),
    }
}

fn sai(mensagem: &str) -> ! {
    eprintln!("orcamento-api: {mensagem}");
    std::process::exit(1)
}

fn versao() -> &'static str {
    option_env!("ORCAMENTO_VERSAO").unwrap_or("dev")
}

fn configura() -> Config {
    let p = Config::default();
    let desenvolvimento = env("ORCAMENTO_DESENVOLVIMENTO").is_some_and(|v| v == "1");
    let externo = |nome: &str, oficial: String| match env(nome) {
        Some(v) if desenvolvimento => v.trim_end_matches('/').to_string(),
        Some(_) => sai(&format!("{nome} só vale em desenvolvimento")),
        None => oficial,
    };
    let cfg = Config {
        site: env("ORCAMENTO_SITE").map(|s| s.trim_end_matches('/').to_string()).unwrap_or(p.site),
        infinitepay: externo("ORCAMENTO_INFINITEPAY", p.infinitepay),
        brevo: externo("ORCAMENTO_BREVO", p.brevo),
        pro_tag: env("ORCAMENTO_PRO_TAG").map(|t| t.trim_start_matches('$').to_string()),
        pro_mensal: inteiro("ORCAMENTO_PRO_MENSAL", p.pro_mensal),
        pro_anual: inteiro("ORCAMENTO_PRO_ANUAL", p.pro_anual),
        links_gratis: inteiro("ORCAMENTO_LINKS_GRATIS", p.links_gratis),
        brevo_chave: env("ORCAMENTO_BREVO_CHAVE"),
        remetente: env("ORCAMENTO_REMETENTE").unwrap_or(p.remetente),
        emails_por_dia: inteiro("ORCAMENTO_EMAILS_POR_DIA", p.emails_por_dia),
        desenvolvimento,
        versao: versao().into(),
    };
    if cfg.pro_mensal < 100 || cfg.pro_anual < 100 {
        sai("o preço do Pro precisa ser de pelo menos 100 centavos");
    }
    cfg
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let caminho = env("ORCAMENTO_BANCO").unwrap_or_else(|| "orcamento.db".into());
    match args[..] {
        [] => serve(&caminho),
        ["versao"] => println!("{}", versao()),
        ["backup", destino] => copia(&caminho, Path::new(destino)),
        ["pro", email, data] => {
            let Some(ate) = tempo::fim_do_dia_iso(data) else {
                sai("a data precisa ser AAAA-MM-DD")
            };
            if !Path::new(&caminho).exists() {
                sai("banco não encontrado");
            }
            match abre(&caminho, Config::default()).define_pro(email, ate) {
                Ok(true) => println!("Pro até {data}."),
                Ok(false) => sai("não há conta com este e-mail"),
                Err(e) => sai(&e),
            }
        }
        _ => sai("uso: orcamento-api [backup <destino> | pro <e-mail> <AAAA-MM-DD> | versao]"),
    }
}

fn copia(origem: &str, destino: &Path) {
    let agora = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let feito = if destino.is_dir() {
        banco::copia_do_dia(origem, destino, COPIAS, agora)
    } else {
        banco::copia(origem, destino).map(|()| destino.to_path_buf())
    };
    match feito {
        Ok(arquivo) => println!("cópia conferida: {}", arquivo.display()),
        Err(e) => sai(&format!("cópia falhou: {e}")),
    }
}

fn abre(caminho: &str, cfg: Config) -> App {
    let so_https = !cfg.desenvolvimento;
    match banco::abre(caminho) {
        Ok(c) => App::novo(c, cfg, Box::new(Internet::nova(so_https))),
        Err(e) => sai(&format!("não abriu o banco: {e}")),
    }
}

fn serve(caminho: &str) {
    let escuta = env("ORCAMENTO_ESCUTA").unwrap_or_else(|| "127.0.0.1:5100".into());
    let app = Arc::new(abre(caminho, configura()));
    let porta = TcpListener::bind(&escuta).unwrap_or_else(|e| sai(&format!("não escutou em {escuta}: {e}")));
    eprintln!(
        "orcamento-api {} em {escuta} (compra do Pro: {}, e-mail: {})",
        versao(),
        if app.compra_ligada() { "ligada" } else { "desligada" },
        if app.email_ligado() { "ligado" } else { "desligado" },
    );
    let linha = |nome: &str| std::thread::Builder::new().name(nome.into()).stack_size(PILHA);
    let mut linhas = Vec::new();
    for _ in 0..16 {
        let (app, porta) = (app.clone(), porta.try_clone().expect("cópia da porta"));
        let trabalho = move || {
            loop {
                match porta.accept() {
                    Ok((conexao, _)) => atende(&app, conexao),
                    Err(_) => std::thread::sleep(Duration::from_millis(50)),
                }
            }
        };
        linhas.push(linha("http").spawn(trabalho).expect("thread"));
    }
    #[allow(clippy::type_complexity)]
    let fundo: [(&str, fn(&App)); 2] = [("conferencias", App::roda_conferencias), ("cartas", App::roda_cartas)];
    for (nome, f) in fundo {
        let app = app.clone();
        // Um erro inesperado não pode parar a fila de pagamentos para sempre.
        let trabalho = move || {
            loop {
                let _ = catch_unwind(AssertUnwindSafe(|| f(&app)));
                std::thread::sleep(Duration::from_secs(5));
            }
        };
        linhas.push(linha(nome).spawn(trabalho).expect("thread"));
    }
    for l in linhas {
        let _ = l.join();
    }
}

struct Cabecalho {
    metodo: String,
    url: String,
    tamanho: Option<usize>,
    em_pedacos: bool,
    espera_continuar: bool,
    autorizacao: Option<String>,
    veio_de: Option<String>,
}

fn le_cabecalho(texto: &str) -> Option<Cabecalho> {
    let mut linhas = texto.split("\r\n");
    let mut primeira = linhas.next()?.split(' ');
    let (metodo, url, http) = (primeira.next()?, primeira.next()?, primeira.next()?);
    if !http.starts_with("HTTP/1.") || !url.starts_with('/') {
        return None;
    }
    let mut c = Cabecalho {
        metodo: metodo.into(),
        url: url.into(),
        tamanho: None,
        em_pedacos: false,
        espera_continuar: false,
        autorizacao: None,
        veio_de: None,
    };
    for linha in linhas {
        let Some((nome, valor)) = linha.split_once(':') else { continue };
        let valor = valor.trim();
        match nome.trim().to_ascii_lowercase().as_str() {
            "content-length" => c.tamanho = Some(valor.parse().ok()?),
            "transfer-encoding" if valor.eq_ignore_ascii_case("chunked") => c.em_pedacos = true,
            "transfer-encoding" => return None,
            "expect" => c.espera_continuar = valor.eq_ignore_ascii_case("100-continue"),
            "authorization" => c.autorizacao = Some(valor.into()),
            "x-forwarded-for" => c.veio_de = Some(valor.into()),
            _ => {}
        }
    }
    // As duas formas de dizer o tamanho juntas é pedido malfeito.
    (!c.em_pedacos || c.tamanho.is_none()).then_some(c)
}

/// Junta um corpo mandado em pedaços ("chunked"), como alguns serviços mandam os avisos. `None` enquanto falta parte.
fn junta_pedacos(mut resto: &[u8]) -> Result<Option<Vec<u8>>, u16> {
    let mut corpo = Vec::new();
    loop {
        let Some(i) = resto.windows(2).position(|w| w == b"\r\n") else {
            return if resto.len() > 256 { Err(400) } else { Ok(None) };
        };
        let linha = std::str::from_utf8(&resto[..i]).map_err(|_| 400u16)?;
        let tamanho = linha.split(';').next().unwrap_or("").trim();
        if tamanho.is_empty() || !tamanho.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(400);
        }
        let n = usize::from_str_radix(tamanho, 16).map_err(|_| 413u16)?;
        if n == 0 {
            return Ok(Some(corpo)); // o que vier depois não interessa: a conexão é de um pedido só
        }
        if n > CORPO_MAXIMO || corpo.len() + n > CORPO_MAXIMO {
            return Err(413);
        }
        resto = &resto[i + 2..];
        if resto.len() < n + 2 {
            return Ok(None);
        }
        if &resto[n..n + 2] != b"\r\n" {
            return Err(400);
        }
        corpo.extend_from_slice(&resto[..n]);
        resto = &resto[n + 2..];
    }
}

/// Endereço real do cliente: o último do X-Forwarded-For, que é o que o Caddy pôs. Só vale vindo desta máquina.
fn ip_do_cliente(par: IpAddr, veio_de: Option<&str>) -> IpAddr {
    if !par.is_loopback() {
        return par;
    }
    veio_de
        .and_then(|v| v.rsplit(',').next())
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(par)
}

fn atende(app: &App, mut conexao: TcpStream) {
    let _ = conexao.set_nodelay(true);
    let _ = conexao.set_write_timeout(Some(ESPERA));
    let par = conexao.peer_addr().map_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED), |a| a.ip());
    let so_status = |status| Resposta {
        status,
        corpo: String::new(),
        cabecalhos: Vec::new(),
    };
    let mut sem_corpo = false;
    let resposta = match le_pedido(&mut conexao) {
        Ok((c, corpo)) => {
            sem_corpo = c.metodo == "HEAD";
            let pedido = Pedido {
                metodo: &c.metodo,
                url: &c.url,
                ip: ip_do_cliente(par, c.veio_de.as_deref()),
                autorizacao: c.autorizacao.as_deref(),
                corpo: &corpo,
            };
            // O caminho não vai para o log: pode ter o código de um link.
            catch_unwind(AssertUnwindSafe(|| app.responde(&pedido))).unwrap_or_else(|_| so_status(500))
        }
        Err(Some(status)) => so_status(status),
        Err(None) => return,
    };
    let _ = escreve(&mut conexao, &resposta, sem_corpo);
    let _ = conexao.shutdown(std::net::Shutdown::Write);
}

/// Lê um pedido. `Err(Some(status))` quando dá para responder o motivo, `Err(None)` quando a conexão morreu.
fn le_pedido(conexao: &mut TcpStream) -> Result<(Cabecalho, Vec<u8>), Option<u16>> {
    let limite = Instant::now() + ESPERA;
    let mut pedaco = [0u8; 4096];
    let mut le = |conexao: &mut TcpStream, para: &mut Vec<u8>| -> Result<(), Option<u16>> {
        let resta = limite.saturating_duration_since(Instant::now());
        if resta.is_zero() || conexao.set_read_timeout(Some(resta)).is_err() {
            return Err(None);
        }
        match conexao.read(&mut pedaco) {
            Ok(0) | Err(_) => Err(None),
            Ok(n) => {
                para.extend_from_slice(&pedaco[..n]);
                Ok(())
            }
        }
    };
    let mut dados = Vec::with_capacity(4096);
    let fim = loop {
        if let Some(i) = dados.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if dados.len() > CABECALHO_MAXIMO {
            return Err(Some(431));
        }
        le(conexao, &mut dados)?;
    };
    let texto = std::str::from_utf8(&dados[..fim]).map_err(|_| Some(400))?;
    let c = le_cabecalho(texto).ok_or(Some(400))?;
    let tamanho = c.tamanho.unwrap_or(0);
    if tamanho > CORPO_MAXIMO {
        return Err(Some(413));
    }
    let mut corpo = dados.split_off(fim + 4);
    if c.espera_continuar && (c.em_pedacos || corpo.len() < tamanho) {
        conexao.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").map_err(|_| None)?;
    }
    if c.em_pedacos {
        loop {
            if let Some(inteiro) = junta_pedacos(&corpo).map_err(Some)? {
                return Ok((c, inteiro));
            }
            if corpo.len() > 2 * CORPO_MAXIMO {
                return Err(Some(413));
            }
            le(conexao, &mut corpo)?;
        }
    }
    while corpo.len() < tamanho {
        le(conexao, &mut corpo)?;
    }
    corpo.truncate(tamanho);
    Ok((c, corpo))
}

fn motivo(status: u16) -> &'static str {
    match status {
        200 => "OK",
        303 => "See Other",
        400 => "Bad Request",
        401 => "Unauthorized",
        402 => "Payment Required",
        404 => "Not Found",
        409 => "Conflict",
        410 => "Gone",
        411 => "Length Required",
        413 => "Content Too Large",
        422 => "Unprocessable Content",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    }
}

fn escreve(conexao: &mut TcpStream, r: &Resposta, sem_corpo: bool) -> std::io::Result<()> {
    let mut saida = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        r.status,
        motivo(r.status),
        r.corpo.len()
    );
    for (nome, valor) in &r.cabecalhos {
        if !valor.contains(['\r', '\n']) {
            saida.push_str(&format!("{nome}: {valor}\r\n"));
        }
    }
    saida.push_str("\r\n");
    if !sem_corpo {
        saida.push_str(&r.corpo);
    }
    conexao.write_all(saida.as_bytes())
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn corpo_em_pedacos() {
        let junta = |s: &str| junta_pedacos(s.as_bytes()).map(|v| v.map(|v| String::from_utf8(v).unwrap()));
        let inteiro = "4\r\n{\"a\"\r\n3;x=1\r\n:1}\r\n0\r\n\r\n";
        assert_eq!(junta(inteiro), Ok(Some("{\"a\":1}".into())));
        let fim = inteiro.len() - 2;
        for i in 0..fim {
            assert_eq!(junta(&inteiro[..i]), Ok(None), "{i}");
        }
        for ruim in ["-1\r\n", "\r\n", "g\r\n", "1\r\nabc\r\n"] {
            assert_eq!(junta(ruim), Err(400), "{ruim:?}");
        }
        assert_eq!(junta("fffffff\r\n"), Err(413));
        assert_eq!(junta("ffffffffffffffffffff\r\n"), Err(413));
    }

    #[test]
    fn cabecalhos() {
        let le = |s: &str| le_cabecalho(&format!("POST /api/aviso HTTP/1.1\r\n{s}"));
        assert!(le("Transfer-Encoding: chunked").unwrap().em_pedacos);
        assert_eq!(le("Content-Length: 5").unwrap().tamanho, Some(5));
        for ruim in [
            "Transfer-Encoding: gzip, chunked",
            "Content-Length: 5\r\nTransfer-Encoding: chunked",
            "Content-Length: -1",
        ] {
            assert!(le(ruim).is_none(), "{ruim}");
        }
    }
}
