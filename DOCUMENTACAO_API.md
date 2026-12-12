# API ZEROUN APPS

Guia de integração para criar salas de Free Fire pelo seu bot ou sistema.

Você recebe uma **API key** própria. Ela identifica sua conta e define a carteira
debitada a cada sala entregue.

---

## 1. Base e autenticação

```
https://zeroun-apps.shardweb.app
```

Toda requisição precisa da sua chave no header:

```http
Zeroun-API-Key: zeroun_live_sua_chave_aqui
```

Chaves novas são emitidas com o prefixo `zeroun_live_`. As chaves antigas com
prefixo `TN_` continuam válidas por tempo indeterminado — não é preciso trocar
nada na sua integração.

Guarde a chave como senha: ela debita saldo real. Nunca coloque no cliente, em
log ou em repositório. Se vazar, peça revogação — a chave nova entra sozinha, sem
alterar sua integração.

---

## 2. Criar sala

```http
POST /rooms
Zeroun-API-Key: zeroun_live_...
Idempotency-Key: <id-único-da-operação>
Content-Type: application/json
```

```json
{
  "pref": "cs_8_sem_carregamento",
  "room_name": "SALA X",
  "password": "123"
}
```

| Campo | Obrigatório | Default |
|---|---|---|
| `pref` | não | `cs_8_sem_carregamento` |
| `room_name` | não | `ZEROUN APPS` |
| `password` | não | `123456` |
| `goConsensus` | não | **`true`** (ligado) — ver "Quem inicia a partida" |
| `autostart` | não | desligado — ver "Quem inicia a partida" |

> `room_name`: máximo 20 caracteres (acento e emoji contam 1); acima disso o nome é cortado, a sala é criada normalmente.

### Quem inicia a partida

Fora a rota de start, existem dois gatilhos que podem iniciar a partida sozinhos.
Eles **não têm o mesmo default**:

- **`goConsensus` — vem LIGADO.** É o comando `.go` digitado pelos jogadores no
  chat **dentro do jogo**: com a maioria dos jogadores reais de cada um dos dois
  times digitando `.go`, a partida inicia. A mensagem de boas-vindas que a engine
  manda no jogo já anuncia o comando para os seus jogadores — por isso ele vem
  ligado, senão eles digitariam `.go` e nada aconteceria. Para desligar, mande
  `"goConsensus": false`.
- **`autostart` — vem DESLIGADO.** É um relógio da engine: liga com um inteiro de
  1 a 30 e a partida inicia sozinha N minutos depois que o primeiro jogador entra.

```json
{ "pref": "cs_8_sem_carregamento", "room_name": "SALA X", "goConsensus": false }
```

> Quando um desses gatilhos dispara, a partida começa sem você pedir e a **sessão
> é encerrada**: daí em diante as outras rotas respondem `404 room_not_found`.
> Se só o seu sistema pode iniciar a sala, mande `"goConsensus": false` e não
> mande `autostart`.

Se o dono do servidor vinculado desligou o `.go` no painel dele, essa política
vale para todas as salas dele e vence o request — `"goConsensus": true` não religa.

**`Idempotency-Key` é obrigatório** — sem ela a resposta é 400. Gere uma por
operação (ex.: `crypto.randomUUID()`). Reenviar a mesma chave devolve a mesma
operação em vez de criar outra sala — é o que protege você de sala duplicada
quando a rede falha no meio.

### Resposta

A criação é assíncrona. O status HTTP diz em que pé está:

| Status | Significa | O que fazer |
|---|---|---|
| `201` | sala pronta | ler `request.room` |
| `202` | processando | pollar `GET /rooms/requests/:requestId` |
| `200` | replay da mesma `Idempotency-Key` | ler `request` |
| `400` | falhou | ler `error` / `reason` |

Todo `202` manda pollar, mas nem todo `202` é igual: às vezes ele significa
que sua criação foi **adiada** por um limite de cota/concorrência em vez de
"ainda processando" — o corpo e os cabeçalhos diferenciam os dois casos, ver
seção 9.

```json
{
  "requestId": "…",
  "status": "completed",
  "created": true,
  "request": {
    "room": { "session_id": "…", "room_id": "…", "password": "…" }
  }
}
```

Guarde o `session_id` de `request.room` — todo o resto depende dele.

### Polling (202)

```http
GET /rooms/requests/:requestId
```

Devolve `{ requestId, status, request }`. `status` termina em `completed` ou
`failed`.

---

## 3. Resto do ciclo

| Rota | Uso |
|---|---|
| `GET /rooms/:sessionId/status` | dados ao vivo: `player_count`, `player_details`, `invite_link` (veja detalhes abaixo) |
| `POST /rooms/:sessionId/start` | inicia a partida — **chamada lenta (~9,5s), use timeout de 30s** (veja detalhes abaixo) |
| `POST /rooms/:sessionId/release` | **encerra a sala** |
| `POST /rooms/:sessionId/edit` | edita a sala |
| `POST /rooms/:sessionId/chat` | envia mensagem no chat da sala |
| `POST /rooms/:sessionId/kick` | expulsa jogador (veja detalhes abaixo) |

**Sempre chame `release`** ao terminar — inclusive se desistir da sala. É ele que
devolve o bot ao pool; sala esquecida segura recurso e conta contra seus limites.
É idempotente: chamar duas vezes não dá erro.

---

### 3.1. Status da Sala (`GET /rooms/:sessionId/status`)

> **O formato desta resposta MUDOU. Se você integrou antes, releia esta seção inteira.**
>
> A resposta era **plana** e agora é **aninhada**: os dados da sala foram para dentro de
> `room`, e os jogadores saíram de uma lista única para `teams[].slots[]`, agrupados por time.
>
> | Antes (não existe mais) | Agora |
> |---|---|
> | `room_id` | `room.id` |
> | `room_name` | `room.name` |
> | `pref` | `room.mode` |
> | `player_count` | `room.players` |
> | `spectator_count` | `room.spectators` |
> | `players` (array de UIDs) | `room.players` (**número**) — a lista está em `teams[].slots[]` |
> | `player_details[]` | `teams[].slots[]` |
>
> **O caso que falha calado é o `players`.** Ele manteve o nome e trocou de tipo: era um
> array de UIDs, hoje é a **contagem**. `players.length` não lança erro nenhum — devolve
> `undefined` — e o seu painel passa a exibir sala vazia para sempre. `players.map(...)`,
> esse sim, quebra na hora. Se o seu código toca em `players`, ele está errado hoje.
>
> Isso vale **só para esta rota**. `POST /rooms` (seção 2), `POST /start` (3.3), `/edit` e
> `/kick` (3.2) devolvem o payload plano de sempre, com `room_id` / `room_name` / `pref` /
> `player_count` — não mude o que você já lê nelas.

Consulta o estado ao vivo do lobby: quem está na sala agora, em que time, quantos
espectadores, link de convite e o quão confiável é essa foto.

```http
GET /rooms/:sessionId/status
Zeroun-API-Key: zeroun_live_...
```

**Parâmetros de Query (opcionais):**

| Query | Default | O que faz |
|---|---|---|
| `fresh` | `1` | `fresh=1` consulta o servidor do jogo agora. **`fresh=0` responde do cache** — não bate no jogo, é barato e pode estar desatualizado. |
| `profiles` | *(off)* | `profiles=1` enriquece cada jogador com **`skills` e `pet`**. Sem essa query esses dois campos vêm vazios (`[]` e `null`) — ver o aviso abaixo. |

**Exemplo de Resposta (`200 OK`)** (com `?profiles=1`):

```json
{
  "room": {
    "session_id": "sess_1784602526837_aa70056d",
    "request_id": "b3f1...",
    "id": "39550190",
    "name": "SALA COMPETITIVA",
    "password": "123",
    "invite_code": "ABC1234",
    "invite_link": "https://ff.garena.com/...",
    "mode": "cs_8_sem_carregamento",
    "status": "active",
    "players": 4,
    "max_players": 8,
    "spectators": 0
  },
  "teams": [
    {
      "index": 1,
      "slots": [
        { "index": 0, "uid": "123456789", "name": "ProPlayer1", "emulator": false, "skills": [1, 2], "pet": null }
      ]
    }
  ],
  "spectators": [
    { "index": 0, "uid": "555", "name": "Obs", "emulator": false, "skills": [], "pet": null }
  ],
  "emulator_players": ["987654321"],
  "emulator_count": 1,
  "host_online": true,
  "verified_at": "2026-08-09T13:41:02.113Z",
  "status_stale": false,
  "status_error": null,
  "profiles_partial": false,
  "profiles_error": false
}
```

