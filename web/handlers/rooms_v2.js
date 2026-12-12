/**
 * rooms_v2.js — API ZEROUN APPS (/rooms/*), conforme DOCUMENTACAO_API.md
 * Camada em cima da bridge (room_bridge.js): cria, consulta, inicia, expulsa,
 * edita, libera e le o resultado das salas, com Idempotency-Key, limites,
 * cobranca (API filho), webhook assinado e sessoes estaveis (session_id).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const https = require('https');
const mw = require('../middleware/middleware');
const h = require('./helpers');
const api = require('./api_handlers');
const rc = require('../../room_custom');
const { Logger } = require('../../utils');

// ───────────────────────── Modos (pref) ─────────────────────────
// Somente modos que o servidor sabe montar. base = config capturada do jogo (room_custom.BASES).
// Para ACRESCENTAR um modo novo, descreva-o em salasff/modos_zeroun.json (campos sobre uma base, ou config_hex completa).
const PREFS = {
    cs_8_sem_carregamento: { nome: 'Sem carregamento', base: 1 },
    cs_8_com_carregamento: { nome: 'Com carregamento', base: 4 },
    cs_8_gelo_infinito: { nome: 'Gelo infinito', base: 2 },
    cs_8_gelo_capa: { nome: 'Gelo infinito + Full capa', base: 2, campos: { 18: 547628104 }, derivado: true },
    cs_8_full_capa: { nome: 'Full capa', base: 3 },
    cs_8_ump_xm8: { nome: 'Full UMP & XM8', base: 5 },
    cs_8_sem_carregamento_m2: { nome: 'Sem carregamento M2', base: 1, ouroRound1: 1500, derivado: true },
    cs_8_gelo_infinito_m2: { nome: 'Gelo infinito M2', base: 2, ouroRound1: 1500, derivado: true },
};
const ARQ_MODOS = path.join(__dirname, '..', '..', 'modos_zeroun.json');
let _modosCache = { mtime: 0, data: {} };
function modosUsuario() {
    try {
        const st = fs.statSync(ARQ_MODOS);
        if (st.mtimeMs !== _modosCache.mtime) _modosCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(ARQ_MODOS, 'utf8')) };
        return _modosCache.data || {};
    } catch (e) { return {}; }
}
// O ouro de cada round fica nos campos 22 e 34 da config: um "0d" (13 rounds) seguido de 13 valores de 4 bytes (little-endian).
// Troca so o ouro do round 1 (9950 -> N); o tamanho dos campos nao muda.
function ouroRound1(hex, ouro) {
    const le = Buffer.alloc(4); le.writeUInt32LE(ouro);
    const ov = {};
    for (const f of [22, 34]) {
        const c = rc.descreverCampos(hex).find((x) => x.campo === f && x.tipo === 'bytes');
        if (!c) throw new Error(`campo ${f} ausente`);
        const novo = c.hex.replace(/(9d640d)de260000/, `$1${le.toString('hex')}`);
        if (novo === c.hex) throw new Error(`ouro do round 1 nao encontrado no campo ${f}`);
        ov[f] = `hex:${novo}`;
    }
    return rc.aplicarCampos(hex, ov);
}
function defDe(pref) {
    if (PREFS[pref]) return PREFS[pref];
    const u = modosUsuario()[pref];
    if (u && typeof u === 'object' && /^cs_8_[a-z0-9_]+$/.test(pref)) return { nome: u.nome || pref, base: Number(u.base) || 1 };
    return null;
}
function listarPrefs() {
    const o = { ...PREFS };
    for (const k of Object.keys(modosUsuario())) { const d = defDe(k); if (d && !o[k]) o[k] = d; }
    return o;
}
// -> { pref, nome, clientMode, configHex, estado } | null (pref desconhecido) | { pendente: true }
function resolverPref(pref) {
    const def = defDe(pref);
    if (!def) return null;
    const user = modosUsuario()[pref];
    const spec = (user && typeof user === 'object' && !String(pref).startsWith('_')) ? user : (def.pendente ? null : def);
    if (!spec) return { pref, nome: def.nome, pendente: true };
    const base = Number(spec.base) || def.base || 1;
    if (spec.ouroRound1 === undefined && !user && def.ouroRound1 !== undefined) spec.ouroRound1 = def.ouroRound1;
    let hex;
    if (spec.config_hex) {
        hex = String(spec.config_hex).replace(/\s+/g, '').toLowerCase();
        if (!/^([0-9a-f]{2})+$/.test(hex)) return { pref, nome: def.nome, pendente: true, erro: 'config_hex invalido em modos_zeroun.json' };
    } else {
        const baseHex = rc.baseHexDoModo(base);
        hex = spec.campos && Object.keys(spec.campos).length ? rc.aplicarCampos(baseHex, spec.campos) : baseHex;
        if (spec.ouroRound1 !== undefined) {
            try { hex = ouroRound1(hex, Number(spec.ouroRound1)); } catch (e) { return { pref, nome: def.nome, pendente: true, erro: e.message }; }
        }
    }
    return { pref, nome: def.nome, clientMode: base, configHex: hex, estado: user ? 'configurado' : (def.derivado ? 'derivado' : 'pronto') };
}
const PREF_PADRAO = 'cs_8_sem_carregamento';

// ───────────────────────── Estado persistido ─────────────────────────
const ARQ_STORE = path.join(__dirname, '..', '..', 'DB_SYSTEM', 'rooms_v2.json');
let store = { sessions: {}, requests: {}, idem: {} };
try { store = Object.assign(store, JSON.parse(fs.readFileSync(ARQ_STORE, 'utf8'))); } catch (e) { /* primeiro uso */ }
// Pedido que ficou "processing" quando o servidor caiu nunca termina: vira falha e a Idempotency-Key e liberada.
for (const [id, r] of Object.entries(store.requests)) {
    if (r.status === 'processing') { r.status = 'failed'; r.public = { error: { message: 'servidor reiniciou durante a criacao' } }; }
}
for (const [k, v] of Object.entries(store.idem)) if (store.requests[v.requestId] && store.requests[v.requestId].status === 'failed') delete store.idem[k];
let _saveTimer = null;
function salvar() {
    if (_saveTimer) return;
    _saveTimer = setTimeout(() => {
        _saveTimer = null;
        const limite = Date.now() - 24 * 3600 * 1000;
        for (const [id, s] of Object.entries(store.sessions)) if ((s.created_ms || 0) < limite) delete store.sessions[id];
        for (const [id, r] of Object.entries(store.requests)) if ((r.created_ms || 0) < limite) delete store.requests[id];
        for (const [k, v] of Object.entries(store.idem)) if ((v.ms || 0) < limite) delete store.idem[k];
        try {
            fs.mkdirSync(path.dirname(ARQ_STORE), { recursive: true });
            fs.writeFileSync(ARQ_STORE + '.tmp', JSON.stringify(store));
            fs.renameSync(ARQ_STORE + '.tmp', ARQ_STORE);
        } catch (e) { Logger.api(`[ROOMS] falha ao salvar estado: ${e.message}`); }
    }, 400);
}

