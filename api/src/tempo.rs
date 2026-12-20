//! Datas sem dependência: segundos desde 1970 (UTC) e o calendário de São Paulo, que hoje é sempre UTC-3.

pub const DIA: i64 = 86_400;
const FUSO: i64 = -3 * 3600;

/// Dia contado desde 1970-01-01 a partir de ano, mês e dia (calendário gregoriano).
fn dia_de(ano: i64, mes: i64, dia: i64) -> i64 {
    let a = if mes <= 2 { ano - 1 } else { ano };
    let era = a.div_euclid(400);
    let ano_da_era = a.rem_euclid(400);
    let dia_do_ano = (153 * (if mes > 2 { mes - 3 } else { mes + 9 }) + 2) / 5 + dia - 1;
    era * 146_097 + ano_da_era * 365 + ano_da_era / 4 - ano_da_era / 100 + dia_do_ano - 719_468
}

/// O contrário de [`dia_de`].
fn data_de(dia: i64) -> (i64, i64, i64) {
    let z = dia + 719_468;
    let era = z.div_euclid(146_097);
    let d = z.rem_euclid(146_097);
    let ano_da_era = (d - d / 1460 + d / 36_524 - d / 146_096) / 365;
    let dia_do_ano = d - (365 * ano_da_era + ano_da_era / 4 - ano_da_era / 100);
    let m = (5 * dia_do_ano + 2) / 153;
    let mes = if m < 10 { m + 3 } else { m - 9 };
    let ano = ano_da_era + era * 400 + i64::from(mes <= 2);
    (ano, mes, dia_do_ano - (153 * m + 2) / 5 + 1)
}

fn dias_no_mes(ano: i64, mes: i64) -> i64 {
    let (a, m) = if mes == 12 { (ano + 1, 1) } else { (ano, mes + 1) };
    dia_de(a, m, 1) - dia_de(ano, mes, 1)
}

/// Dia do calendário de São Paulo em que o instante cai.
pub fn dia_local(instante: i64) -> i64 {
    (instante + FUSO).div_euclid(DIA)
}

pub fn hora_local(instante: i64) -> i64 {
    (instante + FUSO).rem_euclid(DIA) / 3600
}

/// Último segundo de um dia do calendário de São Paulo.
pub fn fim_do_dia(dia: i64) -> i64 {
    (dia + 1) * DIA - 1 - FUSO
}

/// Primeiro segundo do mês de São Paulo em que o instante cai.
pub fn inicio_do_mes(instante: i64) -> i64 {
    let (ano, mes, _) = data_de(dia_local(instante));
    dia_de(ano, mes, 1) * DIA - FUSO
}

/// Soma meses do calendário, mantendo a hora. 31 de janeiro + 1 mês = 28 ou 29 de fevereiro.
pub fn mais_meses(instante: i64, meses: i64) -> i64 {
    let local = instante + FUSO;
    let (ano, mes, dia) = data_de(local.div_euclid(DIA));
    let total = ano * 12 + (mes - 1) + meses;
    let (ano, mes) = (total.div_euclid(12), total.rem_euclid(12) + 1);
    dia_de(ano, mes, dia.min(dias_no_mes(ano, mes))) * DIA + local.rem_euclid(DIA) - FUSO
}

/// "31/12/2026" no calendário de São Paulo.
pub fn data_br(instante: i64) -> String {
    let (ano, mes, dia) = data_de(dia_local(instante));
    format!("{dia:02}/{mes:02}/{ano}")
}

/// "2026-12-31" no calendário de São Paulo.
pub fn data_iso(instante: i64) -> String {
    let (ano, mes, dia) = data_de(dia_local(instante));
    format!("{ano}-{mes:02}-{dia:02}")
}

/// Fim do dia "2026-12-31" em São Paulo.
pub fn fim_do_dia_iso(texto: &str) -> Option<i64> {
    let partes: Vec<i64> = texto.split('-').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    let [ano, mes, dia] = partes[..] else { return None };
    valida(ano, mes, dia).then(|| fim_do_dia(dia_de(ano, mes, dia)))
}

fn valida(ano: i64, mes: i64, dia: i64) -> bool {
    (2000..=2100).contains(&ano) && (1..=12).contains(&mes) && dia >= 1 && dia <= dias_no_mes(ano, mes)
}

/// Lê o `toISOString()` do navegador: "2026-12-20T13:45:00.000Z".
pub fn de_iso(texto: &str) -> Option<i64> {
    let b = texto.as_bytes();
    if b.len() != 24
        || [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':'), (23, b'Z')]
            .iter()
            .any(|(i, s)| b[*i] != *s)
    {
        return None;
    }
    let n = |i: usize, f: usize| -> Option<i64> {
        if !b[i..f].iter().all(u8::is_ascii_digit) {
            return None;
        }
        Some(b[i..f].iter().fold(0, |n, d| n * 10 + i64::from(d - b'0')))
    };
    let (ano, mes, dia) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let (h, m, s) = (n(11, 13)?, n(14, 16)?, n(17, 19)?);
    (valida(ano, mes, dia) && h < 24 && m < 60 && s < 60).then(|| dia_de(ano, mes, dia) * DIA + h * 3600 + m * 60 + s)
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn calendario() {
        assert_eq!(dia_de(1970, 1, 1), 0);
        for d in (-1000..60_000).step_by(7) {
            let (a, m, dia) = data_de(d);
            assert_eq!(dia_de(a, m, dia), d);
        }
        assert_eq!(de_iso("2026-12-20T13:45:00.000Z"), Some(1_797_774_300));
        assert_eq!(de_iso("2026-02-30T13:45:00.000Z"), None);
        assert_eq!(de_iso("éééééééééééé"), None);
    }

    #[test]
    fn mes_e_fuso() {
        // 01:00 UTC de 1º de janeiro ainda é dezembro em São Paulo.
        let virada = de_iso("2027-01-01T01:00:00.000Z").unwrap();
        assert_eq!(data_br(virada), "31/12/2026");
        assert_eq!(inicio_do_mes(virada), de_iso("2026-12-01T03:00:00.000Z").unwrap());
        assert_eq!(fim_do_dia(dia_local(virada)), de_iso("2027-01-01T02:59:59.000Z").unwrap());
        assert_eq!(fim_do_dia_iso("2026-12-31"), Some(fim_do_dia(dia_local(virada))));
        let jan31 = de_iso("2027-01-31T15:00:00.000Z").unwrap();
        assert_eq!(data_br(mais_meses(jan31, 1)), "28/02/2027");
        assert_eq!(data_br(mais_meses(jan31, 12)), "31/01/2028");
        assert_eq!(data_br(mais_meses(jan31, -24)), "31/01/2025");
    }
}
