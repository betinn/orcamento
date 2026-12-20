# Orçamento e recibo

Orçamento e recibo no celular, em um minuto, para mandar ao cliente pelo WhatsApp. Sem cadastro.

https://orcamento.rascunhos.app

- Sem entrar, os documentos ficam no aparelho e só o orçamento enviado por link vai para o servidor.
- Com e-mail (grátis ou Pro), documentos, clientes e dados da empresa ficam salvos na conta e aparecem em todos os aparelhos.
- Pelo link, o cliente aprova e paga. O pagamento usa a InfinitePay da própria empresa, e o recibo sai sozinho.
- O Pro libera links sem limite, logo, cor e modelos, e tira o rodapé.

## Partes

| Pasta | O que é |
| --- | --- |
| raiz, `js/`, `css/` | app e páginas públicas, sem build |
| `api/` | servidor em Rust com SQLite |
| `api/deploy/` | systemd, Caddy e build |
| `tests/` | testes do app e ambiente local com InfinitePay e Brevo falsas |

## Rodar

```
node --test
cd api && cargo test && cargo build && cd ..
node tests/servidor-falso.mjs
```

Abra http://localhost:5180. O código de entrada aparece no terminal.
Página pública nova entra no `sitemap.xml`, e arquivo novo do app entra na lista do `sw.js`. Os testes cobram os dois.
