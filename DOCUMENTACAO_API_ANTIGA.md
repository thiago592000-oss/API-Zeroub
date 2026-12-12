# API de Salas FF — Documentação real

Base URL: `https://zeroun-apps.shardweb.app`
Key pública gratuita e ilimitada: `Zeroun_Apps_API`

Criar salas nao cobra e nao consome limite de uso. A key `Zeroun_Apps_API` e criada ou
reativada automaticamente quando o banco de dados carrega. A criacao ainda
depende de contas online no pool e dos limites operacionais do jogo/servidor;
gratuito e ilimitado nao significa capacidade fisica infinita.

> **Estado do serviço:** use `/api/v1/status` para verificar o estado atual do
> bot e do pool. A disponibilidade de criação depende de contas conectadas e
> disponíveis; mensagens de erro de login podem impedir a criação.

---

## Autenticacao

Envie a key em toda requisição. Formatos aceitos:

- GET: `?oauth_key=Zeroun_Apps_API` ou `?key=Zeroun_Apps_API`
- POST: envie a key no header `Authorization` (com ou sem prefixo `Bearer`) ou no campo `oauth_key` do JSON.

---

## Execucao local no Windows

O bot/bridge e o servidor HTTP são processos separados. Abra duas janelas do
PowerShell e mantenha ambas abertas:

**Janela 1 — iniciar o bot e a bridge:**

```powershell
cd "C:\caminho\para\API-SALAS-FREE-FIRE\salasff"
npm install
npm start
```

**Janela 2 — iniciar a API HTTP:**

```powershell
cd "C:\caminho\para\API-SALAS-FREE-FIRE\salasff"
$env:PORT = "25565"
npm run server
```

