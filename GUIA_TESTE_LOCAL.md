# Rodar o bot e a API localmente — guia passo a passo

Este guia inicia o bot, a bridge local e o servidor HTTP em Windows. A criação
de salas requer contas conectadas e disponíveis no pool.

---

## Pré-requisito: Node.js 20 ou superior

### Windows
1. Baixe em https://nodejs.org (versão LTS)
2. Instale com as opções padrão (deixe marcado "Add to PATH")
3. Abra o **Prompt de Comando** e confirme:
   ```
   node --version
   ```
   Deve mostrar `v20.x` ou maior.

### Linux / macOS
```bash
# Ubuntu/Debian
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo bash -
sudo apt install -y nodejs

# macOS (com Homebrew)
brew install node

# conferir
node --version
```

---

## Passo 1 — Baixar o projeto

```bash
git clone https://github.com/Rg-ofc/API-SALAS-FREE-FIRE
cd API-SALAS-FREE-FIRE
```

Se não tiver git, baixe o ZIP em:
https://github.com/Rg-ofc/API-SALAS-FREE-FIRE → botão verde **Code** → **Download ZIP**
e extraia.

---

## Passo 2 — Configurar o arquivo `.env`

Configure `salasff/.env` com as credenciais dos seus próprios serviços
PostgreSQL e Redis. Não publique nem compartilhe esse arquivo. Confira estas
configurações locais:

```env
PORT=25565
BRIDGE_PORT=25566
BRIDGE_HOST=127.0.0.1
PROXY_ENABLED=false
```

Não use credenciais copiadas de documentação ou de outra instalação.

---

## Passo 3 — Instalar dependências

```bash
cd salasff
npm install
```

Pode demorar alguns minutos. Se aparecer aviso do `canvas`, ignore — só afeta
a geração de imagens das salas.

---

## Passo 4 — Iniciar bot, bridge e servidor HTTP

O bot/bridge e o servidor HTTP são processos separados. Abra duas janelas do
PowerShell e mantenha ambas abertas.

**Janela 1 — bot e bridge:**

```powershell
cd "C:\caminho\para\API-SALAS-FREE-FIRE\salasff"
npm start
```

Espere a bridge iniciar na porta `25566`.

**Janela 2 — API HTTP:**

```powershell
cd "C:\caminho\para\API-SALAS-FREE-FIRE\salasff"
$env:PORT = "25565"
npm run server
```

Espere a mensagem `Servidor iniciado em 0.0.0.0:25565`. O comando força a porta
para essa janela, mesmo se o `.env` estiver configurado com `PORT=80`.

---

## Passo 5 — Verificar o serviço e as contas

Em uma terceira janela:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:25565/health"
Invoke-RestMethod -Uri "http://127.0.0.1:25565/api/v1/status"
```

Confira `contas_online` na resposta. É necessário haver pelo menos uma conta
conectada e disponível. Se o login falhar, verifique a mensagem exibida pelo
terminal do bot; usar uma rede ou IP diferente não garante que o login funcione.

---

## Passo 6 — Criar sala

| Modo | Configuração |
|---|---|
| `1` | Full Ouro |
| `2` | Gel Infinito |
| `3` | Full Capa |
| `4` | Com Carregamento |
| `5` | Sem Carregamento |
| `6` | Full UMP normal |
| `7` | Full UMP infinito |

Para criar uma sala sem carregamento:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:25565/api/v1/create:room?key=Zeroun_Apps_API&senha=1234&modo=5"
```

O nome da sala é definido pelo modo (`Sem Carregamento` neste exemplo).
`nome=...` pode continuar sendo enviado por compatibilidade, mas é ignorado.
Também são aceitos `modo=sem_carregamento` e `modo=sem_airdrop`.

## Se você não tiver contas

O gerador sobe junto com o bot. Para gerar contas manualmente:

```bash
curl "http://127.0.0.1:3000/api/v1/gerar_contas?quantidade=5&region=BR&workers=2"
```

Depois consulte o andamento:

```bash
curl "http://127.0.0.1:3000/api/v2/status?processId=COLE_O_ID_AQUI"
```

As contas aparecem em `salasff/Contas/room-accounts.txt`.

---

## Encerrar os processos

Use `Ctrl+C` na janela do bot e na janela do servidor HTTP.

## Problemas comuns

| Erro | Causa | Solução |
|---|---|---|
| `EADDRINUSE` na porta `25565` | porta HTTP ocupada | feche o servidor anterior ou use `$env:PORT = "25567"` antes de `npm run server` |
| `EADDRINUSE` na porta `25566` | bridge já está em execução | encerre o bot duplicado com `Ctrl+C` na janela anterior |
| `ECONNREFUSED` no Postgres | sem internet ou Neon bloqueado | teste `ping google.com` |
| `npm install` falha no canvas | falta build tools | `npm install --ignore-scripts` |
| Nada acontece | contas não carregadas | confira `Contas/room-accounts.txt` |

---

## Alternativa: usar sua casa como proxy do servidor na nuvem

Se preferir manter o bot no Shard Cloud e só emprestar o IP da sua casa,
é necessário um túnel (sua internet não aceita conexões de entrada):

1. Instale **Cloudflare Tunnel** (grátis): https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/
2. Rode um proxy HTTP na sua máquina apontando para o túnel
3. No `.env` do servidor:
   ```env
   PROXY_ENABLED=true
   PROXY_HOST=seu-tunel.exemplo.com
   PROXY_PORT=443
   PROXY_USER=usuario
   PROXY_PASS=senha
   ```

Isso é mais trabalhoso e adiciona latência. Para uso local, siga os Passos 1-6.