// ───────────────────────── Utilidades ─────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function send(res, code, body, headers) {
    if (headers) for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    mw.jsonResponse(res, body, code);
}
function bridge(p, data) {
    return new Promise((resolve) => {
        api.proxyToBridgeWithCallback(p, data, (err, code, buf) => {
            if (err) return resolve({ code: 503, body: { status: 'BRIDGE_OFFLINE' } });
            let j = null;
            try { j = JSON.parse(buf.toString()); } catch (e) { /* ignore */ }
            resolve({ code, body: j || {} });
        });
    });
}
function extrairChave(req) {
    const t = String(req.headers['zeroun-api-key'] || req.headers['tn-api-key'] || req.headers['x-api-key'] || '').trim();
    if (t) return t;
    const a = String(req.headers['authorization'] || '').trim();
    return a.startsWith('Bearer ') ? a.slice(7).trim() : a;
}
const novoId = (p, n = 16) => `${p}${crypto.randomBytes(n).toString('hex')}`;
const EMU_MIN = Number(process.env.EMULATOR_SCORE_MIN) || 1;

// ───────────────────────── Limites (X-RateLimit-*) ─────────────────────────
const LIM_MIN = Number((process.env.ZEROUN_RATE_PER_MIN || process.env.TN_RATE_PER_MIN)) || 60;
const LIM_DIA = Number((process.env.ZEROUN_RATE_PER_DAY || process.env.TN_RATE_PER_DAY)) || 20000;
const LIM_REQ = Number((process.env.ZEROUN_REQ_PER_MIN || process.env.TN_REQ_PER_MIN)) || 600;
const janelas = {};
function janela(key) { return (janelas[key] = janelas[key] || { room_min: [], room_day: [], req_min: [] }); }
function podar(arr, ms) { const lim = Date.now() - ms; while (arr.length && arr[0] < lim) arr.shift(); }
function cabecalhosLimite(key) {
    const j = janela(key); podar(j.room_min, 60000); podar(j.room_day, 86400000);
    const rs = (arr, ms) => Math.ceil(((arr[0] || Date.now()) + ms) / 1000);
    return {
        'X-RateLimit-Limit-Minute': LIM_MIN, 'X-RateLimit-Remaining-Minute': Math.max(0, LIM_MIN - j.room_min.length), 'X-RateLimit-Reset-Minute': rs(j.room_min, 60000),
        'X-RateLimit-Limit-Day': LIM_DIA, 'X-RateLimit-Remaining-Day': Math.max(0, LIM_DIA - j.room_day.length), 'X-RateLimit-Reset-Day': rs(j.room_day, 86400000),
    };
}
// retorna null se liberado, ou { scope, limit, retry_after }
function checarRequisicao(key) {
    const j = janela(key); podar(j.req_min, 60000);
    if (j.req_min.length >= LIM_REQ) return { scope: 'request_per_minute', limit: LIM_REQ, retry_after: Math.max(1, Math.ceil((j.req_min[0] + 60000 - Date.now()) / 1000)) };
    j.req_min.push(Date.now());
    return null;
}
function checarCriacao(key) {
    const j = janela(key); podar(j.room_min, 60000); podar(j.room_day, 86400000);
    if (j.room_min.length >= LIM_MIN) return { scope: 'room_per_minute', limit: LIM_MIN, retry_after: Math.max(1, Math.ceil((j.room_min[0] + 60000 - Date.now()) / 1000)) };
    if (j.room_day.length >= LIM_DIA) return { scope: 'room_per_day', limit: LIM_DIA, retry_after: Math.max(1, Math.ceil((j.room_day[0] + 86400000 - Date.now()) / 1000)) };
    j.room_min.push(Date.now()); j.room_day.push(Date.now());
    return null;
}
function devolverCriacao(key) { const j = janela(key); j.room_min.pop(); j.room_day.pop(); }