#### Campos de raiz

| Campo | Tipo | Descrição |
|---|---|---|
| `room` | `Object` | Dados da sala. Detalhado abaixo. |
| `teams` | `Array<Object>` | Jogadores **agrupados por time**. Detalhado abaixo. |
| `spectators` | `Array<Object>` | Espectadores, no mesmo formato de um slot. |
| `emulator_players` | `Array<String>` | UIDs dos jogadores detectados em emulador. |
| `emulator_count` | `Number` | Quantos são. Mesmo número que `emulator_players.length`. |
| `host_online` | `Boolean` | `false` = o bot que segura a sala perdeu conexão. Ver o aviso abaixo. |
| `verified_at` | `String (ISO 8601)` | Quando a engine falou com o servidor do jogo pela última vez. |
| `status_stale` | `Boolean` | `true` = estes dados **não puderam ser atualizados agora** e vieram do último estado conhecido. |
| `status_error` | `String \| null` | Por que ficou stale. Valores na tabela abaixo. |
| `profiles_partial` | `Boolean` | `true` = pedimos `profiles=1` e só parte dos perfis voltou. Alguns jogadores ficam sem `skills`/`pet`. |
| `profiles_error` | `Boolean` | `true` = a busca de perfis falhou inteira. Todo mundo sem `skills`/`pet`. |

#### `room`

| Campo | Tipo | Descrição |
|---|---|---|
| `session_id` | `String` | Identificador da sessão — é ele que você usa no resto da API. |
| `request_id` | `String \| null` | ID da requisição de criação que gerou esta sala. |
| `id` | `String` | ID numérico da sala, o que aparece no Free Fire. *(era `room_id`)* |
| `name` | `String` | Nome atual da sala no jogo. *(era `room_name`)* |
| `password` | `String` | Senha atual de acesso. |
| `invite_code` | `String \| null` | Código curto de convite / recrutamento. |
| `invite_link` | `String \| null` | Link de convite direto. |
| `mode` | `String \| null` | Modo/preset configurado, ex.: `cs_8_sem_carregamento` (seção 5). *(era `pref`)* |
| `status` | `String` | `active` (em lobby), `started` (partida iniciada), `completed` (encerrada). |
| `players` | **`Number`** | **Contagem** de jogadores no lobby. **Não é lista.** *(era `player_count`)* |
| `max_players` | `Number \| null` | Capacidade da sala (8 nos modos 4x4). |
| `spectators` | **`Number`** | **Contagem** de espectadores. A lista está na raiz, em `spectators[]`. *(era `spectator_count`)* |

> **`room.players` e `room.spectators` são números; `spectators` da raiz é lista.** São
> três campos, dois nomes. `room.spectators` (número) e `spectators` (array) convivem no
> mesmo JSON em níveis diferentes — não confunda um com o outro.

#### `teams[]` e os slots

Cada item de `teams` é `{ "index": Number, "slots": Array<Object> }`.

| Campo | Tipo | Descrição |
|---|---|---|
| `index` | `Number` | Índice do time. |
| `slots` | `Array<Object>` | Jogadores **daquele time**. Só slots ocupados — vaga vazia não vira item. |

Cada slot (e cada item de `spectators[]`):

| Campo | Tipo | Descrição |
|---|---|---|
| `index` | `Number` | Posição dentro do time (ou da lista de espectadores). |
| `uid` | `String` | UID numérico do jogador no Free Fire. É este valor que o `/kick` (3.2) recebe. |
| `name` | `String` | Nick do jogador. |
| `emulator` | `Boolean` | `true` = detectado jogando em emulador. |
| `skills` | `Array<Number>` | IDs das habilidades de personagem. **Vazio sem `?profiles=1`.** |
| `pet` | `Number \| null` | ID da habilidade do pet. **`null` sem `?profiles=1`.** |

**Time só aparece se tiver alguém.** `teams` não traz esqueleto de sala vazia: um time sem
jogador simplesmente não está no array. Não conte `teams.length` esperando o número de
times do modo, e não indexe `teams[0]` esperando o time 1.

**Para varrer todo mundo, achate os times:**

```js
const status = await tn(`/rooms/${sessionId}/status?profiles=1`);

// A lista de jogadores NÃO está em room.players (isso é um número).
const jogadores = status.teams.flatMap((t) => t.slots);

console.log(`${status.room.players}/${status.room.max_players} no lobby`);
for (const p of jogadores) {
  console.log(p.uid, p.name, p.emulator ? '(emulador)' : '');
}

// Time a time, quando o painel é por equipe:
for (const time of status.teams) {
  console.log(`Time ${time.index}: ${time.slots.map((s) => s.name).join(', ')}`);
}
```

#### `skills` / `pet` só existem com `?profiles=1`

> Sem a query, **espere `skills: []` e `pet: null` para todo mundo** — e não é erro, é o
> comportamento normal. O enriquecimento é uma consulta extra à Garena, com orçamento de
> tempo próprio, e por isso fica atrás de um opt-in.
>
> Mesmo com `profiles=1` o enriquecimento pode não completar. Confira antes de anunciar
> "esse jogador não tem habilidade":
> - `profiles_partial: true` → parte dos jogadores voltou sem perfil.
> - `profiles_error: true` → nenhum voltou.
>
> Nos dois casos o resto do payload (roster, times, contagens) continua válido.

#### `host_online` e `verified_at` — o quão viva está essa foto

> **`host_online: false` significa que o bot que segura a sala perdeu a conexão.**
>
> A sala ainda pode ser recuperada — existe um supervisor de reconexão que tenta reerguer
> o host — mas, enquanto isso, **o roster está congelado no último estado conhecido**.
> Quem entrou ou saiu nesse intervalo não aparece. Não trate `host_online: false` como
> sala vazia nem como sala morta: trate como dado velho.
>
> `verified_at` é a data/hora em que a engine ouviu o servidor do jogo pela última vez. É
> a diferença entre "sala viva" e "a engine não fala com essa sala há minutos". Compare-o
> com o relógio antes de exibir contagem de jogadores num painel ao vivo: `verified_at` de
> vários minutos atrás com `host_online: false` é sala perdida na prática — chame `release`
> (seção 3) e crie outra.
>
> É o mesmo estado que faz o `/start` responder `503 room_host_offline` (seção 3.3).

#### `status_stale` / `status_error`

`status_stale: true` quer dizer: **não conseguimos atualizar agora, isto é o último estado
conhecido.** A resposta continua sendo `200` — a falha vem no corpo, não no status HTTP.
Um bot que só olhe o código HTTP vai exibir dado velho como se fosse ao vivo.

| `status_error` | Significa | O que fazer |
|---|---|---|
| `null` | Nada de errado; dados frescos. | Seguir. |
| `room_refresh_timeout` | O bot não respondeu a tempo à atualização. | Costuma ser transitório. Repita daqui a alguns segundos. |
| `room_host_offline` | Não há host para responder. Casa com `host_online: false`. | Ver o aviso acima: pode estar reconectando; se persistir, `release` e criar outra. |

Com `?fresh=0` a engine nem tenta atualizar (responde do cache), então `status_stale` não
é sinal de problema nesse modo — é o que você pediu.

#### Emulador: dois formatos da mesma informação

`emulator_players` / `emulator_count` na raiz e o `emulator` de cada slot dizem **a mesma
coisa**, em formas diferentes. Use a raiz para um resumo rápido ("3 de 8 em emulador") e o
campo por slot para marcar o jogador na lista. Não some os dois.

---

### 3.2. Expulsar Jogador (`POST /rooms/:sessionId/kick`)

Expulsa um jogador específico do lobby da sala pelo seu UID numérico. Só pode ser executado antes da partida iniciar.

```http
POST /rooms/:sessionId/kick
Zeroun-API-Key: zeroun_live_...
Content-Type: application/json
```

**Body (JSON):**

```json
{
  "uid": "123456789"
}
```

| Campo | Tipo | Obrigatório? | Descrição |
|---|---|---|---|
| `uid` | `String` / `Number` | **Sim** | UID numérico do jogador no Free Fire a ser expulsos do lobby. *(Aliases aceitos: `targetUid`, `accountid`).* |

