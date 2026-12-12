/**
 * xp_farm.js — Farm de EXP para contas nível 2 → nível 5 (XP Rooms).
 *
 * Estratégia: uma conta "host" nível 5+ cria uma sala personalizada e as
 * contas nível 2 entram nela como jogadores (AFK). O host inicia a partida e
 * todos permanecem conectados até o fim — sobrevivência/colocação rende EXP.
 *
 * Requisitos:
 *  - Conta host NÍVEL 5+ (exigência da Garena), online no pool
 *    (Contas/room-accounts.txt), configurada em xp_farm_host_uid.
 *  - Demais contas do pool com nível < xp_farm_alvo_nivel viram "farmers".
 *
 * Avisos:
 *  - Requer validação empírica: (1) o servidor aceitar o pacote de entrada em
 *    sala (criarPacoteEntrarSalaSpec); (2) salas personalizadas ainda
 *    concederem EXP nesta versão do jogo.
 *  - Violação dos ToS da Garena: risco real de banimento das contas.
 *
 * Ativação: config.json → "xp_farm_enabled": true (hot-reload).
 */

const { Logger } = require('./utils');
const configManager = require('./config_manager');
const roomBridge = require('./room_bridge');

const C = (chave, padrao) => configManager.get(chave) ?? padrao;

let _ativo = false;
let _concluidos = new Set();
let _partidasFeitas = 0;
let _abortado = false;

function _sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function _checarConfig() {
    return {
        enabled: C('xp_farm_enabled', false) === true,
        hostUid: String(C('xp_farm_host_uid', '') || '').trim(),
        modo: parseInt(C('xp_farm_modo', 1)) || 1,
        nomeSala: String(C('xp_farm_nome_sala', 'XP Farm') || 'XP Farm'),
        senhaSala: String(C('xp_farm_senha_sala', '1234') || '1234'),
        alvoNivel: parseInt(C('xp_farm_alvo_nivel', 5)) || 5,
        maxJogadores: parseInt(C('xp_farm_max_jogadores', 8)) || 8,
        maxPartidas: parseInt(C('xp_farm_max_partidas', 20)) || 20,
        duracaoPartidaMin: parseInt(C('xp_farm_duracao_partida_min', 10)) || 10,
        pausaEntrePartidasS: parseInt(C('xp_farm_pausa_entre_partidas_s', 30)) || 30,
        verificarStats: C('xp_farm_verificar_stats', true) !== false,
        abortarSemStats: C('xp_farm_abortar_sem_stats', true) !== false,
    };
}

function _poolClients() {
    return roomBridge.roomClientsPool || {};
}

async function _nivelDe(client) {
    try {
        return await client.obterNivelConta();
    } catch (e) {
        return null;
    }
}

async function _gamesDe(client, uid) {
    try {
        const stats = await client.obter_stats_jogador(uid, 'br');
        return stats ? Number(stats.games || 0) : null;
    } catch (e) {
        return null;
    }
}

function _limparEstados(clients) {
    for (const c of clients) {
        if (!c) continue;
        try {
            c.temSalaAtiva = false;
            c.aguardandoInicio = false;
            c.aguardandoSalaCriada = false;
            c.estadoSala = "ESPERANDO_COMECAR";
            c.jogadoresSala = {};
        } catch (e) { /* ignore */ }
    }
}