O `PORT` definido nessa janela prevalece sobre o valor do `.env` apenas durante
essa sessão. Aguarde a mensagem `Servidor iniciado em 0.0.0.0:25565`. Em uma
terceira janela, confirme o serviço:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:25565/health"
```

Se a porta `25566` da bridge estiver ocupada, encerre o processo anterior do
bot antes de iniciar outro. Encerre os processos com `Ctrl+C` nas respectivas
janelas.

---

## Endpoints registrados

### Verificar key

```
GET /api/verificar-key?oauth_key=Zeroun_Apps_API
```

Resposta:
```json
{
  "sucesso": true,
  "key": "Zeroun_Apps_API",
  "nome": "API Publica - Salas Gratis",
  "ativa": true,
  "limite_usos": 0,
  "usos_totais": 0,
  "usos_restantes": "ilimitado",
  "user_id": "publico"
}
```

### Status do sistema

```
GET /api/v1/status
```

Resposta (exemplo com pool vazio):
```json
{
  "status": "OK",
  "bot_status": "offline",
  "total_contas": 0,
  "pool_total": 0,
  "contas_online": 0,
  "contas_disponiveis": 0,
  "contas_standby": 0,
  "total_salas_criadas": 0,
  "total_salas_iniciadas": 0,
  "salas_ativas_no_momento": 0,
  "contas_blacklist": 0,
  "gerador_em_andamento": false,
  "max_concurrent": 620,
  "contas": []
}
```

### Info do sistema

```
GET /api/v1/info-system
```

Retorna bots online/total, uptime e taxas de sucesso.

### Healthcheck

```
GET /health
```

Resposta: `{"status":"OK"}`

---

A key `Zeroun_Apps_API` cria salas sem cobrança ou limite de uso. A chave pública
anterior `LIVRE` é desativada automaticamente; outras keys antigas continuam
aceitas se estiverem ativas.
Endpoints antigos de pagamento, compra, saldo e saque respondem HTTP `410`
com `PAGAMENTOS_DESATIVADOS`.

## Rotas de sala (exigem contas no pool)

Estas rotas exigem uma key ativa e só funcionam com pelo menos uma conta online
no pool. Com `total_contas: 0` elas falham.

### Criar sala

```
GET /api/v1/create:room?nome=Minha%20Sala&senha=1234&modo=1
```

| Parâmetro | Obrigatório | Descrição |
|---|---|---|
| `key` | não | Padrão: `Zeroun_Apps_API` |
| `nome` | não | Nome da sala; se vazio, usa o nome do modo |
| `senha` | não | Senha numérica (padrão `00`) |
| `modo` | não | `1` a `6` ou `cs1` a `cs6` (padrão `1`) |
| `auto_start_min` | não | Minutos para iniciar sozinha (padrão 5) |
| `room_image` | não | `true`/`1` gera imagem da sala |

| Modo | Sala |
|---|---|
| `1` | Apostado Sem Carregamento |
| `2` | Apostado Com Carregamento |
| `3` | Apostado Gelo Infinito |
| `4` | Só Capa |
| `5` | Full UMP e XM8 |

Envie `nome` para personalizar a sala. Sem ele, é usado o nome do modo.

Resposta de sucesso (200):
```json
{
  "status": "SALA_CRIADA",
  "msg": "sala criada com sucesso",
  "sshash": "abc123...",
  "room_id": "123456789",
  "nome": "Full Ouro",
  "senha": "1234",
  "modoCriado": "Full Ouro",
  "room_qr_code": "...",
  "room_link": "https://ffshare.garena.com/?...",
  "auto_start_min": 5,
  "request_id": "a1b2c3d4"
}
```

Guarde o `sshash` — é o identificador da sala em todas as outras chamadas.
O `request_id` correlaciona a chamada com os logs `[CREATE:<id>]` no terminal
do bot/servidor. Em caso de falha, os logs mostram a conta selecionada, cada
tentativa e a mensagem retornada pelo jogo ou pela bridge. A linha de recusa
também registra modo, tamanho do bloco recebido, prefixo, estado da conexão,
tempo até a resposta e os campos decodificados da resposta. O pacote bruto,
chaves e senhas não são gravados nesses logs.

### Iniciar partida (dar GO) — indisponível nesta API pública

`/api/v2/start:room` não está registrado no roteador HTTP atual. O dashboard
possui a rota autenticada `/api/v1/dashboard/iniciar-sala`.


### Dar GO com confirmação das duas equipes (`.go` / `go`)

O bot entra no chat da sala do Free Fire. Quando um jogador escreve `go`, `.go`, `!go` ou `/go`
no chat da sala, o bot identifica a equipe dele e responde no chat:
`Equipe 1 confirmou para dar GO. Aguardando a Equipe 2 confirmar.`
Quando as duas equipes confirmam, a partida é iniciada automaticamente.

O mesmo fluxo vale para o Discord (`.go` no canal da sala), chamando:

```
GET /api/v2/go:room?key=Zeroun_Apps_API&sshash=SSHASH&equipe=1
```

| Parâmetro | Descrição |
|---|---|
| `sshash` | identificador da sala |
| `equipe` | `1` ou `2` (equipe de quem digitou `.go`) |
| `quem` | opcional, nome de quem confirmou (aparece nos eventos) |

Respostas: `AGUARDANDO_OUTRA_EQUIPE`, `JA_CONFIRMADA`, `INICIANDO`, `JA_INICIADA`.
`/api/v2/check:room` passa a trazer `go_confirmacoes: {equipe1, equipe2}`, e os eventos
`go_confirm` / `go_ambos` saem no webhook e em `/bridge/get-events`.

Observações:
- A equipe vem da posição do jogador na sala; ele precisa estar num slot da Equipe 1 ou 2.
- O `auto_start_min` (padrão 5) continua valendo; para esperar só o `.go`, crie a sala com `auto_start_min` alto (ex.: 14).
- `GO_CHAT=0` no `.env` desliga a leitura do chat. `CHAT_DEBUG=1` grava `salasff/chat_debug.log`.


### Modo `.cs6` — 1 de vida

`.cs6` (`modo=6`) cria a mesma sala do `.cs1` (Apostado Sem Carregamento), só que com **1 de vida**.
Usa-se como qualquer outro modo: `GET /.cs6?senha=1234` ou `GET /api/v1/create:room?modo=cs6&senha=1234`.
No jogo o nome da sala aparece como `1 de Vida` (se você não passar `nome`).

A config desse modo fica em `salasff/cs6_config.json`. Preencha **um** dos dois campos:

```json
{ "campos": { "NN": 1 }, "config_hex": "" }
```

- `campos`: número do campo de vida → valor, aplicado em cima da config do `.cs1` (`NN` = número do campo de vida).
- `config_hex`: config completa capturada de uma sala criada no jogo com 1 de vida (substitui `campos`).

Enquanto o arquivo estiver vazio, `.cs6` responde HTTP `503` `MODO_NAO_CONFIGURADO` e não cria sala. Para descobrir o
número do campo de vida, veja a seção abaixo (`node decodificar_config.js`). O `.cs6` não pode ser usado como `base`
de modo salvo de filho (use `1` a `5`).

### Painel web (`/criar`)

Abrindo `https://SEU-SUBDOMINIO/criar` no **navegador** aparece um painel só da **vida da sala** (o mesmo vale para
`/painel`). Quem chama `/criar` por código (bot, app, `curl`) continua recebendo o JSON do menu de modos, como antes.