**Exemplo de Resposta (`200 OK`):**

```json
{
  "ok": true,
  "targetUid": "123456789",
  "room": {
    "session_id": "sess_1784602526837_aa70056d",
    "player_count": 3
  }
}
```

| Código | Error | Descrição |
|---|---|---|
| `400` | `target_uid_required` | Campo `uid` ausente no JSON da requisição. |
| `404` | `room_not_found` | Sessão de sala não encontrada ou já encerrada. |
| `409` | `room_not_controllable` | A partida já foi iniciada ou o bot não está no lobby. |
| `500` | `kick_failed` | Falha interna na comunicação de expulsão com a Garena. |

---

### Editando a sala (`/edit`)

Você pode alterar as propriedades de uma sala mesmo depois de ela ter sido criada. Isso é útil caso os jogadores decidam mudar a senha, o nome ou até mesmo o modo de jogo (`pref`).

```http
POST /rooms/:sessionId/edit
Zeroun-API-Key: zeroun_live_...
Content-Type: application/json
```

```json
{
  "room_name": "NOVO NOME",
  "password": "456",
  "pref": "cs_8_com_carregamento"
}
```

| Campo | Obrigatório? | Descrição |
|---|---|---|
| `room_name` | não | Altera o nome da sala visível no jogo. |
| `password` | não | Muda a senha de acesso à sala. |
| `pref` | não | Altera as regras e o modo da partida (veja os modos disponíveis na seção 5). |

**Regras da Edição:**
- Envie no JSON **apenas os campos que deseja alterar**. Se quiser mudar apenas a senha, mande apenas o campo `"password"`.
- A edição reflete de forma imediata na sala dentro do jogo.
- Editar uma sala personalizada (`POST /rooms/custom`) para um `pref` nomeado leva a sala para **bermuda**, o mapa dos modos nomeados — o mapa pedido na criação não é mantido.

---

### 3.3. Iniciar a Partida (`POST /rooms/:sessionId/start`)

Inicia a partida. Aceita **`sessionId` OU `roomId`** no path, na mesma convenção usada pelo resto da API.

Esta rota faz três coisas numa só chamada: manda o comando de início pra Garena, espera a **confirmação** do servidor, e faz o *handoff* — o bot que hospedava a sala sai, a conta volta pro pool e o baseline de estatísticas é tirado (é ele que faz o `/result` funcionar depois). Quando ela responde `200`, tudo isso já terminou.

```http
POST /rooms/:sessionId/start
Zeroun-API-Key: zeroun_live_...
Content-Type: application/json
```

**Body (JSON, todo opcional):**

```json
{
  "countdown": true,
  "countdownMessages": ["Powered by ZEROUN APPS", "3", "2", "1", "Iniciando sala..."],
  "countdownGapMs": 1000
}
```

| Campo | Tipo | Default | Descrição |
|---|---|---|---|
| `countdown` | `Boolean` | `true` | Envia a contagem regressiva no chat da sala antes de iniciar. |
| `countdownMessages` | `Array<String>` | `["Powered by ZEROUN APPS", "3", "2", "1", "Iniciando sala..."]` | Sua própria sequência. **Máx. 20** mensagens (o excedente é descartado). |
| `countdownGapMs` | `Number` | `1000` | Pausa entre uma mensagem e a seguinte, em ms. Faixa aceita: `0`–`5000`. |

Você pode mandar o body vazio (`{}`) — tudo tem default.

> **`countdown: false` economiza ~4s** na resposta. Com a sequência padrão são 5 mensagens e 4 pausas de 1s (a pausa existe *entre* mensagens, não depois da última). Se o seu bot já faz a própria contagem no Discord, desligue a daqui: são 4 segundos a menos de espera e 4 segundos a menos de risco de estourar o seu timeout.

#### Quanto demora — e o timeout do seu cliente

A chamada é **síncrona de propósito**. Ela não devolve "aceito, vai processando": ela devolve o desfecho.

| Etapa | Custo típico |
|---|---|
| Countdown no chat (com o default) | ~4s |
| Confirmação do início pelo servidor da Garena | 0,5s – 5s |
| Handoff + cleanup (bot sai da sala, conta volta pro pool, baseline de stats) | ~4,3s |
| **Total típico** | **~9,5s** |

Num servidor lento da Garena o total passa de **14s**.

> **Use timeout de pelo menos 30s nesta rota.** Um timeout curto (12s, por exemplo) corta *no meio* de um start que ia dar certo — o comando já foi enviado e a partida começa do mesmo jeito, mas o seu bot vê um erro de rede e conclui que não iniciou. Os outros endpoints continuam podendo usar timeout curto; este não.

#### Respostas

| Código | `error` | Significa |
|---|---|---|
| `200` | — | Iniciou. Corpo com `ok`, `confirmed`, `handed_off`, `guest_left`, `room`, `response`, `leave`, `tracking`. |
| `200` + `idempotent: true` | — | Mesmo corpo acima, mas quem executou o start foi uma chamada anterior. Iniciou do mesmo jeito. |
| `409` | `start_not_confirmed` | A Garena **não** confirmou o início. **A partida não começou.** |
| `409` | `room_not_controllable` | O bot não está mais no comando da sala (partida já iniciada e finalizada, ou sala liberada). |
| `503` | `room_host_offline` | O bot que hospedava a sala perdeu conexão — ver abaixo. Traz `reconnecting: true` ou `false`. |
| `404` | `room_not_found` | Sessão desconhecida (ou fora da janela de 10 min descrita no aviso de retry). |
| `403` | `not_room_owner` | A sala é de outro cliente. |

**Exemplo de resposta (`200 OK`):**

```json
{
  "ok": true,
  "confirmed": true,
  "handed_off": true,
  "guest_left": true,
  "room": {
    "session_id": "sess_1784602526837_aa70056d",
    "room_id": "39550190",
    "room_name": "SALA COMPETITIVA",
    "password": "123",
    "pref": "cs_8_sem_carregamento",
    "status": "started",
    "player_count": 8
  },
  "response": { "action": 11, "error": null },
  "leave": { "ok": true, "response": { "action": 6, "error": null } },
  "tracking": { "tracked": true, "players": 8, "baselineOk": 8 }
}
```

| Campo | Tipo | Observação |
|---|---|---|
| `ok` / `confirmed` | `Boolean` | `true` = a Garena confirmou o início. |
| `handed_off` | `Boolean` | O handoff foi executado (o bot saiu do comando da sala). |
| `guest_left` | `Boolean` | `false` = a saída do bot não teve ACK. **Não é falha do start** — a partida iniciou; a conta só volta pro pool com cooldown normal em vez de imediato. |
| `tracking` | `Object \| null` | Se vai haver placar no `/result` (seção 3.4). **Tem TRÊS estados, não dois** — ver o aviso abaixo. |

> **`tracking.tracked` tem três valores, e `null` não é "não".**
>
> | `tracked` | Significa | O que fazer |
> |---|---|---|
> | `true` | Registrado. Vem com `players` e `baselineOk`. | Vai ter placar: pode pollar o `/result`. |
> | `false` | Recusado **de vez**, com `reason`. `no_real_players` (sala iniciada vazia) é o caso comum. | Não vai ter placar. Não adianta pollar. |
> | `null` | **Ainda não se sabe** (`reason: "pending"`). | Vai ter placar, provavelmente. Polle o `/result` normalmente. |
>
> `null` é comum — na maioria das vezes é o que você vai receber. O baseline consulta a Garena **uma vez por jogador**, sequencialmente, e o `/start` não fica refém dessa rede: passado o teto de espera, ele responde sem o desfecho final e o registro **continua rodando em segundo plano**. Quando ele termina, o `/result` passa a servir normalmente.
>
> Um bot que trate `null` como `false` anuncia "essa partida não vai ter placar" para partidas que vão ter. Teste por `=== false`, nunca por falsy.

> **Nunca trate `409` como sucesso.** `start_not_confirmed` significa que o servidor da Garena NÃO confirmou o início: a partida não começou. Um bot que aceite 409 como "iniciou" vai anunciar partida numa sala parada.

#### Repetir a chamada (retry)