// ───────────────────────── Webhook (callback) ─────────────────────────
const EVENTOS = ['room.updated', 'room.started', 'room.result'];
function ipPrivado(ip) {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('::ffff:')) return ipPrivado(v.slice(7));
    return v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
}
function lookupSeguro(host, opts, cb) {
    dns.lookup(host, { all: true }, (err, addrs) => {
        if (err) return cb(err);
        if (!addrs.length || addrs.some((a) => ipPrivado(a.address))) return cb(new Error('endereco_interno'));
        cb(null, addrs[0].address, addrs[0].family);
    });
}
// -> { callback } ou { erro: 'mensagem' }
async function validarCallback(cb) {
    if (cb === undefined || cb === null) return { callback: null };
    if (typeof cb !== 'object' || Array.isArray(cb)) return { erro: 'callback_url_invalida' };
    if (!cb.url) return { erro: 'callback_url_obrigatoria' };
    let u;
    try { u = new URL(String(cb.url)); } catch (e) { return { erro: 'callback_url_invalida' }; }
    if (u.protocol !== 'https:') return { erro: 'callback_url_precisa_ser_https' };
    if (u.port && u.port !== '443') return { erro: 'callback_url_porta_nao_permitida' };
    if (u.username || u.password) return { erro: 'callback_url_nao_pode_ter_credencial' };
    if (typeof cb.secret !== 'string' || cb.secret.length < 16) return { erro: 'callback_secret_precisa_ter_16_caracteres' };
    let events = EVENTOS;
    if (cb.events !== undefined) {
        if (!Array.isArray(cb.events) || cb.events.some((e) => !EVENTOS.includes(e))) return { erro: 'callback_events_invalidos' };
        events = cb.events;
    }
    const host = u.hostname.replace(/^\[|\]$/g, '');
    try {
        const addrs = net.isIP(host) ? [{ address: host }] : await dns.promises.lookup(host, { all: true });
        if (!addrs.length || addrs.some((a) => ipPrivado(a.address))) return { erro: 'callback_url_aponta_para_rede_interna' };
    } catch (e) { return { erro: 'callback_url_invalida' }; }
    return { callback: { url: u.toString(), secret: cb.secret, events } };
}
const ESPERAS = [1000, 5000, 30000, 120000, 600000];
function entregar(sess, event, data) {
    const cb = sess.callback;
    if (!cb || !cb.events.includes(event)) return;
    const id = novoId('dlv_');
    const sent_at = new Date().toISOString();
    const corpo = JSON.stringify({ id, event, sent_at, data });
    const tentar = (n) => {
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = crypto.createHmac('sha256', cb.secret).update(`${ts}.${corpo}`).digest('hex');
        const u = new URL(cb.url);
        const req = https.request({
            hostname: u.hostname, port: 443, path: u.pathname + u.search, method: 'POST', lookup: lookupSeguro, timeout: 10000,
            headers: {
                'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(corpo), 'User-Agent': 'ZerounApps-Webhook/1',
                'X-ZerounApps-Delivery': id, 'X-ZerounApps-Event': event, 'X-ZerounApps-Timestamp': ts, 'X-ZerounApps-Signature': `sha256=${sig}`,
            },
        }, (r) => {
            r.resume();
            const c = r.statusCode;
            if (c >= 200 && c < 300) return;
            if (c >= 400 && c < 500 && c !== 408 && c !== 429) return; // "esse endereco nao quer isso"
            falhou();
        });
        const falhou = () => { if (n < ESPERAS.length) setTimeout(() => tentar(n + 1), ESPERAS[n]); };
        req.on('timeout', () => req.destroy());
        req.on('error', falhou);
        req.end(corpo);
    };
    tentar(0);
}

// ───────────────────────── Sessoes ─────────────────────────
function acharSessao(id) {
    if (store.sessions[id]) return store.sessions[id];
    return Object.values(store.sessions).find((s) => String(s.room_id) === String(id)) || null;
}
function salaPublica(s, extra) {
    return Object.assign({ session_id: s.session_id, room_id: s.room_id, room_name: s.room_name, password: s.password, pref: s.pref, status: s.started ? 'started' : (s.released ? 'completed' : 'active') }, extra || {});
}
// Consulta a bridge e monta o objeto do GET /status.
async function montarStatus(s) {
    const [info, chk] = await Promise.all([bridge('/bridge/info-room', { sshash: s.sshash }), bridge('/bridge/check-room', { sshash: s.sshash })]);
    if (info.code === 404) return null;
    const r = info.body.room || {};
    const lista = info.body.players || [];
    const teamsMap = {}; const spectators = []; const emuls = [];
    for (const p of lista) {
        const slot = { index: Number(p.slot) || 0, uid: String(p.id), name: p.nickname, emulator: Number(p.emulator_score) >= EMU_MIN, skills: [], pet: null };
        if (slot.emulator) emuls.push(slot.uid);
        // time 0 = sem time (observador); 1 e 2 = times do 4x4
        if (!p.team) spectators.push(slot); else (teamsMap[p.team] = teamsMap[p.team] || []).push(slot);
    }
    const teams = Object.keys(teamsMap).map(Number).sort((a, b) => a - b).map((i) => ({ index: i, slots: teamsMap[i].sort((a, b) => a.index - b.index) }));
    const jogadores = teams.reduce((n, t) => n + t.slots.length, 0);
    const hostOnline = chk.body.bot_conectado !== false;
    const estado = chk.body.status_atual || r.estado || '';
    return {
        room: {
            session_id: s.session_id, request_id: s.request_id || null, id: String(s.room_id), name: s.room_name, password: s.password,
            invite_code: info.body.room && r.room_qr_code ? String(r.room_qr_code) : null, invite_link: r.room_link || null,
            mode: s.pref, status: ['SALA_INICIADA'].includes(estado) ? 'started' : (['CANCELADA', 'TIMEOUT_15MIN', 'FALHA_AO_COMECAR'].includes(estado) ? 'completed' : 'active'),
            players: jogadores, max_players: 8, spectators: spectators.length,
        },
        teams, spectators, emulator_players: emuls, emulator_count: emuls.length,
        host_online: hostOnline, verified_at: new Date().toISOString(),
        status_stale: !hostOnline, status_error: hostOnline ? null : 'room_host_offline',
        profiles_partial: false, profiles_error: false, _estado: estado,
    };
}
function statusPublico(st, profiles) {
    const { _estado, ...out } = st;
    if (profiles) out.profiles_error = true; // skills/pet ainda nao sao buscados por este servidor
    return out;
}