No painel você informa a **vida**, o **número do campo de vida** (o jogo manda os campos só com número), a senha e o nome. A key usada é a padrão (`Zeroun_Apps_API`), sem campo na tela:
- **Criar sala** cria uma sala `.cs1` com `campos={"NN": vida}` (usa `create:room`, então valem a mesma key e as mesmas regras).
  Para descobrir o número do campo, teste números diferentes e veja no jogo qual sala veio com a vida certa; os números
  já testados ficam listados.
- **Salvar como .cs6** grava o campo e a vida em `salasff/cs6_config.json` — vale na hora, sem reiniciar. Não pede token:
  sem token de administrador a rota só aceita **um** campo numérico (o de vida, vida de 1 a 99999). Com o token de
  administrador (`Authorization: Bearer <token>`) aceita qualquer conjunto de `campos`.
- **Criar sala .cs6 salvo** testa o `/.cs6` com a config gravada.

Rota do salvar (a que o painel usa): `POST /api/v1/painel/salvar-modo` com corpo
`{"modo":"cs6","campos":{"NN":1}}`. Se os campos forem inválidos, nada é gravado e volta HTTP `400`.

### Salas personalizadas (qualquer configuração)

A config da sala é um conjunto de campos numerados. Você parte de um modo base (`modo=1..5`) e troca
qualquer campo, ou usa uma config completa capturada do jogo.

```
GET /api/v2/config:modo?base=5            -> lista os campos (número/valor) da config base
GET /api/v1/create:room?modo=5&senha=1234&campos={"14":123,"22":"hex:0f06"}
GET /api/v1/create:room?perfil=meu_modo&senha=1234
GET /api/v1/create:room?config_hex=3008380140...&senha=1234
```

| Parâmetro | Descrição |
|---|---|
| `campos` | JSON `{numero_do_campo: valor}`. Valor: número, `"hex:..."` (bytes) ou texto. `null` remove o campo; lista `[..]` para campos repetidos |
| `perfil` | nome de um perfil salvo em `salasff/modos_custom.json` (`base`/`config_hex` + `campos`) |
| `config_hex` | config completa em hex (o mesmo "PARTE CONFIG HEX" do `descriptografar_wireshark.js`) |

Como descobrir qual campo muda vida, velocidade etc.: crie duas salas no jogo mudando UMA opção,
capture as duas, rode `node decodificar_config.js <config_hex>` em cada uma e veja qual campo mudou.
Depois salve o resultado em `modos_custom.json` com o nome que quiser.


