//! Sorteio e hash. O banco nunca guarda o segredo de um aparelho nem o código de e-mail, só o hash.

use std::fmt::Write;

use ring::digest;
use ring::rand::{SecureRandom, SystemRandom};

// Sem 0/O, 1/l/I, hífen e sublinhado: o WhatsApp corta ou formata esses sinais na ponta de um endereço.
const LETRAS: &[u8; 56] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxy";

fn bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    SystemRandom::new().fill(&mut b).expect("sorteio do sistema");
    b
}

fn texto(tamanho: usize) -> String {
    let mut s = String::with_capacity(tamanho);
    while s.len() < tamanho {
        for b in bytes::<32>() {
            // 224 = 4 x 56: descarta o resto para todas as letras terem a mesma chance.
            if b < 224 && s.len() < tamanho {
                s.push(LETRAS[b as usize % 56] as char);
            }
        }
    }
    s
}

/// Código do link: 24 letras, 139 bits.
pub fn codigo_do_link() -> String {
    texto(24)
}

/// Segredo do aparelho: 44 letras, 255 bits.
pub fn do_aparelho() -> String {
    texto(44)
}

/// Identificador de cobrança e de pedido de código.
pub fn identificador() -> String {
    texto(32)
}

/// Sorteia um número de 0 até `limite - 1`, sem tendência.
pub fn numero(limite: u32) -> u32 {
    let teto = u32::MAX - u32::MAX % limite;
    loop {
        let n = u32::from_le_bytes(bytes());
        if n < teto {
            return n % limite;
        }
    }
}

/// SHA-256 das partes, cada uma com o seu tamanho na frente.
pub fn hash(partes: &[&[u8]]) -> String {
    let mut c = digest::Context::new(&digest::SHA256);
    for p in partes {
        c.update(&(p.len() as u64).to_le_bytes());
        c.update(p);
    }
    c.finish().as_ref().iter().fold(String::with_capacity(64), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}
