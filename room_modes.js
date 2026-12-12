'use strict';

const ROOM_MODES = Object.freeze({
    1: Object.freeze({ name: 'Apostado Sem Carregamento', clientMode: 1 }),
    2: Object.freeze({ name: 'Apostado Com Carregamento', clientMode: 4 }),
    3: Object.freeze({ name: 'Apostado Gelo Infinito', clientMode: 2 }),
    4: Object.freeze({ name: 'Só Capa', clientMode: 3 }),
    5: Object.freeze({ name: 'Full UMP e XM8', clientMode: 5 }),
    // .cs6 = igual ao .cs1 (Sem Carregamento), mas com 1 de vida. A config fica em cs6_config.json.
    6: Object.freeze({ name: 'Apostado 1 de Vida', clientMode: 1, perfilCustom: 'cs6' }),
});

// Aceita 1..6, cs1..cs6 e .cs1...cs6. Retorna null se o modo não existir.
function normalizePublicRoomMode(value) {
    const match = String(value ?? '').trim().toLowerCase().match(/^(?:\.?cs)?([1-6])$/);
    return match ? Number(match[1]) : null;
}

function getRoomModeName(mode) {
    return ROOM_MODES[mode]?.name;
}

function getRoomModeMenu() {
    return Object.entries(ROOM_MODES).map(([id, m]) => ({ comando: `.cs${id}`, modo: Number(id), nome: m.name }));
}

// O servidor do jogo recusa (erro 8) nomes de sala longos: "Apostado Sem/Com Carregamento" (25 chars) falhava,
// enquanto "Full UMP e XM8" (14) e "teste" (5) criavam. O nome completo continua valendo no bot/painel;
// so o que vai no pacote do jogo e encurtado. Ajuste o limite com ROOM_NAME_MAX no .env se descobrir o maximo real.
const GAME_ROOM_NAME_MAX = Number.parseInt(process.env.ROOM_NAME_MAX, 10) || 14;
const GAME_NAME_SHORT = Object.freeze({
    'Apostado Sem Carregamento': 'Sem Carregar',
    'Apostado Com Carregamento': 'Com Carregar',
    'Apostado Gelo Infinito': 'Gelo Infinito',
    'Apostado 1 de Vida': '1 de Vida',
});

function toGameRoomName(name) {
    let n = String(name ?? '').trim();
    if (GAME_NAME_SHORT[n]) n = GAME_NAME_SHORT[n];
    if (n.length > GAME_ROOM_NAME_MAX) n = Array.from(n).slice(0, GAME_ROOM_NAME_MAX).join('').trim();
    return n;
}

// Config da sala de modos que partem do .cs1 mas trocam campos (hoje so o .cs6).
// Le cs6_config.json: { "campos": { "<numero_do_campo_de_vida>": 1 } } ou { "config_hex": "..." } completo.
// Retorna o hex da config, ou null se o modo nao precisa de config propria / ainda nao foi configurado.
function getConfigDoModo(modo) {
    const info = ROOM_MODES[modo];
    if (!info || !info.perfilCustom) return null;
    const fs = require('fs');
    const path = require('path');
    const rc = require('./room_custom');
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(path.join(__dirname, `${info.perfilCustom}_config.json`), 'utf8')); } catch (e) { return null; }
    if (cfg.config_hex) {
        const hex = String(cfg.config_hex).replace(/\s+/g, '').toLowerCase();
        return /^([0-9a-f]{2})+$/.test(hex) ? hex : null;
    }
    const campos = cfg.campos;
    if (!campos || typeof campos !== 'object' || Array.isArray(campos) || Object.keys(campos).length === 0) return null;
    return rc.aplicarCampos(rc.baseHexDoModo(info.clientMode), campos);
}

module.exports = { getConfigDoModo, ROOM_MODES, normalizePublicRoomMode, getRoomModeName, getRoomModeMenu, toGameRoomName };
