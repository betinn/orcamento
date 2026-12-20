//! O orçamento como o app manda. Tudo é conferido aqui, e o total é sempre recalculado.

use serde::{Deserialize, Serialize};

use crate::tempo;

const VALOR_MAXIMO: i64 = 100_000_000_000; // R$ 1 bilhão, em centavos

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Conteudo {
    pub numero: i64,
    pub emitido_em: String,
    pub cliente: Cliente,
    pub itens: Vec<Item>,
    pub desconto: i64,
    pub validade_dias: i64,
    pub prazo: String,
    pub forma_pagamento: String,
    pub observacao: String,
    pub empresa: Emissor,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Cliente {
    pub nome: String,
    pub telefone: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Item {
    pub descricao: String,
    pub quantidade: f64,
    pub valor: i64,
}

/// Quem emite, como aparece no documento.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Emissor {
    pub nome: String,
    pub cpf_cnpj: String,
    pub telefone: String,
    pub cidade: String,
    pub pix_tipo: String,
    pub pix_chave: String,
}

/// O mesmo que `Math.round` do JavaScript: meio arredonda para cima.
fn arredonda(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

impl Conteudo {
    pub fn confere(&self) -> Result<(), &'static str> {
        let curto = |s: &str, max: usize| s.chars().count() <= max;
        if !(1..=9_999_999).contains(&self.numero) {
            return Err("Número do orçamento inválido.");
        }
        if tempo::de_iso(&self.emitido_em).is_none() {
            return Err("Data do orçamento inválida.");
        }
        if self.cliente.nome.trim().is_empty() || !curto(&self.cliente.nome, 200) || !curto(&self.cliente.telefone, 60) {
            return Err("Confira o nome e o telefone do cliente.");
        }
        if self.itens.is_empty() || self.itens.len() > 200 {
            return Err("O orçamento precisa ter de 1 a 200 itens.");
        }
        for i in &self.itens {
            if !curto(&i.descricao, 1000) {
                return Err("A descrição de um item é longa demais.");
            }
            if !(i.quantidade > 0.0 && i.quantidade <= 1_000_000.0) || !(0..=VALOR_MAXIMO).contains(&i.valor) {
                return Err("Confira a quantidade e o valor dos itens.");
            }
        }
        if !(0..=VALOR_MAXIMO).contains(&self.desconto) {
            return Err("Confira o desconto.");
        }
        if !(0..=3650).contains(&self.validade_dias) {
            return Err("Confira a validade.");
        }
        if !curto(&self.prazo, 300) || !curto(&self.forma_pagamento, 100) || !curto(&self.observacao, 5000) {
            return Err("Prazo ou observação longos demais.");
        }
        let e = &self.empresa;
        if [&e.nome, &e.cpf_cnpj, &e.telefone, &e.cidade, &e.pix_tipo, &e.pix_chave]
            .iter()
            .any(|s| !curto(s, 200))
        {
            return Err("Confira os seus dados: há um campo longo demais.");
        }
        if self.soma() > VALOR_MAXIMO as f64 {
            return Err("O total passa do limite.");
        }
        Ok(())
    }

    fn soma(&self) -> f64 {
        self.itens.iter().map(|i| arredonda(i.quantidade * i.valor as f64)).sum()
    }

    /// Total em centavos, com a mesma conta do app (`totais` em js/formato.js).
    pub fn total(&self) -> i64 {
        let subtotal = self.soma() as i64;
        subtotal - self.desconto.min(subtotal)
    }

    /// Último instante em que dá para aprovar. Sem validade: `None`.
    pub fn vence_em(&self) -> Option<i64> {
        let emitido = tempo::de_iso(&self.emitido_em)?;
        (self.validade_dias > 0).then(|| tempo::fim_do_dia(tempo::dia_local(emitido) + self.validade_dias))
    }

    pub fn rotulo(&self) -> String {
        format!("ORC-{:04}", self.numero)
    }
}
