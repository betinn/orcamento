//! Limite de tentativas em memória: janela fixa por chave. Reiniciar o servidor zera as contagens, o que é aceitável:
//! os limites que custam dinheiro (links do mês, envios de e-mail por dia) ficam no banco.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;

type Janelas = HashMap<(&'static str, String), (i64, u32)>;

#[derive(Default)]
pub struct Limites {
    janelas: Mutex<Janelas>,
}

const MAXIMO_DE_CHAVES: usize = 20_000;

impl Limites {
    /// Conta uma tentativa. `false` quando passou do limite dentro da janela (em segundos).
    pub fn permite(&self, tipo: &'static str, chave: &str, limite: u32, janela: i64, agora: i64) -> bool {
        let mut m = self.janelas.lock().unwrap_or_else(|e| e.into_inner());
        if m.len() >= MAXIMO_DE_CHAVES {
            m.retain(|_, (fim, _)| *fim > agora);
            if m.len() >= MAXIMO_DE_CHAVES {
                m.clear();
            }
        }
        let e = m.entry((tipo, chave.to_string())).or_insert((agora + janela, 0));
        if e.0 <= agora {
            *e = (agora + janela, 0);
        }
        e.1 = e.1.saturating_add(1);
        e.1 <= limite
    }
}

/// No IPv6 cada casa recebe um bloco /64 inteiro: conta o bloco, não o endereço.
pub fn chave_do_ip(ip: IpAddr) -> String {
    match ip.to_canonical() {
        IpAddr::V4(v) => v.to_string(),
        IpAddr::V6(v) => {
            let s = v.segments();
            format!("{:x}:{:x}:{:x}:{:x}::", s[0], s[1], s[2], s[3])
        }
    }
}