// ───────────────────────── Vigia de sala (webhook) ─────────────────────────
const vigias = {};
function pararVigia(id) { if (vigias[id]) { clearInterval(vigias[id].t); delete vigias[id]; } }
function iniciarVigia(s) {
    if (!s.callback || vigias[s.session_id]) return;
    const v = vigias[s.session_id] = { ultimo: null, pend: null, t: null, busy: false };
    v.t = setInterval(async () => {
        if (v.busy) return; v.busy = true;
        try {
            if (s.released) return pararVigia(s.session_id);
            if (!s.started) {
                const st = await montarStatus(s);
                if (!st) return pararVigia(s.session_id);
                const foto = JSON.stringify([st.teams, st.spectators, st.room.name, st.room.password, st.host_online]);
                if (foto !== v.ultimo) {
                    const primeira = v.ultimo === null; v.ultimo = foto;
                    if (!primeira) {
                        clearTimeout(v.pend);
                        v.pend = setTimeout(() => entregar(s, 'room.updated', statusPublico(st)), 1000); // rajada vira um evento so
                    }
                }
            } else {
                if (!s.result_notified) {
                    const r = await montarResultado(s);
                    if (r.code === 200 && r.body.status !== 'jogando') { s.result_notified = true; salvar(); entregar(s, 'room.result', r.body); pararVigia(s.session_id); }
                    else if (r.code === 404) { pararVigia(s.session_id); }
                }
            }
        } catch (e) { /* tenta de novo no proximo ciclo */ } finally { v.busy = false; }
    }, s.started ? 10000 : 4000);
}

// ───────────────────────── Resultado ─────────────────────────
async function montarResultado(s) {
    const r = await bridge('/bridge/result-room', { sshash: s.sshash, oauth_key: s.key });
    if (r.code === 404) return { code: 404, body: { error: 'result_not_found' } };
    if (r.code >= 500 || r.body.status !== 'OK') return { code: 503, body: { error: 'result_unavailable' } };
    const b = r.body;
    const algumJogou = (b.jogaram || 0) > 0;
    const passou25 = s.started_ms && Date.now() - s.started_ms > 25 * 60 * 1000;
    const status = algumJogou ? 'finalizada' : (passou25 ? 'no_match' : 'jogando');
    const porTime = {};
    for (const p of b.players || []) {
        const jogou = status === 'finalizada' && (p.kills > 0 || p.deaths > 0 || p.assists > 0 || p.dano > 0 || p.partidas >= 1);
        const t = p.team || 1;
        (porTime[t] = porTime[t] || []).push({
            account_id: Number(p.uid), nickname: p.nickname || null, team: t, platform: 'mobile',
            kills: jogou ? p.kills : null, deaths: jogou ? p.deaths : null, damage: jogou ? p.dano : null, headshots: null,
            mvp: status === 'finalizada' ? false : null, mvp_medal: null, won: status === 'finalizada' ? (b.time_vencedor === t) : null, played: !!jogou,
        });
    }
    const teams = Object.keys(porTime).map(Number).sort((a, c) => a - c).map((t) => {
        const players = porTime[t];
        if (status === 'finalizada') { // um MVP por time: ouro no vencedor, prata no derrotado
            const top = players.filter((p) => p.played).sort((x, y) => (y.kills - x.kills) || (y.damage - x.damage))[0];
            if (top) { top.mvp = true; top.mvp_medal = b.time_vencedor === t ? 'gold' : 'silver'; }
        }
        return { team: t, won: status === 'finalizada' ? b.time_vencedor === t : null, players };
    });
    return {
        code: 200,
        body: {
            roomId: String(s.room_id), sessionId: s.session_id, status, poll_after_seconds: status === 'jogando' ? 10 : null,
            started_at: s.started_at || null, finished_at: status === 'finalizada' ? (s.finished_at = s.finished_at || new Date().toISOString()) : null,
            teams, note: 'headshots nao e rastreado por este servidor (sempre null).',
        },
    };
}