### APIs filho (revenda)

Você gera uma key para cada revendedor ("filho"), define quanto ele paga por sala e quanto de saldo tem.
Quando o filho cria uma sala com a key dele, o valor é descontado do saldo; se a criação falhar, o valor volta.
Se o saldo acabar, a API responde HTTP `402` com `status: SALDO_INSUFICIENTE` e `msg: "API sem saldo"`. Os valores são em reais.

**Administração (para o seu bot)** — envie o token de administrador no header `Authorization: Bearer <token>`.
O token vem de `FILHOS_ADMIN_TOKEN` no `.env`; se não existir, é gerado na primeira subida e salvo em
`salasff/DB_SYSTEM/filhos_admin_token.txt`.

| Rota | Parâmetros |
|---|---|
| `/api/v1/filhos-admin/criar` | `nome`, `dono` (id do Discord), `preco_sala`, `saldo` — devolve a key `ZEROUN_...` |
| `/api/v1/filhos-admin/listar` | — |
| `/api/v1/filhos-admin/info` | `key_filho` |
| `/api/v1/filhos-admin/editar` | `key_filho` + `nome`, `dono`, `preco_sala`, `ativa` (`true`/`false`) |
| `/api/v1/filhos-admin/saldo-add` | `key_filho`, `valor`, `obs` |
| `/api/v1/filhos-admin/saldo-remover` | `key_filho`, `valor`, `obs` |
| `/api/v1/filhos-admin/extrato` | `key_filho`, `limite` |
| `/api/v1/filhos-admin/excluir` | `key_filho` |

**Para o filho** (usa a key dele em `key=` ou no header `Authorization`):
`/api/v1/filho/saldo` (saldo e preço por sala), `/api/v1/filho/extrato`, e todas as rotas normais de sala
(`create:room`, `check:room`, `go:room`...). A resposta de `create:room` traz `preco_cobrado` e `saldo_restante`.

Opções no `.env`: `CUSTOM_SO_FILHO=1` restringe salas customizadas a keys de filho; `EXIGIR_KEY_FILHO=1` bloqueia a key pública gratuita na criação de salas (só keys de filho criam).
O pagamento do filho para você (Pix etc.) fica no seu bot: ao receber, ele chama `saldo-add`.

#### Modos customizados do filho

Quem tem a key de uma API filho (`ZEROUN_...`) pode **criar, salvar, editar e apagar os próprios modos**.
Cada modo parte de um modo base (`1` a `5`, ou `cs1` a `cs5`) e troca qualquer campo da config da sala.
Os modos ficam salvos no próprio filho (`DB_SYSTEM/filhos.json`) — um filho não enxerga o modo do outro.
Limite: 50 modos por filho.

**Regra:** criar sala com `perfil`, `campos` ou `config_hex` continua funcionando com qualquer key (inclusive a do
seu bot). Para restringir a customização só a keys de filho, ponha `CUSTOM_SO_FILHO=1` no `.env` — aí as outras keys
recebem HTTP `403` `CUSTOM_SO_FILHO`. Os modos **salvos** (rotas abaixo) existem só para keys de filho.

**Rotas do filho** (key em `key=` ou no header `Authorization`):

| Rota | Parâmetros |
|---|---|
| `/api/v1/filho/modo-salvar` | `id` (a-z, 0-9, `_`, `-`; até 32), `nome`, `base` (1–5, padrão 1), `campos` (JSON) ou `config_hex` — cria o modo, ou atualiza se o `id` já existir |
| `/api/v1/filho/modos` | — lista os modos salvos |
| `/api/v1/filho/modo-info` | `id` |
| `/api/v1/filho/modo-excluir` | `id` |

O modo só é salvo se a config montada for válida; se o `campos` tiver erro, nada é gravado e volta HTTP `400`.