> **Repetir o mesmo POST é seguro — nunca dispara um segundo start.**
> - Enquanto o start está **em andamento**, a segunda chamada *espera* e devolve o mesmo desfecho da primeira (com `idempotent: true`). Se a primeira acabar em `409`, a segunda também recebe `409` — ela espelha o resultado real, não inventa um sucesso.
> - Depois que o start **terminou com sucesso**, a resposta fica disponível por **10 minutos** com `idempotent: true` — inclusive depois de a sessão sair da memória da engine, o que antes virava `404`.
> - Um start que **falhou** não fica guardado: repetir executa uma tentativa nova de verdade.
>
> **Como ler o retry depois de um timeout:** se o retry devolve `200`, a sala **iniciou** (foi só o seu cliente que desistiu cedo). Se devolve `404`, ela **não iniciou**.

#### `503 room_host_offline`

O bot guest que segurava a sala perdeu a conexão antes de o start ser enviado (ou durante). O campo `reconnecting` diz o que fazer:

| `reconnecting` | Significa | O que fazer |
|---|---|---|
| `true` | O supervisor da engine está tentando reerguer o host. | Vale repetir daqui a alguns segundos. |
| `false` | Ninguém está reerguendo nada; repetir não resolve sozinho. | Trate como sala perdida: chame `release` e crie outra. |

Retry com backoff, nunca em loop apertado.

---

### 3.4. Resultado da Partida (`GET /rooms/:sessionId/result`)

Consulta o placar da partida. Aceita **`sessionId` OU `roomId`** no path, na mesma convenção usada pelo resto da API.

**Pré-requisito:** o resultado só existe depois de você chamar `POST /rooms/:sessionId/start` (seção 3.3). É o `start` que dá início ao rastreamento, tirando uma "foto" das estatísticas de cada jogador antes da partida começar. Se você chamar `/result` numa sala que nunca foi iniciada, a resposta é `404 result_not_found`.

**Como funciona:** o placar é calculado pela diferença entre as estatísticas do jogador antes e depois da partida. Por isso o resultado só fica disponível quando a partida termina de verdade e as estatísticas são atualizadas do lado do jogo — não é instantâneo ao fim da partida.

```http
GET /rooms/:sessionId/result
Zeroun-API-Key: zeroun_live_...
```

**Status possíveis:**

| `status` | Significado | `poll_after_seconds` |
|---|---|---|
| `jogando` | partida em andamento, sem resultado ainda | `10` |
| `finalizada` | resultado definitivo (não muda mais) | `null` |
| `no_match` | 25 min sem nenhuma partida detectada; desistimos | `null` |

Quando `poll_after_seconds` vem preenchido, a engine também manda o header **`Retry-After`** com o mesmo valor. Respeite-o: a engine limita consultas à Garena a 1 a cada 10s, e pollar mais rápido que isso só devolve a mesma resposta anterior repetida.

**Exemplo de Resposta (`200 OK`):**

```json
{
  "roomId": "63215038",
  "sessionId": "sess_1785766650164_d1cb7f25",
  "status": "finalizada",
  "poll_after_seconds": null,
  "started_at": "2026-08-03T14:17:34.873Z",
  "finished_at": "2026-08-03T14:32:10.001Z",
  "teams": [
    {
      "team": 0,
      "won": true,
      "players": [
        {
          "account_id": 10904386688,
          "nickname": "FELPSZ 2M",
          "team": 0,
          "platform": "mobile",
          "kills": 7,
          "deaths": 3,
          "damage": 1420,
          "headshots": 4,
          "mvp": true,
          "mvp_medal": "gold",
          "won": true,
          "played": true
        }
      ]
    }
  ],
  "note": "..."
}
```

**Campos por jogador (`teams[].players[]`):**

| Campo | Tipo | Observação |
|---|---|---|
| `account_id` | `Number` | ID do jogador no Free Fire. |
| `nickname` | `String \| null` | |
| `team` | `Number` | Índice do time (`0`, `1`, ...). |
| `platform` | `String \| null` | |
| `kills` | `Number \| null` | |
| `deaths` | `Number \| null` | |
| `damage` | `Number \| null` | Dano causado. |
| `headshots` | `Number \| null` | |
| `mvp` | `Boolean \| null` | |
| `mvp_medal` | `"gold"` \| `"silver"` \| `null` | Ver observação abaixo. |
| `won` | `Boolean \| null` | |
| `played` | `Boolean` | `false` = jogador estava na sala mas não entrou na partida. |

**Sobre `mvp_medal`:** o Free Fire dá um MVP **por time** — `gold` para o MVP do time vencedor e `silver` para o do time derrotado. Não existe um MVP único da partida.

Quando `played` é `false`, todos os campos de estatística do jogador vêm `null`. Enquanto `status` é `jogando`, todos os campos de estatística também vêm `null`. Em `teams[]`, o campo `won` do time vem `true` para o vencedor e `null` enquanto a partida não finalizou.

**Erros:**

| Código | `error` | Quando |
|---|---|---|
| `404` | `result_not_found` | Sala nunca foi iniciada, ou o rastreamento expirou. |
| `403` | `not_room_owner` | A sala é de outro cliente. |
| `503` | `result_unavailable` | Falha temporária ao consultar. |

---

### 3.5. Eventos de Entrada (`GET /rooms/:sessionId/join-events`)

Poll incremental dos jogadores que **entraram** na sala. Serve para montar ou atualizar um painel ao vivo antes da partida começar.

```http
GET /rooms/:sessionId/join-events?since=<cursor>
Zeroun-API-Key: zeroun_live_...
```

**Parâmetro de Query (opcional):**
- `since`: cursor do último evento que você já processou. Default `0`.

**Exemplo de Resposta (`200 OK`):**

```json
{
  "events": [
    { "seq": 1, "uid": "10904386688", "name": "FELPSZ 2M", "ts": 1785766677849 }
  ],
  "cursor": 1
}
```

**Uso:** mande `since` igual ao último `cursor` que você recebeu para pegar só os eventos novos. O buffer guarda os últimos 100 eventos e é efêmero — vive só enquanto a sala existe. Cada jogador aparece **uma única vez** (dedup por `uid`); o bot/guest que hospeda a sala nunca aparece na lista.

**Erros:** os mesmos `404 room_not_found` / `403 not_room_owner` do resto da API. Se a sala não suportar o buffer de eventos, a resposta é `200` com `{"events":[],"cursor":0}`.

---

#### Autenticação (vale para 3.3, 3.4 e 3.5)

Idêntica ao resto do documento — mesma API key no header `Zeroun-API-Key`. A engine só devolve dados de salas do seu próprio cliente: a autorização casa o `clientId` da chave com o dono da sala. Chave `admin` ou `bot` enxerga qualquer sala.

---

## 4. Webhook da partida (em vez de polling)

Tudo da seção 3 continua funcionando igual. Esta seção é uma **alternativa ao
polling**: em vez de você perguntar "mudou alguma coisa?" a cada poucos segundos,
nós avisamos quando muda.

O webhook é **por sala**, não por conta. Você manda o endereço na criação, ele
vale só para aquela partida e some quando ela acaba. Não existe cadastro, painel
nem chave para gerenciar.

### 4.1. Como pedir

Adicione `callback` no corpo do `POST /rooms`:

```json
{
  "pref": "cs_8_sem_carregamento",
  "room_name": "SALA X",
  "callback": {
    "url": "https://seu-sistema.com/zeroun-apps/webhook",
    "secret": "um-segredo-longo-e-aleatorio",
    "events": ["room.updated", "room.started", "room.result"]
  }
}
```

| Campo | Obrigatório | Regra |
|---|---|---|
| `url` | sim | **https**, porta 443, sem usuário/senha embutidos |
| `secret` | sim | mínimo **16 caracteres**. É seu, não devolvemos nem mostramos |
| `events` | não | omitir = **todos**. Ver a lista em 4.3 |

Se a URL não passar nas regras, o `POST /rooms` responde **400 na hora** — a sala
nem chega a ser criada. É de propósito: descobrir que o endereço nunca serviu só
quando a partida acabou é o pior momento possível.

```json
{ "error": { "message": "callback_url_precisa_ser_https" } }
```

| Erro | O que houve |
|---|---|
| `callback_url_precisa_ser_https` | endereço em `http://` |
| `callback_url_porta_nao_permitida` | porta diferente de 443 |
| `callback_url_nao_pode_ter_credencial` | `https://usuario:senha@...` |
| `callback_url_obrigatoria` | mandou `callback` sem `url` |
| `callback_secret_precisa_ter_16_caracteres` | segredo curto demais |
| `callback_url_invalida` | não é uma URL |