// ───────────────────────── Validacao de /rooms/custom ─────────────────────────
const MAPAS = { bermuda: 1, purgatorio: 3, 'purgatório': 3, purgatory: 3, kalahari: 4, nova_terra: 22, 'nova terra': 22, novaterra: 22, nexterra: 22, solara: 29 };
const MAPA_NOME = { 1: 'bermuda', 3: 'purgatorio', 4: 'kalahari', 22: 'nova_terra', 29: 'solara' };
const FUNCOES = ['loadout', 'unlimited_gloo', 'unlimited_ammo', 'head_shot_only', 'no_airdrop', 'no_vehicle', 'hide_kill_info', 'no_fall_damage', 'no_skill', 'no_power_gun', 'acc_total_stats', 'no_uav', 'no_bomb'];
const ATRIBUTOS = { hp: [200, 500, 50, 1], ep: [0, 50, 200], speed: [100, 50, 125, 200], jump: [100, 200, 400] };
let LOJA = {};
try { LOJA = JSON.parse(fs.readFileSync(path.join(__dirname, 'zeroun_shop_items.json'), 'utf8')); } catch (e) { /* sem tabela de itens */ }
function validarConfigCustom(c) {
    const det = [];
    const erro = (p, m) => det.push({ path: p, message: m });
    if (!c || typeof c !== 'object' || Array.isArray(c)) return [{ path: 'config', message: 'objeto obrigatório' }];
    const conhecidas = ['map', 'rounds', 'functions', 'attributes', 'shop', 'gold_per_round'];
    for (const k of Object.keys(c)) if (!conhecidas.includes(k)) erro(`config.${k}`, 'chave desconhecida');
    const mk = String(c.map ?? '').trim().toLowerCase();
    if (!(mk in MAPAS) && !MAPA_NOME[Number(mk)]) erro('config.map', 'valores aceitos: bermuda, purgatorio, kalahari, nova_terra, solara');
    const rounds = c.rounds;
    if (!Number.isInteger(rounds) || rounds < 7 || rounds > 30) erro('config.rounds', 'inteiro de 7 a 30');
    if (!c.functions || typeof c.functions !== 'object' || Array.isArray(c.functions)) erro('config.functions', 'obrigatório');
    else {
        for (const k of Object.keys(c.functions)) if (!FUNCOES.includes(k)) erro(`config.functions.${k}`, 'chave desconhecida');
        for (const k of FUNCOES) if (typeof c.functions[k] !== 'boolean') erro(`config.functions.${k}`, 'obrigatório, booleano');
    }
    if (!c.attributes || typeof c.attributes !== 'object' || Array.isArray(c.attributes)) erro('config.attributes', 'obrigatório');
    else {
        for (const k of Object.keys(c.attributes)) if (!ATRIBUTOS[k]) erro(`config.attributes.${k}`, 'chave desconhecida');
        for (const [k, vals] of Object.entries(ATRIBUTOS)) if (!vals.includes(c.attributes[k])) erro(`config.attributes.${k}`, `obrigatório, valores aceitos: ${vals.join(', ')}`);
    }
    if (!Array.isArray(c.shop) || c.shop.length < 1 || c.shop.length > 70) erro('config.shop', 'de 1 a 70 itens');
    else {
        const vistos = new Set();
        c.shop.forEach((it, i) => {
            if (!it || typeof it !== 'object') return erro(`config.shop[${i}]`, 'objeto { item, price }');
            if (!(it.item in LOJA)) erro(`config.shop[${i}].item`, 'item desconhecido');
            else if (vistos.has(it.item)) erro(`config.shop[${i}].item`, 'item repetido'); else vistos.add(it.item);
            if (!Number.isInteger(it.price) || it.price < 0 || it.price > 12750 || it.price % 50) erro(`config.shop[${i}].price`, 'inteiro de 0 a 12750, múltiplo de 50');
        });
    }
    if (!Array.isArray(c.gold_per_round) || (Number.isInteger(rounds) && c.gold_per_round.length !== rounds)) erro('config.gold_per_round', 'exatamente `rounds` valores');
    else c.gold_per_round.forEach((g, i) => { if (!Number.isInteger(g) || g < 0 || g > 2147483647) erro(`config.gold_per_round[${i}]`, 'inteiro de 0 a 2147483647'); });
    return det;
}