// ─── Ciclo de 1 partida ─────────────────────────────────────
async function _executarCiclo(cfg) {
    const pool = _poolClients();
    const host = pool[cfg.hostUid];

    if (!host) {
        Logger.aviso("XP-FARM", `Host ${cfg.hostUid} nao esta online no pool. Adicione a conta ao room-accounts.txt e aguarde o login.`);
        return;
    }

    Logger.sistema(`[XP-FARM] Verificando nivel do host ${cfg.hostUid}...`);
    const nivelHost = await _nivelDe(host);
    if (nivelHost === null) {
        Logger.erro("XP-FARM", `Nao foi possivel obter o nivel do host ${cfg.hostUid}. Abortando farm.`);
        _abortado = true;
        return;
    }
    if (nivelHost < cfg.alvoNivel) {
        Logger.erro("XP-FARM", `Host ${cfg.hostUid} e nivel ${nivelHost} (< ${cfg.alvoNivel}). A Garena exige nivel ${cfg.alvoNivel}+ para criar sala. Suba a conta ou troque o host. Abortando farm.`);
        _abortado = true;
        return;
    }

    // Seleciona farmers (pool, abaixo do alvo, fora as ja concluidas)
    const farmers = [];
    for (const [uid, client] of Object.entries(pool)) {
        if (uid === cfg.hostUid) continue;
        if (_concluidos.has(uid)) continue;
        if (client.temSalaAtiva) continue;
        const nivel = await _nivelDe(client);
        if (nivel === null) continue;
        if (nivel >= cfg.alvoNivel) { _concluidos.add(uid); continue; }
        farmers.push({ uid, client, nivel });
        if (farmers.length >= cfg.maxJogadores) break;
    }

    if (farmers.length === 0) {
        Logger.sistema(`[XP-FARM] Nenhum farmer abaixo do nivel ${cfg.alvoNivel} disponivel. ${_concluidos.size} contas ja concluidas.`);
        if (_concluidos.size > 0) _abortado = true;
        return;
    }

    Logger.sistema(`[XP-FARM] Partida ${_partidasFeitas + 1}/${cfg.maxPartidas} | Host=${cfg.hostUid} (nv ${nivelHost}) | Farmers=${farmers.map(f => `${f.uid}(nv${f.nivel})`).join(", ")}`);

    // Baseline de partidas (para confirmar que a partida contou)
    const statsRef = farmers[0].client;
    const gamesAntes = cfg.verificarStats ? await _gamesDe(statsRef, farmers[0].uid) : null;

    // 1. Host cria a sala
    const [roomId, erroCriar] = await host.criarSala(cfg.modo, cfg.senhaSala, cfg.nomeSala);
    if (!roomId) {
        Logger.erro("XP-FARM", `Host nao conseguiu criar a sala: ${erroCriar}`);
        return;
    }
    Logger.sistema(`[XP-FARM] Sala criada pelo host: RoomID=${roomId}`);

    // 2. Farmers entram na sala
    let entraram = 0;
    for (const f of farmers) {
        const [ok, err] = await f.client.entrarEmSala(roomId, cfg.senhaSala);
        if (ok) {
            entraram++;
            Logger.sistema(`[XP-FARM] Farmer ${f.uid} entrou na sala ${roomId}`);
        } else {
            Logger.aviso("XP-FARM", `Farmer ${f.uid} falhou ao entrar: ${err}`);
        }
    }
    if (entraram === 0) {
        Logger.erro("XP-FARM", "Nenhum farmer conseguiu entrar na sala. Abortando ciclo (possivel recusa do pacote de join).");
        _limparEstados([host, ...farmers.map(f => f.client)]);
        return;
    }

    // 3. Host inicia a partida (GO)
    const [okGo, errGo] = await host.iniciarPartida(roomId, true);
    if (!okGo) {
        Logger.erro("XP-FARM", `Falha ao iniciar a partida: ${errGo}`);
        _limparEstados([host, ...farmers.map(f => f.client)]);
        return;
    }
    Logger.sistema(`[XP-FARM] Partida iniciada! AFK por ${cfg.duracaoPartidaMin}min...`);

    // 4. Espera (AFK) — conexoes mantidas pelos heartbeats ja existentes
    const totalMs = cfg.duracaoPartidaMin * 60 * 1000;
    const passo = 10000;
    for (let esperado = 0; esperado < totalMs && _ativo; esperado += passo) {
        await _sleep(Math.min(passo, totalMs - esperado));
    }

    if (!_ativo) return;

    // 5. Verificacao pos-partida (games +1 = partida contabilizada)
    if (cfg.verificarStats && gamesAntes !== null) {
        const gamesDepois = await _gamesDe(statsRef, farmers[0].uid);
        if (gamesDepois !== null && gamesDepois <= gamesAntes) {
            Logger.aviso("XP-FARM", `games nao aumentou (${gamesAntes} -> ${gamesDepois}). A partida pode nao ter contado (sala personalizada sem EXP?).`);
            if (cfg.abortarSemStats) {
                Logger.erro("XP-FARM", "Abortando farm: sem confirmacao de partida contabilizada. Ajuste as configs ou desative xp_farm_abortar_sem_stats.");
                _abortado = true;
                _limparEstados([host, ...farmers.map(f => f.client)]);
                return;
            }
        } else if (gamesDepois !== null) {
            Logger.sistema(`[XP-FARM] Partida contabilizada (games ${gamesAntes} -> ${gamesDepois}).`);
        }
    }

    // 6. Checagem de nivel dos farmers
    for (const f of farmers) {
        const nivel = await _nivelDe(f.client);
        if (nivel !== null && nivel >= cfg.alvoNivel) {
            _concluidos.add(f.uid);
            Logger.sistema(`[XP-FARM] 🎉 Conta ${f.uid} agora e nivel ${nivel}! Concluida (${_concluidos.size} total).`);
        } else {
            Logger.sistema(`[XP-FARM] Conta ${f.uid} ainda no nivel ${nivel ?? "?"} (alvo ${cfg.alvoNivel}).`);
        }
    }

    _limparEstados([host, ...farmers.map(f => f.client)]);
    _partidasFeitas++;
}

// ─── Loop principal ─────────────────────────────────────────
async function _loop() {
    while (_ativo && !_abortado) {
        try {
            const cfg = await _checarConfig();
            if (!cfg.enabled) {
                Logger.sistema("[XP-FARM] Desativado via config. Encerrando.");
                _ativo = false;
                return;
            }
            if (!cfg.hostUid) {
                Logger.erro("XP-FARM", "xp_farm_host_uid nao configurado. Farm desativado ate definir o host nivel 5+.");
                _ativo = false;
                return;
            }
            const salasAtivasCount = Object.keys(roomBridge.salasAtivas || {}).length;
            if (salasAtivasCount > 0) {
                await _sleep(15000);
                continue;
            }
            if (_partidasFeitas >= cfg.maxPartidas) {
                Logger.sistema(`[XP-FARM] Limite de ${cfg.maxPartidas} partidas atingido. Encerrando.`);
                _ativo = false;
                return;
            }
            await _executarCiclo(cfg);
            if (_ativo && !_abortado) await _sleep(cfg.pausaEntrePartidasS * 1000);
        } catch (e) {
            Logger.erro("XP-FARM", `Erro no loop: ${e.message}`);
            await _sleep(15000);
        }
    }
}

function iniciarXpFarm() {
    if (_ativo) return;
    _ativo = true;
    _abortado = false;
    _concluidos = new Set();
    _partidasFeitas = 0;
    _loop().catch(e => Logger.erro("XP-FARM", `Loop encerrou com erro: ${e.message}`));
}

module.exports = { iniciarXpFarm };