> **Endereço interno é recusado.** Nós resolvemos o DNS do seu domínio e
> recusamos qualquer coisa que aponte para rede privada, loopback ou link-local.
> Isso protege a nossa infraestrutura e, se você usa um domínio próprio, evita
> que uma configuração errada de DNS transforme o seu webhook num teste de porta.

### 4.2. Como verificar que fomos nós

Cada entrega chega assim:

```http
POST /zeroun-apps/webhook
Content-Type: application/json
X-ZerounApps-Delivery: dlv_ade1a9ef61f9f5bad436a20951ab44b9
X-ZerounApps-Event: room.result
X-ZerounApps-Timestamp: 1787677497
X-ZerounApps-Signature: sha256=9f2c...
User-Agent: ZerounApps-Webhook/1
```

A assinatura é `HMAC-SHA256` do seu `secret` sobre a string
**`timestamp` + `.` + `corpo cru`** — nessa ordem, com o corpo exatamente como
chegou, **antes** de qualquer parse.

```js
const crypto = require('crypto');

function assinaturaConfere(req, corpoCru, secret) {
  const ts = req.headers['x-zerounapps-timestamp'];
  const recebida = String(req.headers['x-zerounapps-signature'] || '').replace('sha256=', '');

  // O timestamp entra no que é assinado. Sem conferir a idade, alguém que
  // capture UMA entrega válida pode reenviá-la para sempre — a assinatura
  // continuaria batendo.
  const idade = Math.abs(Math.floor(Date.now() / 1000) - Number(ts));
  if (!Number.isFinite(idade) || idade > 300) return false;

  const esperada = crypto.createHmac('sha256', secret)
    .update(`${ts}.${corpoCru}`)
    .digest('hex');

  const a = Buffer.from(esperada);
  const b = Buffer.from(recebida);
  // timingSafeEqual LANÇA se os tamanhos diferem — confira antes.
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
```

> **Use o corpo CRU.** `JSON.parse` seguido de `JSON.stringify` reordena chaves e
> muda espaços — a assinatura deixa de bater. No Express:
> `express.json({ verify: (req, _res, buf) => { req.corpoCru = buf.toString('utf8'); } })`.

### 4.3. Eventos

| Evento | Quando | `data` |
|---|---|---|
| `room.updated` | alguém entrou, saiu ou mudou de time/slot | o **mesmo objeto** do `GET /status` |
| `room.started` | a partida iniciou | idem ao retorno do `/start` |
| `room.result` | o placar consolidou | o **mesmo objeto** do `GET /result` |

O corpo é sempre a mesma forma:

```json
{
  "id": "dlv_ade1a9ef61f9f5bad436a20951ab44b9",
  "event": "room.result",
  "sent_at": "2026-08-25T16:20:26.304Z",
  "data": { "...": "idêntico ao que a rota equivalente devolveria" }
}
```

**`data` é sempre um retrato completo, nunca um diff.** Você não precisa
reconstruir estado somando eventos: cada `room.updated` traz a sala inteira, do
mesmo jeito que o `/status` traria naquele instante.

**Mudanças em rajada viram um evento só.** Oito jogadores entrando em sequência
não geram oito entregas — nós agrupamos numa janela de ~1s e mandamos o retrato
mais recente. É o mesmo agrupamento que o seu polling de 4s já fazia sozinho.

### 4.4. O que você precisa tratar

**Responda rápido, processe depois.** Devolva `2xx` assim que validar a
assinatura. Qualquer coisa fora de `2xx` conta como falha e nós repetimos.

**A mesma entrega pode chegar duas vezes.** Não existe entrega
exatamente-uma-vez: se a nossa conexão cair depois de você processar, nós não
temos como saber que chegou, e repetimos. Guarde o `X-ZerounApps-Delivery` e ignore
o que já viu — reenvio carrega **o mesmo id**.

**Não conte com a ordem.** Eventos de salas diferentes chegam em qualquer ordem.
Dentro de uma sala a ordem é preservada no caminho normal, mas uma reentrega pode
chegar depois de um evento mais novo. Use o `sent_at` para descartar retrato
velho.

**Repetimos com espera crescente:** 1s, 5s, 30s, 2min, 10min, e desistimos na
sexta tentativa. Se você responder `4xx` (fora de `408` e `429`), paramos na
hora — entendemos como "esse endereço não quer isso".

### 4.5. O polling continua sendo a verdade

**Não desligue o `/status` e o `/result`.** Webhook é o caminho rápido; as rotas
são a garantia.

Toda entrega falha em algum momento — seu servidor reinicia no meio de um deploy,
a rede oscila, um proxy no caminho corta a conexão. Quem depende só do webhook
fica sem o dado e não tem como descobrir sozinho que ficou.

O padrão que funciona:

- deixe o webhook alimentar o seu estado ao vivo;
- mantenha um polling **lento** (30s, 60s) como rede de segurança;
- ao receber `room.result`, pare o polling daquela sala.

Se o webhook estiver saudável, o polling lento quase nunca encontra novidade e
custa quase nada. Quando ele encontrar, foi exatamente para isso que existia.

### 4.6. Exemplo completo (Express)

```js
const express = require('express');
const crypto = require('crypto');

const SEGREDO = (process.env.ZEROUN_WEBHOOK_SECRET || process.env.TN_WEBHOOK_SECRET);
const jaVistos = new Set();          // troque por Redis/banco em produção

const app = express();
app.use('/zeroun-apps/webhook', express.json({
  // Guarda o corpo CRU: é sobre ele que a assinatura é calculada.
  verify: (req, _res, buf) => { req.corpoCru = buf.toString('utf8'); },
}));

app.post('/zeroun-apps/webhook', (req, res) => {
  if (!assinaturaConfere(req, req.corpoCru, SEGREDO)) {
    return res.status(401).end();
  }

  const entrega = req.headers['x-zerounapps-delivery'];
  // Responde 2xx mesmo na duplicata: para nós ela FOI entregue, e insistir só
  // gastaria tentativa.
  if (jaVistos.has(entrega)) return res.status(204).end();
  jaVistos.add(entrega);

  // Responda ANTES de processar. Se o seu processamento demorar, nós
  // consideramos a entrega falha e repetimos — e aí você processa duas vezes.
  res.status(204).end();

  const { event, data } = req.body;
  switch (event) {
    case 'room.updated': atualizarPainel(data); break;
    case 'room.started': marcarIniciada(data); break;
    case 'room.result':  salvarPlacar(data); pararPolling(data.sessionId); break;
  }
});

app.listen(3000);
```

---

## 5. Modos (`pref`)

| `pref` | Modo |
|---|---|
| `cs_8_sem_carregamento` | Sem carregamento *(default)* |
| `cs_8_com_carregamento` | Com carregamento |
| `cs_8_gelo_infinito` | Gelo infinito |
| `cs_8_gelo_capa` | Gelo infinito + Full capa |
| `cs_8_full_capa` | Full capa (acerto na cabeça) |
| `cs_8_ump_xm8` | Full UMP & XM8 |
| `cs_8_sem_carregamento_m2` | Sem carregamento M2 — igual ao `cs_8_sem_carregamento`, mas o **round 1 começa com 1500 de ouro** |
| `cs_8_gelo_infinito_m2` | Gelo infinito M2 — igual ao `cs_8_gelo_infinito`, mas o **round 1 começa com 1500 de ouro** |

Todas são 4x4 (8 jogadores).

> **Variantes `_m2` (economia do primeiro round).** Nos demais modos toda rodada
> entrega 9950 de ouro, inclusive a primeira. Nos `_m2` só o **round 1** cai para
> **1500**; do round 2 em diante volta a 9950. Armas, equipamento, duração e o
> restante das regras são idênticos ao modo base correspondente — serve para um
> primeiro round disputado na economia, sem mexer no resto da partida.

---

### 5.1. Sala personalizada (`POST /rooms/custom`)

Cria uma sala de Clash Squad com a configuração que você mandar, sem precisar
de um modo pronto. Autenticação, idempotência, `callback`, limites e a forma da
resposta são **os mesmos do `POST /rooms`**, e o preço também. Os campos de sala
(`room_name`, `password`, `goConsensus`, `autostart`, `callback`) são idênticos;
só `config` é novo — e dentro dele **todos os campos são obrigatórios**.