Exemplo — salvar e usar:

```
GET /api/v1/filho/modo-salvar?key=ZEROUN_xxx&id=vida_alta&nome=Vida%20Alta&base=5&campos={"14":123}
GET /api/v1/create:room?key=ZEROUN_xxx&perfil=vida_alta&senha=1234
```

Se existir um modo do filho com o mesmo `id` de um perfil global (`modos_custom.json`), vale o do filho.
Para descobrir os números dos campos: `GET /api/v2/config:modo?key=ZEROUN_xxx&base=5` (a resposta também traz `meus_modos`).
O custo da sala é o mesmo de qualquer sala (`preco_sala`); salvar modo não cobra nada.

**Rotas do administrador (para o seu bot)**, com o token de admin, para gerenciar os modos de qualquer filho:

| Rota | Parâmetros |
|---|---|
| `/api/v1/filhos-admin/modo-salvar` | `key_filho`, `id`, `nome`, `base`, `campos` ou `config_hex` |
| `/api/v1/filhos-admin/modos` | `key_filho` |
| `/api/v1/filhos-admin/modo-excluir` | `key_filho`, `id` |

### Expulsar jogador — indisponível nesta API pública

`/api/v2/expulsar-player` não está registrado no roteador HTTP atual.

### Consultar sala

`/api/v2/check:room` está registrado. `/api/v2/info:room` não está registrado
no roteador HTTP atual.

```
GET /api/v2/check:room?key=Zeroun_Apps_API&sshash=SSHASH
```

Resposta:
```json
{
  "status_atual": "ESPERANDO_COMECAR",
  "roomId": "123456789",
  "totalPlayers": 3,
  "bot_conectado": true,
  "partida_iniciada": false,
  "aguardando_reconexao": false
}
```

### Cancelar sala

```
GET /api/v2/cancel:room?key=Zeroun_Apps_API&sshash=SSHASH
```

### Resultado da partida

```
GET /api/v2/result:room?key=Zeroun_Apps_API&sshash=SSHASH
```

Retorna placar, vencedor e estatísticas.

---

## Gerador de contas

Serviço interno, escuta apenas em `127.0.0.1:3000` (não exposto publicamente).
Sobe automaticamente junto com o bot.

```
GET http://127.0.0.1:3000/health
GET http://127.0.0.1:3000/api/v1/gerar_contas?quantidade=30&workers=10&region=BR
GET http://127.0.0.1:3000/api/v2/status?processId=UUID
GET http://127.0.0.1:3000/api/v2/download-accounts?processId=UUID
```

As contas geradas são salvas em `salasff/Contas/room-accounts.txt`, no formato
`uid:senha`, uma por linha.

O bot chama esse gerador automaticamente quando detecta contas mortas na
blacklist (controlado por `gerador_ativo` em `salasff/config.json`).

---

## Formato do arquivo de contas

`salasff/Contas/room-accounts.txt`:

```
8404340961:51FCF3436B2BDAF7FEFECA4B4185A863CFC19B8310DF48CD7D67EDA3E53ECCB9
8404340966:D2826A7E473151E00DBF865681310DF5772C0F9C45FA61794CF8E77A82D5BC80
```

`uid:senha` de conta **guest**. Contas de login real (Google/Facebook/email)
não são suportadas pelo código atual — o fluxo implementado é apenas guest
(`oauth/guest/token:grant`).

---

## Verificar o estado atual

O estado do serviço pode mudar conforme as contas e os serviços externos.
Consulte `/health` para confirmar que o HTTP está ativo e `/api/v1/status`
para conferir se o bot está online e se há contas disponíveis no pool. Se uma
conta não conectar, consulte a mensagem mais recente no terminal do bot. A
criação de sala exige uma conta conectada e disponível.

Pagamentos, compras, saldos e saques estão desativados e respondem HTTP `410`
com `PAGAMENTOS_DESATIVADOS`.
