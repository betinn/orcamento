//! Logo: só PNG, JPEG ou WebP, reconhecido pelo conteúdo. SVG nunca entra, porque pode levar script.

pub const TAMANHO_MAXIMO: usize = 300 * 1024;
const LADO_MAXIMO: u32 = 2000;

/// Devolve o tipo quando os bytes são uma imagem aceita, com medidas razoáveis.
pub fn tipo(b: &[u8]) -> Option<&'static str> {
    if b.len() > TAMANHO_MAXIMO {
        return None;
    }
    let (tipo, (l, a)) = if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("image/png", medidas_png(b)?)
    } else if b.starts_with(&[0xff, 0xd8, 0xff]) {
        ("image/jpeg", medidas_jpeg(b)?)
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        ("image/webp", medidas_webp(b)?)
    } else {
        return None;
    };
    ((1..=LADO_MAXIMO).contains(&l) && (1..=LADO_MAXIMO).contains(&a)).then_some(tipo)
}

fn be(b: &[u8]) -> u32 {
    b.iter().fold(0, |n, x| (n << 8) | u32::from(*x))
}

fn medidas_png(b: &[u8]) -> Option<(u32, u32)> {
    if b.get(12..16)? != b"IHDR" {
        return None;
    }
    Some((be(b.get(16..20)?), be(b.get(20..24)?)))
}

fn medidas_jpeg(b: &[u8]) -> Option<(u32, u32)> {
    let mut i = 2;
    loop {
        if *b.get(i)? != 0xff {
            return None;
        }
        let marca = *b.get(i + 1)?;
        if marca == 0xff {
            i += 1;
            continue;
        }
        let tamanho = be(b.get(i + 2..i + 4)?) as usize;
        // SOF0 a SOF15 trazem as medidas, menos DHT (c4), JPG (c8) e DAC (cc).
        if (0xc0..=0xcf).contains(&marca) && !matches!(marca, 0xc4 | 0xc8 | 0xcc) {
            return Some((be(b.get(i + 7..i + 9)?), be(b.get(i + 5..i + 7)?)));
        }
        if tamanho < 2 {
            return None;
        }
        i += 2 + tamanho;
    }
}

fn medidas_webp(b: &[u8]) -> Option<(u32, u32)> {
    let le = |i: usize, n: usize| -> Option<u32> { Some(b.get(i..i + n)?.iter().rev().fold(0, |s, x| (s << 8) | u32::from(*x))) };
    match b.get(12..16)? {
        b"VP8X" => Some((le(24, 3)? + 1, le(27, 3)? + 1)),
        b"VP8L" => {
            let n = le(21, 4)?;
            Some(((n & 0x3fff) + 1, ((n >> 14) & 0x3fff) + 1))
        }
        b"VP8 " => Some((le(26, 2)? & 0x3fff, le(28, 2)? & 0x3fff)),
        _ => None,
    }
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn para_base64(b: &[u8]) -> String {
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for p in b.chunks(3) {
        let n = (u32::from(p[0]) << 16) | (u32::from(*p.get(1).unwrap_or(&0)) << 8) | u32::from(*p.get(2).unwrap_or(&0));
        for i in 0..4 {
            s.push(if i <= p.len() {
                B64[(n >> (18 - 6 * i)) as usize & 63] as char
            } else {
                '='
            });
        }
    }
    s
}

pub fn de_base64(texto: &str) -> Option<Vec<u8>> {
    let t = texto.trim_end_matches('=').as_bytes();
    if !texto.len().is_multiple_of(4) || texto.len() - t.len() > 2 {
        return None;
    }
    let mut saida = Vec::with_capacity(t.len() * 3 / 4);
    for p in t.chunks(4) {
        let mut n = 0u32;
        for c in p {
            let v = match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return None,
            };
            n = (n << 6) | u32::from(v);
        }
        n <<= 6 * (4 - p.len());
        saida.extend_from_slice(&n.to_be_bytes()[1..p.len()]);
    }
    Some(saida)
}

/// Lê `data:image/...;base64,...`. O tipo declarado é ignorado: vale o que os bytes dizem.
pub fn de_data_url(url: &str) -> Option<(&'static str, Vec<u8>)> {
    let (_, dados) = url.strip_prefix("data:image/")?.split_once(";base64,")?;
    let b = de_base64(dados)?;
    Some((tipo(&b)?, b))
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn base64_ida_e_volta() {
        for n in 0..50u8 {
            let b: Vec<u8> = (0..n).map(|x| x.wrapping_mul(37)).collect();
            assert_eq!(de_base64(&para_base64(&b)), Some(b));
        }
        assert_eq!(para_base64(b"Ma"), "TWE=");
        assert_eq!(de_base64("TW\n="), None);
    }

    #[test]
    fn so_imagem_de_verdade() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&[0, 0, 1, 0, 0, 0, 1, 0, 8, 6, 0, 0, 0]);
        assert_eq!(tipo(&png), Some("image/png"));
        let mut enorme = png.clone();
        enorme[16] = 1;
        assert_eq!(tipo(&enorme), None);
        assert_eq!(tipo(b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), None);
        assert_eq!(tipo(b"\xff\xd8\xff\xe0\0\x04ab\xff\xc0\0\x11\x08\0\x20\0\x40"), Some("image/jpeg"));
        assert_eq!(tipo(b"\xff\xd8\xff\xe0\0\0\0\0"), None);
        assert_eq!(tipo(&vec![0xff; TAMANHO_MAXIMO + 1]), None);
        let svg = format!("data:image/png;base64,{}", para_base64(b"<svg onload=alert(1)>"));
        assert!(de_data_url(&svg).is_none());
    }
}
