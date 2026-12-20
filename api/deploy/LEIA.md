# Instalação no servidor

Uma vez só, antes do primeiro deploy com o servidor:

1. Usuário e pastas: `useradd --system --home /nonexistent --shell /usr/sbin/nologin orcamento`, `/usr/local/lib/orcamento` (root, 755) e `/var/backups/orcamento` (orcamento, 700).
2. Copiar os três arquivos do systemd para `/etc/systemd/system` e o exemplo de ambiente para `/etc/orcamento-api.env` (root, 600).
3. `bash testa-log.sh Caddyfile`. Só depois pôr o bloco no Caddy, com `caddy validate` antes do reload.
4. O script de deploy precisa conhecer o binário em `.servidor/orcamento-api`: troca, reinício, `/api/saude` e volta à versão anterior se não responder.
5. `systemctl enable` no serviço e no timer. O primeiro deploy liga o serviço.

Comandos do dia a dia, como usuário `orcamento` e com `ORCAMENTO_BANCO` apontando para o banco:

- `orcamento-api pro <e-mail> <AAAA-MM-DD>` muda a data do Pro. Serve para devolução.
- `orcamento-api backup <pasta>` faz uma cópia conferida.

Restaurar: parar o serviço, guardar o banco atual e os arquivos `-wal` e `-shm` em outra pasta, pôr a cópia no lugar com dono `orcamento` e ligar o serviço.