`pref` é ignorado nesta rota. `POST /rooms` com `config` é recusado com
`400 use_rooms_custom`.

```jsonc
POST /rooms/custom
Zeroun-API-Key: zeroun_live_...
Idempotency-Key: <id>

{
  "room_name": "X1 DESERT",
  "password": "1234",
  "goConsensus": true,
  "autostart": 3,
  "config": {
    "map": "kalahari",
    "rounds": 7,
    "functions": {
      "loadout": false,
      "unlimited_gloo": true,
      "unlimited_ammo": false,
      "head_shot_only": false,
      "no_airdrop": true,
      "no_vehicle": true,
      "hide_kill_info": false,
      "no_fall_damage": false,
      "no_skill": false,
      "no_power_gun": false,
      "acc_total_stats": false,
      "no_uav": false,
      "no_bomb": false
    },
    "attributes": { "hp": 200, "ep": 0, "speed": 100, "jump": 100 },
    "shop": [
      { "item": "DESERT_EAGLE", "price": 0 },
      { "item": "GLOO_WALL", "price": 0 }
    ],
    "gold_per_round": [0, 9950, 9950, 9950, 9950, 9950, 9950]
  }
}
```

#### Campos de `config`

| Campo | Regra |
|---|---|
| `map` | um dos mapas da tabela abaixo (nome, apelido ou id) |
| `rounds` | inteiro de 7 a 30 |
| `functions` | as 13 chaves abaixo, todas booleanas, nenhuma a mais |
| `attributes` | `hp`, `ep`, `speed`, `jump`: um dos valores da tabela de atributos abaixo |
| `shop` | de 1 a 70 itens `{ item, price }`, sem repetir item |
| `shop[].item` | chave exata da tabela de itens abaixo |
| `shop[].price` | inteiro de 0 a 12750, múltiplo de 50 |
| `gold_per_round` | exatamente `rounds` valores, um por round (o 1º é o round 1), inteiros de 0 a 2147483647 |

Chave desconhecida em qualquer nível é erro: `unlimited_glo` volta como recusa,
não como uma partida sem gelo infinito.

Toda sala personalizada é **4x4**. Não existe `team_size`: o jogo não troca o
tamanho do time de uma sala já criada, então mandar o campo é recusado como
chave desconhecida.

#### Mapa

| Nome (volta em `config_applied.map`) | Também aceito | Id |
|---|---|---|
| `bermuda` | | `1` |
| `purgatorio` | `purgatório`, `purgatory` | `3` |
| `kalahari` | | `4` |
| `nova_terra` | `nova terra`, `novaterra`, `nexterra` | `22` |
| `solara` | | `29` |

Maiúsculas e espaços nas pontas não importam (`" NOVA TERRA "` serve). O id
também é aceito, como número ou texto (`22`, `"29"`). `config_applied.map`
volta sempre com o nome da primeira coluna. São os mesmos mapas do Battle Royale.

#### Rounds

`rounds` vai de 7 a 30. Vence o time que fizer **metade dos rounds, arredondada
para cima**: com 20 rounds o objetivo na partida é 10. `gold_per_round` tem de
ter exatamente `rounds` valores.

#### Atributos

Mande o **valor que o menu do jogo mostra**, como número (`"200"` em texto é
recusado). `config_applied.attributes` devolve os mesmos valores que você mandou.

| Chave | Valores aceitos | Padrão dos modos prontos | Status |
|---|---|---|---|
| `hp` (vida) | `200`, `500`, `50`, `1` | `200` | provado: `200` e `500`; demais **experimentais** |
| `ep` | `0`, `50`, `200` | `0` | provado: `0`; demais **experimentais** |
| `speed` (velocidade, %) | `100`, `50`, `125`, `200` | `100` | provado: `100` e `125`; demais **experimentais** |
| `jump` (pulo, %) | `100`, `200`, `400` | `100` | provado: `100`; demais **experimentais** |

#### Funções

| Chave | O que faz | Status |
|---|---|---|
| `loadout` | carregamento (itens do perfil) ligado | provado |
| `unlimited_gloo` | gelo infinito | provado |
| `unlimited_ammo` | munição infinita | provado |
| `head_shot_only` | só capa | provado |
| `no_airdrop` | sem airdrop | provado |
| `no_vehicle` | sem veículos | provado |
| `hide_kill_info` | esconde o feed de abates | **experimental** |
| `no_fall_damage` | sem dano de queda | **experimental** |
| `no_skill` | sem habilidades de personagem | **experimental** |
| `no_power_gun` | sem armas especiais | **experimental** |
| `acc_total_stats` | estatísticas acumuladas | **experimental** |
| `no_uav` | sem UAV | **experimental** |
| `no_bomb` | sem bomba | **experimental** |

**Experimental** = nunca enviado em sala real. O servidor do jogo pode recusar a
sala ou ignorar a opção. Recusa segue o caminho de falha do `POST /rooms`
(cobrança estornada). O mesmo vale para os atributos marcados como experimentais
acima: o valor foi deduzido da ordem do menu do jogo, não capturado em sala.

#### Loja

O preço é **por item e vale em todos os rounds**; só o ouro muda por round. A
ordem do array `shop` não importa: os itens aparecem na ordem da loja do jogo, e
é nessa ordem que voltam em `config_applied.shop`.

| Item | Preço na loja cheia |
|---|---|
| `G18` | 500 |
| `DESERT_EAGLE` | 800 |
| `MINI_UZI` | 800 |
| `KINGFISHER` | 1000 |
| `P90` | 1500 |
| `M14` | 1500 |
| `UMP` | 1500 |
| `MP5` | 1300 |
| `MAC10` | 1300 |
| `SPAS12` | 1300 |
| `VECTOR` | 1400 |
| `BIZON` | 1400 |
| `THOMPSON` | 1800 |
| `M1014` | 1600 |
| `G36` | 1000 |
| `SCAR` | 1400 |
| `KORD` | 1700 |
| `VSK94` | 1500 |
| `PARAFAL` | 1600 |
| `XM8` | 1500 |
| `AUG` | 1400 |
| `SKS` | 1800 |
| `MAG7` | 1600 |
| `M590` | 1600 |
| `CHARGE_BUSTER` | 1600 |
| `AK47` | 1500 |
| `GROZA` | 1900 |
| `KAR98K` | 1800 |
| `M24` | 1800 |
| `M1887` | 1800 |
| `AC80` | 1900 |
| `WOODPECKER` | 1900 |
| `M249` | 2000 |
| `SVD` | 2200 |
| `MP40` | 1900 |
| `M82B` | 2200 |
| `AWM_Y` | 2200 |
| `M4A1` | 1000 |
| `FAMAS` | 1600 |
| `AN94` | 1000 |
| `SCYTHE` | 500 |
| `KATANA` | 500 |
| `M500` | 400 |
| `USP2` | 500 |
| `M1917` | 800 |
| `M60` | 1000 |
| `THOMPSON_X` | 2600 |
| `M14_I` | 1900 |
| `M1887_X` | 2600 |
| `HEAL_SNIPER` | 2200 |
| `CG15` | 2200 |
| `GROZA_X` | 2600 |
| `SVD_Y` | 2600 |
| `M249_X` | 2800 |
| `M79` | 3000 |
| `GATLING` | 3000 |
| `FLAMETHROWER` | 100 |
| `VEST_2` | 400 |
| `VEST_3` | 1000 |
| `VEST_4` | 1000 |
| `HELMET_2` | 200 |
| `HELMET_3` | 400 |
| `HELMET_4` | 800 |
| `REPAIR_KIT` | 200 |
| `GRENADE` | 300 |
| `FLASHBANG` | 200 |
| `SMOKE` | 100 |
| `GLOO_WALL` | 300 |
| `DRAGON_FREEZE` | 200 |
| `MUSHROOM_3` | 100 |

#### Resposta

A mesma do `POST /rooms`, com `config_applied`: a config normalizada que foi
para a sala.

#### Erros desta rota

