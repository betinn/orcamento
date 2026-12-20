//! SQLite: abertura, migrações e cópia de segurança. As migrações só acrescentam, para o binário anterior continuar
//! funcionando se um deploy precisar voltar.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction, params};

const MIGRACOES: &[&str] = &[include_str!("migracoes/001.sql"), include_str!("migracoes/002.sql")];

pub fn abre(caminho: &str) -> rusqlite::Result<Connection> {
    prepara(Connection::open(caminho)?)
}

pub fn abre_na_memoria() -> rusqlite::Result<Connection> {
    prepara(Connection::open_in_memory()?)
}

fn prepara(mut c: Connection) -> rusqlite::Result<Connection> {
    c.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = FULL;
         PRAGMA foreign_keys = ON;
         PRAGMA secure_delete = ON;
         PRAGMA cache_size = -2000;",
    )?;
    let t = c.transaction()?;
    let feitas = t.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
    for (i, sql) in MIGRACOES.iter().enumerate().skip(feitas) {
        t.execute_batch(sql)?;
        t.pragma_update(None, "user_version", (i + 1) as i64)?;
    }
    t.commit()?;
    Ok(c)
}

/// Próximo número da fila de mudanças: é por ele que o app pede só o que mudou.
pub fn seq(t: &Transaction) -> rusqlite::Result<i64> {
    t.query_row("UPDATE meta SET valor = valor + 1 WHERE chave = 'seq' RETURNING valor", [], |r| {
        r.get(0)
    })
}

/// Guarda a imagem uma vez só e devolve o id.
pub fn guarda_logo(t: &Transaction, tipo: &str, dados: &[u8]) -> rusqlite::Result<i64> {
    let hash = crate::segredo::hash(&[tipo.as_bytes(), dados]);
    let ja = t
        .query_row("SELECT id FROM logos WHERE hash = ?1", [&hash], |r| r.get(0))
        .optional()?;
    if let Some(id) = ja {
        return Ok(id);
    }
    t.execute(
        "INSERT INTO logos (hash, tipo, dados) VALUES (?1, ?2, ?3)",
        params![hash, tipo, dados],
    )?;
    Ok(t.last_insert_rowid())
}

/// Copia o banco em uso para outro arquivo e confere a cópia. O conteúdo do original só é lido.
pub fn copia(origem: &str, destino: &Path) -> Result<(), String> {
    let erro = |e: rusqlite::Error| e.to_string();
    let provisorio = destino.with_extension("parcial");
    let _ = std::fs::remove_file(&provisorio);
    let c = Connection::open_with_flags(origem, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(erro)?;
    c.execute_batch("PRAGMA busy_timeout = 30000").map_err(erro)?;
    let texto = provisorio.to_str().ok_or("caminho inválido")?;
    c.execute("VACUUM INTO ?1", [texto]).map_err(erro)?;
    let copia = Connection::open_with_flags(&provisorio, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(erro)?;
    let resultado: String = copia.query_row("PRAGMA integrity_check", [], |r| r.get(0)).map_err(erro)?;
    let versao: i64 = copia.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(erro)?;
    drop(copia);
    if resultado != "ok" || versao < 1 {
        return Err(format!("a cópia não passou na conferência: {resultado}"));
    }
    std::fs::rename(&provisorio, destino).map_err(|e| e.to_string())
}

/// Cópia do dia numa pasta, guardando só as `manter` mais novas. Devolve o arquivo criado.
pub fn copia_do_dia(origem: &str, pasta: &Path, manter: usize, agora: i64) -> Result<PathBuf, String> {
    let destino = pasta.join(format!("orcamento-{}.db", crate::tempo::data_iso(agora)));
    copia(origem, &destino)?;
    let mut copias: Vec<PathBuf> = std::fs::read_dir(pasta)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let nome = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            nome.len() == "orcamento-AAAA-MM-DD.db".len() && nome.starts_with("orcamento-") && nome.ends_with(".db")
        })
        .collect();
    copias.sort();
    for velha in copias.iter().rev().skip(manter) {
        std::fs::remove_file(velha).map_err(|e| e.to_string())?;
    }
    Ok(destino)
}