// ───────────────────────── POST /rooms e /rooms/custom ─────────────────────────
async function criarSala(req, res, key, custom) {
    const lim = checarCriacao(key);
    const cab = cabecalhosLimite(key);
    if (lim) return send(res, 429, { error: 'rate_limited', ...lim }, { ...cab, 'Retry-After': lim.retry_after });
    let devolveu = false;
    const devolver = () => { if (!devolveu) { devolveu = true; devolverCriacao(key); } };
    const fim = (code, body) => { if (code >= 400) devolver(); return send(res, code, body, cab); };
    try {
        const idem = String(req.headers['idempotency-key'] || '').trim();
        if (!idem) return fim(400, { error: 'idempotency_key_required', message: 'Envie o header Idempotency-Key' });
        const idemId = `${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}:${idem}`;
        const antigo = store.idem[idemId];
        if (antigo && store.requests[antigo.requestId]) {
            devolver();
            const rq = store.requests[antigo.requestId];
            return send(res, rq.status === 'processing' ? 202 : 200, { requestId: antigo.requestId, status: rq.status, created: false, request: rq.public }, cab);
        }
        const corpo = (await mw.parseBody(req)) || {};
        if (custom && (corpo.config === undefined || corpo.config === null)) return fim(400, { error: 'config_required' });
        if (!custom && corpo.config !== undefined) return fim(400, { error: 'use_rooms_custom' });

        const nome = String(corpo.room_name ?? 'ZEROUN APPS');
        const room_name = Array.from(nome).slice(0, 20).join('');
        const password = String(corpo.password ?? '123456');
        if (!/^\d{1,12}$/.test(password)) return fim(400, { error: 'invalid_password', message: 'password deve conter somente números' });
        const goConsensus = corpo.goConsensus !== false;
        let autostart = null;
        if (corpo.autostart !== undefined && corpo.autostart !== null && corpo.autostart !== false) {
            if (!Number.isInteger(corpo.autostart) || corpo.autostart < 1 || corpo.autostart > 30) return fim(400, { error: 'invalid_autostart', message: 'autostart: inteiro de 1 a 30' });
            autostart = corpo.autostart;
        }
        const cbv = await validarCallback(corpo.callback);
        if (cbv.erro) return fim(400, { error: { message: cbv.erro } });

        let pref = PREF_PADRAO; let modo = null;
        if (custom) {
            const det = validarConfigCustom(corpo.config);
            if (det.length) return fim(400, { error: 'invalid_custom_config', details: det });
            return fim(501, { error: 'custom_config_not_supported', message: 'A configuração é válida, mas este servidor ainda não sabe aplicar config personalizada (faltam os números de campo do jogo). Use POST /rooms com um pref.' });
        } else {
            pref = String(corpo.pref || PREF_PADRAO);
            modo = resolverPref(pref);
            if (!modo) return fim(400, { error: 'invalid_pref', message: 'pref desconhecido', valid: Object.keys(listarPrefs()) });
            if (modo.pendente) return fim(503, { error: 'mode_not_configured', pref, message: modo.erro || `O modo ${pref} ainda não foi configurado neste servidor (veja salasff/modos_zeroun.json)` });
        }

        // cobranca (API filho = carteira prepaid; demais keys = included)
        const filhos = require('../filhos');
        let cobranca = null;
        if (filhos.obter(key)) {
            cobranca = filhos.cobrarSala(key);
            if (!cobranca.ok) {
                if (cobranca.codigo === 'SALDO_INSUFICIENTE') return fim(402, { error: 'insufficient_partner_balance', balance: cobranca.saldo, price: cobranca.preco_sala });
                return fim(403, { error: 'partner_inactive' });
            }
        }
        const estornar = () => { if (cobranca && cobranca.ok) { filhos.estornarSala(key, cobranca.preco); cobranca = null; } };

        const requestId = novoId('', 12);
        const rq = { status: 'processing', created_ms: Date.now(), public: { status: 'processing' } };
        store.requests[requestId] = rq;
        store.idem[idemId] = { requestId, ms: Date.now() };

        const r = await bridge('/bridge/create-room', {
            oauth_key: key, modo: 1, client_mode: modo.clientMode, config_hex: modo.configHex, senha: password, nome: room_name,
            mode_name: modo.nome, request_id: requestId.slice(0, 8),
            auto_start_off: autostart === null, auto_start_min: autostart || undefined, go_consensus: goConsensus,
        });
        if (r.code !== 200 || !(r.body.sshash && r.body.room_id)) {
            estornar();
            const jogo = r.body.status === 'JOGO_RECUSOU_CRIACAO';
            const pub = { error: { message: String(r.body.msg || r.body.status || 'room_create_failed') } };
            rq.status = 'failed'; rq.public = pub; delete store.idem[idemId]; salvar();
            if (jogo) return fim(424, { error: 'game_refused_room', requestId, status: 'failed', created: false, request: pub, reason: r.body.codigo_jogo });
            return fim(503, { requestId, status: 'failed', created: false, request: pub, reason: String(r.body.status || 'unavailable'), retryable: true });
        }
        const sess = {
            session_id: `sess_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`, request_id: requestId, key, sshash: r.body.sshash,
            room_id: String(r.body.room_id), room_name, password, pref, created_ms: Date.now(),
            invite_link: r.body.room_link || null, callback: cbv.callback, goConsensus, autostart,
        };
        store.sessions[sess.session_id] = sess;
        rq.status = 'completed';
        rq.public = { room: salaPublica(sess, { invite_link: sess.invite_link }) };
        salvar(); iniciarVigia(sess);
        return fim(201, { requestId, status: 'completed', created: true, request: rq.public });
    } catch (e) {
        Logger.api(`[ROOMS] erro ao criar sala: ${e.message}`);
        return fim(500, { error: 'internal_error' });
    }
}