| Status | Corpo | Quando |
|---|---|---|
| 400 | `{ "error": "config_required" }` | `config` ausente ou `null` |
| 400 | `{ "error": "invalid_custom_config", "details": [{ "path", "message" }] }` | config inválida; `details` traz **todos** os problemas de uma vez |
| 400 | `{ "error": "use_rooms_custom" }` | `config` enviado no `POST /rooms` |
| 503/424 | igual ao `POST /rooms` | nenhuma engine capaz disponível, ou o jogo recusou a sala |

Exemplo de `details`:

```json
{
  "error": "invalid_custom_config",
  "details": [
    { "path": "config.rounds", "message": "inteiro de 7 a 30" },
    { "path": "config.map", "message": "valores aceitos: bermuda, purgatorio, kalahari, nova_terra, solara" },
    { "path": "config.attributes.hp", "message": "obrigatório, valores aceitos: 200, 500, 50, 1" },
    { "path": "config.shop[1].price", "message": "inteiro de 0 a 12750, múltiplo de 50" }
  ]
}
```

---

## 6. Modos de cobrança (`billing_mode`)

Sua chave de API é emitida pra uma conta de parceiro, e essa conta tem um modo
de cobrança (`billing_mode`) configurado — não é algo que você manda no
request, é configuração da própria integração (fale com quem administra sua
conta se não souber qual é o seu). Ele decide o que acontece com a cobrança a
cada sala criada:

| `billing_mode` | O que acontece na criação da sala |
|---|---|
| `prepaid` | Debita a carteira da sua conta. Sem saldo suficiente, a criação **falha antes de gerar a sala** — não cobra (`402 insufficient_partner_balance`, seção 8). |
| `postpaid` | Cria a sala normalmente e debita a carteira da sua conta, mesmo que o saldo fique negativo. A cobrança acumulada é resolvida depois (fatura); a criação nunca é bloqueada por saldo. |
| `included` | Sala sai grátis — nenhuma carteira é debitada. |
| `discount` | Debita a carteira da sua conta, mas usando o preço configurado especificamente pra ela em vez do preço padrão da plataforma. |
| `coparticipation` | **Não suportado via chave de API.** Toda criação falha com `403 partner_billing_not_chargeable` — ver seção 8. |

---

## 7. Saldo

Cada sala entregue debita a carteira da sua conta — o efeito exato depende do
seu `billing_mode` (seção 6). Nos modos que bloqueiam por saldo, sem saldo a
criação falha **antes** de gerar a sala — não cobra. Falha depois da reserva
estorna sozinha. Você só paga sala entregue.

> **Assinatura ativa dispensa a cobrança.** Se a carteira da sua conta tiver um
> plano de salas ilimitadas em vigor (semanal ou mensal), a sala é criada e
> **não debita nada** — mesmo em `billing_mode` que normalmente cobrariam
> (`prepaid`, `postpaid`, `discount`). Enquanto o plano estiver ativo, toda sala
> sai de graça por ele; quando expira, a cobrança volta a acontecer
> normalmente pelo `billing_mode` configurado.

---

## 8. Erros

| Código | `error` | O que fazer |
|---|---|---|
| `400` | `insufficient_wallet_balance` | **sem saldo** — ver aviso abaixo |
| `400` | — | falta `Idempotency-Key` ou payload inválido |
| `400` | `config_required` | ver 5.1 |
| `400` | `invalid_custom_config` | ver 5.1 |
| `400` | `use_rooms_custom` | ver 5.1 |
| `401` | — | chave ausente, inválida, revogada ou expirada |
| `402` | `insufficient_partner_balance` | sem saldo |
| `403` | `partner_inactive` | conta suspensa |
| `403` | `partner_billing_not_chargeable` | `billing_mode` da sua conta é `coparticipation` — não suportado via chave de API, ver aviso abaixo |
| `409` | `start_not_confirmed` | a Garena não confirmou o início — **a partida não começou**, ver seção 3.3 |
| `409` | `room_not_controllable` | o bot não está mais no comando da sala (já iniciada/liberada) |
| `429` | `rate_limited` | respeitar o header `Retry-After` |
| `503` | `room_host_offline` | o bot que hospedava a sala caiu — ver seção 3.3 e o aviso abaixo |
| `503` | — | sem capacidade no momento — **não cobrou**, tente de novo |
| `424` | `game_refused_room` | o jogo recusou a sala (cobrança estornada) |
| `501` | `custom_config_not_supported` | `POST /rooms/custom` com `config` válida, mas sem engine capaz de aplicá-la — ver seção 12 |

> **Saldo insuficiente tem DOIS códigos.** O caso mais comum
> (`insufficient_wallet_balance`) volta como **400, não 402** — a hospedagem
> intercepta 402, então ele foi movido de propósito. Trate os dois casando pelo
> campo `error`, não só pelo status: um bot que só olha 402 mostra "erro genérico"
> em vez de "sem saldo".

> **O `503` também tem DOIS casos — separe pelo campo `error`, igual ao saldo.**
> `503` sem `error` é falta de capacidade na criação da sala (não cobrou, tente de
> novo). `503 room_host_offline` vem do `/start` e é outra coisa inteiramente: a sala
> existe e foi cobrada, o que caiu foi o bot que a hospedava. Um bot que trate os dois
> como "sem capacidade" fica retentando `POST /rooms` em vez de repetir o `/start` (ou
> de liberar a sala perdida). A regra é a mesma do aviso de saldo acima: case pelo
> `error`, não só pelo status.

> **`coparticipation` não funciona por chave de API.** O modo pressupõe um
> "membro" pagando da própria carteira enquanto o responsável recebe um %; uma
> chamada por chave de API não tem esse membro — só existe a conta dona da
> chave. Por isso `billing_mode=coparticipation` sempre recebe
> `403 partner_billing_not_chargeable` nesta API. `included`, por outro lado,
> funciona normalmente por chave de API: a sala sai grátis, sem gate de saldo.

O `429` diz qual limite estourou em `scope`:

```json
{ "error": "rate_limited", "scope": "room_per_minute", "limit": 5, "retry_after": 42 }
```

`scope` é `request_per_minute`, `room_per_minute` ou `room_per_day`.

---

## 9. Limites e cotas

Sua chave pode ter um teto de criações por **minuto** e/ou por **dia**
(`room_per_minute` / `room_per_day` — os mesmos `scope` da seção 8). Toda
resposta de `POST /rooms` — `201`, `200`, `202` ou `429` — traz cabeçalhos
padrão de mercado com o estado dessas janelas, pra você se autorregular em vez
de martelar o endpoint até tomar `429`:

| Header | Significa |
|---|---|
| `X-RateLimit-Limit-Minute` | teto da sua chave na janela de 1 minuto |
| `X-RateLimit-Remaining-Minute` | quanto ainda cabe nesta janela, já contando esta chamada |
| `X-RateLimit-Reset-Minute` | epoch em segundos em que a janela reseta |
| `X-RateLimit-Limit-Day` | mesma ideia, janela de 24h corridas |
| `X-RateLimit-Remaining-Day` | — |
| `X-RateLimit-Reset-Day` | — |

**Os dois pares sempre vêm.** Toda chave tem as duas janelas: ou o valor que
foi contratado pra ela, ou um teto de segurança da plataforma quando nada foi
contratado.

O teto de segurança não é cota comercial — é disjuntor. Ele está muito acima de
qualquer operação real (a plataforma não entregaria esse volume nem se você
pedisse) e existe só para um laço acidental no seu lado não derrubar o serviço
pra todo mundo. Se você chegar perto dele, é sinal de bug no seu código, não de
limite apertado.

Leia o valor do header em vez de assumir: ele diz o teto que vale pra sua chave
naquela janela, contratado ou não.

### 202 adiado: `queued` e `Retry-After`

Nem todo `202` é igual. A maioria é "ainda processando, pollar até resolver"
(seção 2). Mas dois mecanismos de proteção da plataforma podem **adiar** sua
criação em vez de processá-la na hora — eles nunca recusam, só atrasam:

- teto de criações simultâneas em voo pra sua chave;
- fatia justa sob escassez momentânea de capacidade — quando a demanda total
  aperta, a plataforma reparte a capacidade disponível entre as chaves ativas
  em vez de atender por ordem de chegada.

Quando um desses dois adia a sua criação, o corpo do `202` ganha um campo
`queued`, e a resposta ganha o header **`Retry-After`** (segundos) — os dois
vêm juntos, com o mesmo valor:

```json
{
  "requestId": "…",
  "status": "queued",
  "created": true,
  "queued": { "reason": "concurrency_limit", "retryAfterSec": 12 },
  "request": { "…": "…" }
}
```

`reason` é `concurrency_limit` ou `fair_share`. Nenhum dos dois diz quem mais
está consumindo — só o motivo genérico e quanto **você** precisa esperar.
Trate como qualquer outro `202`: pollar `GET /rooms/requests/:requestId`
respeitando o `Retry-After` em vez de repetir o `POST /rooms` — reenviar antes
da hora não fura a fila, só soma mais uma criação à mesma escassez que gerou a
espera.

### Crie a sala quando for usá-la

Toda sala criada reserva uma conta do pool até você chamar `release` —
inclusive se a partida nunca chegar a começar. Hoje, olhando o conjunto de
integrações ativas, uma média de **~1800 criações por dia** resulta em cerca
de **~500 inícios**, com um atraso médio de **~168s** entre criar e iniciar.
A maior parte das salas criadas nunca é usada de imediato — e cada uma segura
recurso do pool pelo tempo todo em que fica parada, o que é exatamente o que
os dois mecanismos acima existem para conter.

Prefira criar a sala **no momento em que os jogadores estão prontos para
entrar**, não antes. Se seu fluxo precisa de fila de espera ou reserva de
horário, resolva isso do seu lado antes de chamar `POST /rooms` — a chamada em
si deve ser o último passo antes de distribuir `room_id`/`password` aos
jogadores. Isso não é só cortesia com a plataforma: uma chave que segura menos
salas ociosas tem mais folga na própria cota e menos chance de esbarrar no
teto de concorrência ou na fatia justa acima.

---

## 10. Exemplo (discord.js)

```js
const crypto = require('node:crypto');

const BASE = (process.env.ZEROUN_ROUTER_URL || process.env.TN_ROUTER_URL); // https://zeroun-apps.shardweb.app
const KEY  = (process.env.ZEROUN_API_KEY || process.env.TN_API_KEY);    // zeroun_live_...

async function tn(path, { method = 'GET', body, idempotencyKey } = {}) {
  const headers = { 'Zeroun-API-Key': KEY, 'Content-Type': 'application/json' };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  const res = await fetch(`${BASE}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `http_${res.status}`);
    err.status = res.status;
    err.retryAfter = Number(res.headers.get('Retry-After')) || null;
    throw err;
  }
  return data;
}

async function createRoom(opts) {
  // Uma Idempotency-Key por operação: retry de rede não vira sala duplicada.
  const key = crypto.randomUUID();
  let out = await tn('/rooms', { method: 'POST', body: opts, idempotencyKey: key });

  // 202 = ainda processando. Poll até resolver.
  const deadline = Date.now() + 90_000;
  while (out.status !== 'completed' && out.status !== 'failed' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    out = await tn(`/rooms/requests/${out.requestId}`);
  }
  if (out.status !== 'completed') {
    throw new Error(out.request?.error?.message || 'room_create_failed');
  }
  return out.request.room;
}

client.on('interactionCreate', async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== 'sala') return;
  await i.deferReply({ ephemeral: true });
  try {
    const room = await createRoom({
      pref: 'cs_8_sem_carregamento',
      room_name: 'SALA X',
      password: '123',
    });
    await i.editReply(`Sala \`${room.room_id}\` • senha \`${room.password}\``);
    // guarde room.session_id: status/start/release dependem dele
  } catch (e) {
    // Saldo: 400 insufficient_wallet_balance OU 402 insufficient_partner_balance.
    if (e.message === 'insufficient_wallet_balance' || e.message === 'insufficient_partner_balance') {
      return i.editReply('Saldo insuficiente. Recarregue para criar salas.');
    }
    if (e.status === 429) return i.editReply(`Limite atingido. Tente em ${e.retryAfter}s.`);
    await i.editReply('Falha ao criar a sala. Tente novamente.');
  }
});
```

---

## 11. Boas práticas

- **Crie a sala quando for usá-la** (seção 9) — criar com antecedência segura
  uma conta do pool à toa e te deixa mais perto dos seus próprios limites de
  cota e concorrência.
- **Sempre feche a sala** (`release`), mesmo desistindo dela.
- **Uma `Idempotency-Key` por operação.** Reusar = replay; omitir = 400.
- **Não pollar agressivo**: `request_per_minute` conta requisição, não só sala.
  1,5s entre polls é suficiente. Num `202` adiado (seção 9), respeite o
  `Retry-After` em vez de pollar no intervalo padrão.
- **`503` não cobrou.** Retry com backoff, nunca em loop apertado.
- **Timeout de 30s no `/start`.** Ele é síncrono e leva ~9,5s no caso típico (podendo
  passar de 14s). Timeout curto corta no meio de um start que deu certo e faz seu bot
  reportar falha numa partida que começou. Se cortar mesmo assim, repita o POST: `200`
  = iniciou, `404` = não iniciou (seção 3.3).
- **`409` nunca é sucesso.** `start_not_confirmed` significa partida NÃO iniciada;
  anunciar sala com base num 409 é anunciar sala parada.
- **Nunca exponha a chave** — ela debita saldo real.

---

## 12. Notas do servidor ZEROUN APPS

Esta seção descreve o que o servidor Zeroun faz de diferente do texto acima. Tudo que não aparece aqui funciona como documentado.

### 12.1. Modos disponíveis

`GET /rooms/modes` lista cada `pref` com o estado dele. São 9 modos:

| Estado | Modos |
|---|---|
| `pronto` (config capturada do jogo) | `cs_8_sem_carregamento`, `cs_8_com_carregamento`, `cs_8_gelo_infinito`, `cs_8_full_capa`, `cs_8_ump_xm8` |
| `derivado` (montado a partir das configs capturadas; teste cada um em sala real antes de divulgar) | `cs_8_gelo_capa`, `cs_8_sem_carregamento_m2`, `cs_8_gelo_infinito_m2` |

Um `pref` que não está na lista recebe `400 invalid_pref` com os valores aceitos em `valid`. Para **acrescentar** um modo novo, descreva-o em `salasff/modos_zeroun.json` (instruções no próprio arquivo); ele aparece em `/rooms/modes` e passa a ser aceito sem reiniciar.

### 12.2. `POST /rooms/custom`

O corpo é validado exatamente como na seção 5.1 (mesmos erros `invalid_custom_config` e `details`). Uma `config` válida recebe `501 custom_config_not_supported`, porque ainda não existe o mapa entre `map`, `rounds`, `functions`, `attributes` e `shop` e os campos da config do jogo. Nada é cobrado.

### 12.3. `/edit` refaz a sala

O jogo não altera uma sala pronta. O `/edit` encerra a sala antiga e cria uma nova com os dados mesclados. O `session_id` continua o mesmo, mas **`room_id` muda** e os jogadores precisam entrar de novo. Use o `room_id` e a `password` que voltam na resposta.

### 12.4. `POST /rooms/:sessionId/chat`

```json
{ "message": "Bem-vindos!" }
```

Resposta `200 { "ok": true }`. Aceita também `text` ou `msg` no lugar de `message`. Máximo de 200 caracteres. Sem `message`: `400 message_required`.

### 12.5. Outras diferenças

- **`password`** só aceita números (o jogo recusa letras): `400 invalid_password`.
- **`skills` / `pet`**: `?profiles=1` responde `profiles_error: true` e os campos continuam vazios.
- **`fresh`**: o `/status` sempre consulta a sala ao vivo; `fresh=0` não muda nada.
- **`emulator`**: o jogador conta como emulador quando o `emulator_score` dele é maior ou igual a `EMULATOR_SCORE_MIN` (padrão `1`, ajustável no `.env`).
- **`headshots`** do `/result` vem sempre `null`.
- **Expiração**: sala que não inicia em 15 minutos é encerrada, mesmo sem `autostart`.
- **Limites**: `ZEROUN_RATE_PER_MIN` (padrão 60), `ZEROUN_RATE_PER_DAY` (padrão 20000) e `ZEROUN_REQ_PER_MIN` (padrão 600) no `.env`.
- **Cobrança**: chave de API filho = `prepaid` (debita o saldo do filho, estorna em falha). Qualquer outra chave = `included`.
- **Chaves**: `Zeroun_Apps_API` e as chaves `ZEROUN_...` já existentes funcionam no header `Zeroun-API-Key`.