// ───────────────────────── Demais rotas ─────────────────────────
const inflightStart = {};
async function iniciarPartida(s, body) {
    const contagem = body.countdown !== false;
    let msgs = Array.isArray(body.countdownMessages) ? body.countdownMessages.map(String).slice(0, 20) : ['Powered by ZEROUN APPS', '3', '2', '1', 'Iniciando sala...'];
    let gap = Number(body.countdownGapMs); gap = Number.isFinite(gap) ? Math.min(5000, Math.max(0, gap)) : 1000;
    const chk = await bridge('/bridge/check-room', { sshash: s.sshash });
    if (chk.code === 404) return { code: 404, body: { error: 'room_not_found' } };
    const estado = chk.body.status_atual || '';
    if (['CANCELADA', 'TIMEOUT_15MIN', 'FALHA_AO_COMECAR'].includes(estado)) return { code: 409, body: { error: 'room_not_controllable' } };
    if (chk.body.bot_conectado === false) return { code: 503, body: { error: 'room_host_offline', reconnecting: !!chk.body.aguardando_reconexao || estado === 'ESPERANDO_COMECAR' } };
    if (contagem) {
        for (let i = 0; i < msgs.length; i++) {
            await bridge('/bridge/chat', { sshash: s.sshash, msg: msgs[i] });
            if (i < msgs.length - 1) await sleep(gap);
        }
    }
    const st = await bridge('/bridge/start-room', { sshash: s.sshash, oauth_key: s.key, enviar_msg: false });
    if (st.code >= 400 && st.body.status !== 'JA_INICIADA') {
        if (['TIMEOUT_15MIN', 'SALDO_DEVOLVIDO'].includes(st.body.status)) return { code: 409, body: { error: 'room_not_controllable' } };
        return { code: 409, body: { error: 'start_not_confirmed' } };
    }
    let ok = st.body.status === 'JA_INICIADA';
    for (let i = 0; i < 50 && !ok; i++) { // confirma ate ~25s
        await sleep(500);
        const c = await bridge('/bridge/check-room', { sshash: s.sshash });
        if (c.body.partida_iniciada) ok = true;
        else if (['FALHA_AO_COMECAR', 'CANCELADA', 'TIMEOUT_15MIN'].includes(c.body.status_atual)) break;
    }
    if (!ok) return { code: 409, body: { error: 'start_not_confirmed' } };
    s.started = true; s.started_ms = Date.now(); s.started_at = new Date().toISOString();
    const players = (chk.body.players || []).filter((p) => p.team).length;
    const out = {
        ok: true, confirmed: true, handed_off: true, guest_left: true,
        room: salaPublica(s, { player_count: players, room_name: s.room_name }), response: { error: null }, leave: { ok: true },
        tracking: { tracked: null, reason: 'pending' },
    };
    s.start_result = out; salvar();
    pararVigia(s.session_id); iniciarVigia(s);
    entregar(s, 'room.started', out);
    return { code: 200, body: out };
}

async function handle(req, res, pathname) {
    const key = extrairChave(req);
    if (!key) return send(res, 401, { error: 'unauthorized', message: 'envie a chave no header Zeroun-API-Key' });
    const [okKey, info] = h.validarKeyCriarSala(key);
    if (!okKey) return send(res, 401, { error: 'unauthorized', message: info === 'key_inativa' ? 'chave revogada' : 'chave inválida' });
    const lr = checarRequisicao(key);
    if (lr) return send(res, 429, { error: 'rate_limited', ...lr }, { 'Retry-After': lr.retry_after });

    const url = new URL(req.url, 'http://localhost');
    const partes = pathname.split('/').filter(Boolean); // ['rooms', ...]
    const m = req.method;

    if (partes.length === 1 && m === 'POST') return criarSala(req, res, key, false);
    if (partes[1] === 'custom' && partes.length === 2 && m === 'POST') return criarSala(req, res, key, true);
    if (partes[1] === 'modes' && partes.length === 2 && m === 'GET') {
        return send(res, 200, { modes: Object.keys(listarPrefs()).map((p) => { const r = resolverPref(p); return { pref: p, name: listarPrefs()[p].nome, status: r.pendente ? 'not_configured' : r.estado }; }), default: PREF_PADRAO });
    }
    if (partes[1] === 'requests' && partes.length === 3 && m === 'GET') {
        const rq = store.requests[partes[2]];
        if (!rq) return send(res, 404, { error: 'request_not_found' });
        return send(res, 200, { requestId: partes[2], status: rq.status, request: rq.public });
    }
    if (partes.length < 3) return send(res, 404, { detail: 'Not Found' });

    const s = acharSessao(partes[1]);
    if (!s) return send(res, 404, { error: 'room_not_found' });
    if (s.key !== key) return send(res, 403, { error: 'not_room_owner' });
    const acao = partes[2];
    const corpo = m === 'POST' ? ((await mw.parseBody(req)) || {}) : {};
    const encerrada = !!s.released;

    if (acao === 'result' && m === 'GET') {
        if (!s.started) return send(res, 404, { error: 'result_not_found' });
        const r = await montarResultado(s);
        if (r.code === 200 && r.body.poll_after_seconds) res.setHeader('Retry-After', r.body.poll_after_seconds);
        return send(res, r.code, r.body);
    }
    if (acao === 'start' && m === 'POST') {
        if (s.started && s.start_result && Date.now() - s.started_ms < 10 * 60 * 1000) return send(res, 200, { ...s.start_result, idempotent: true });
        if (encerrada) return send(res, 409, { error: 'room_not_controllable' });
        if (s.started) return send(res, 404, { error: 'room_not_found' });
        if (!inflightStart[s.session_id]) inflightStart[s.session_id] = iniciarPartida(s, corpo).finally(() => { delete inflightStart[s.session_id]; });
        else { const r0 = await inflightStart[s.session_id]; return send(res, r0.code, r0.code === 200 ? { ...r0.body, idempotent: true } : r0.body); }
        const r = await inflightStart[s.session_id];
        return send(res, r.code, r.body);
    }
    if (acao === 'release' && m === 'POST') {
        if (!s.released) {
            if (!s.started) await bridge('/bridge/cancel-room', { sshash: s.sshash });
            s.released = true; salvar(); pararVigia(s.session_id);
        }
        return send(res, 200, { ok: true, released: true, session_id: s.session_id });
    }
    if (s.started || encerrada) return send(res, 404, { error: 'room_not_found' });

    if (acao === 'status' && m === 'GET') {
        const st = await montarStatus(s);
        if (!st) return send(res, 404, { error: 'room_not_found' });
        return send(res, 200, statusPublico(st, url.searchParams.get('profiles') === '1'));
    }
    if (acao === 'join-events' && m === 'GET') {
        const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
        const st = await montarStatus(s);
        if (!st) return send(res, 404, { error: 'room_not_found' });
        s.joins = s.joins || []; s.join_seq = s.join_seq || 0; s.join_seen = s.join_seen || {};
        for (const p of st.teams.flatMap((t) => t.slots).concat(st.spectators)) {
            if (s.join_seen[p.uid]) continue;
            s.join_seen[p.uid] = true;
            s.joins.push({ seq: ++s.join_seq, uid: p.uid, name: p.name, ts: Date.now() });
            if (s.joins.length > 100) s.joins.shift();
        }
        salvar();
        return send(res, 200, { events: s.joins.filter((e) => e.seq > since), cursor: s.join_seq });
    }
    if (acao === 'kick' && m === 'POST') {
        const uid = corpo.uid ?? corpo.targetUid ?? corpo.accountid;
        if (uid === undefined || uid === null || String(uid).trim() === '') return send(res, 400, { error: 'target_uid_required' });
        const r = await bridge('/bridge/expulsar', { sshash: s.sshash, accountid: String(uid) });
        if (r.code === 200) {
            const st = await montarStatus(s);
            return send(res, 200, { ok: true, targetUid: String(uid), room: { session_id: s.session_id, player_count: st ? st.room.players : null } });
        }
        if (r.code === 404) return send(res, 404, { error: 'room_not_found' });
        if (r.code === 400 && /desconectado|nao encontrado/i.test(String(r.body.msg))) return send(res, 409, { error: 'room_not_controllable' });
        return send(res, 500, { error: 'kick_failed' });
    }
    if (acao === 'chat' && m === 'POST') {
        const msg = String(corpo.message ?? corpo.text ?? corpo.msg ?? '').trim();
        if (!msg) return send(res, 400, { error: 'message_required' });
        const r = await bridge('/bridge/chat', { sshash: s.sshash, msg });
        if (r.code === 200) return send(res, 200, { ok: true });
        if (r.code === 503) return send(res, 503, { error: 'room_host_offline' });
        return send(res, 502, { error: 'chat_failed' });
    }
    if (acao === 'edit' && m === 'POST') {
        const novo = {};
        if (corpo.room_name !== undefined) novo.room_name = Array.from(String(corpo.room_name)).slice(0, 20).join('');
        if (corpo.password !== undefined) { novo.password = String(corpo.password); if (!/^\d{1,12}$/.test(novo.password)) return send(res, 400, { error: 'invalid_password', message: 'password deve conter somente números' }); }
        let modo = null;
        if (corpo.pref !== undefined) {
            modo = resolverPref(String(corpo.pref));
            if (!modo) return send(res, 400, { error: 'invalid_pref', valid: Object.keys(listarPrefs()) });
            if (modo.pendente) return send(res, 503, { error: 'mode_not_configured', pref: corpo.pref });
            novo.pref = String(corpo.pref);
        }
        if (!Object.keys(novo).length) return send(res, 400, { error: 'nothing_to_edit' });
        // O jogo nao edita sala pronta: a sala e refeita com os dados novos (mesmo session_id, jogadores precisam reentrar).
        modo = modo || resolverPref(s.pref);
        await bridge('/bridge/cancel-room', { sshash: s.sshash });
        const r = await bridge('/bridge/create-room', {
            oauth_key: s.key, modo: 1, client_mode: modo.clientMode, config_hex: modo.configHex, senha: novo.password || s.password,
            nome: novo.room_name || s.room_name, mode_name: modo.nome, auto_start_off: s.autostart === null || s.autostart === undefined, auto_start_min: s.autostart || undefined, go_consensus: s.goConsensus !== false,
        });
        if (r.code !== 200 || !r.body.sshash) {
            s.released = true; pararVigia(s.session_id); salvar();
            return send(res, 503, { error: 'edit_failed', message: 'a sala antiga foi encerrada e a nova não pôde ser criada; crie outra' });
        }
        Object.assign(s, { sshash: r.body.sshash, room_id: String(r.body.room_id), room_name: novo.room_name || s.room_name, password: novo.password || s.password, pref: novo.pref || s.pref, invite_link: r.body.room_link || null });
        salvar();
        return send(res, 200, { ok: true, room: { session_id: s.session_id, room_id: s.room_id, room_name: s.room_name, password: s.password, pref: s.pref, status: 'active', player_count: 0 } });
    }
    return send(res, 404, { detail: 'Not Found' });
}

// retoma vigias de webhook apos reinicio
for (const s of Object.values(store.sessions)) if (s.callback && !s.released && !s.result_notified) iniciarVigia(s);

module.exports = { handle, PREFS, resolverPref, validarCallback, validarConfigCustom };
