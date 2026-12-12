'use strict';
// APIs filho (revenda): cada filho tem uma key propria, um preco por sala e um saldo pre-pago.
// Valores guardados em centavos (inteiros). Quem escreve neste arquivo e o processo HTTP.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, '..', 'DB_SYSTEM');
const ARQ = path.join(DIR, 'filhos.json');
const ARQ_TOKEN = path.join(DIR, 'filhos_admin_token.txt');
const MAX_HIST = 300;

let db = null;
let tokenAdmin = null;

function carregar() {
    if (db) return db;
    try { db = JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch (e) { db = { filhos: {} }; }
    if (!db.filhos) db.filhos = {};
    return db;
}

function salvar() {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = ARQ + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, ARQ); // escrita atomica
}

const cent = (reais) => {
    const n = Math.round(Number(String(reais).replace(',', '.')) * 100);
    if (!Number.isFinite(n) || n < 0) throw new Error('valor invalido');
    return n;
};
const reais = (c) => Number((c / 100).toFixed(2));

function publico(f) {
    return {
        key: f.key, nome: f.nome, dono: f.dono, ativa: f.ativa,
        preco_sala: reais(f.preco_sala), saldo: reais(f.saldo),
        salas_criadas: f.salas_criadas, total_gasto: reais(f.total_gasto),
        criado_em: f.criado_em, modos_salvos: Object.keys(f.modos || {}).length,
    };
}

function lancar(f, tipo, valor, obs = '') {
    f.historico.push({ ts: Math.floor(Date.now() / 1000), tipo, valor: reais(valor), saldo_apos: reais(f.saldo), obs });
    if (f.historico.length > MAX_HIST) f.historico = f.historico.slice(-MAX_HIST);
}

// ---- token do administrador (usado pelo seu bot) ----
function tokenAdminAtual() {
    if (tokenAdmin) return tokenAdmin;
    if (process.env.FILHOS_ADMIN_TOKEN) return (tokenAdmin = process.env.FILHOS_ADMIN_TOKEN);
    try { tokenAdmin = fs.readFileSync(ARQ_TOKEN, 'utf8').trim(); } catch (e) { /* gera abaixo */ }
    if (!tokenAdmin) {
        tokenAdmin = 'adm_' + crypto.randomBytes(24).toString('hex');
        fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(ARQ_TOKEN, tokenAdmin, { mode: 0o600 });
        console.log(`[FILHOS] Token de administrador gerado e salvo em ${ARQ_TOKEN}`);
    }
    return tokenAdmin;
}

function adminAutorizado(req) {
    const auth = String(req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
    const dado = auth || String(req.headers['x-admin-token'] || '').trim();
    const esperado = tokenAdminAtual();
    const a = Buffer.from(dado), b = Buffer.from(esperado);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- consultas ----
function obter(key) {
    if (!key) return null;
    return carregar().filhos[key] || null;
}
function listar() { return Object.values(carregar().filhos).map(publico); }

// ---- administracao ----
function criar({ nome, dono = '', preco_sala = 0, saldo = 0 }) {
    nome = String(nome || '').trim().slice(0, 60);
    if (!nome) throw new Error("'nome' e obrigatorio");
    const key = 'ZEROUN_' + crypto.randomBytes(16).toString('hex');
    const f = {
        key, nome, dono: String(dono || '').slice(0, 64), ativa: true,
        preco_sala: cent(preco_sala), saldo: cent(saldo),
        salas_criadas: 0, total_gasto: 0, criado_em: Math.floor(Date.now() / 1000), historico: [],
    };
    if (f.saldo > 0) lancar(f, 'credito', f.saldo, 'saldo inicial');
    carregar().filhos[key] = f;
    salvar();
    return publico(f);
}

function editar(key, campos) {
    const f = obter(key);
    if (!f) throw new Error('filho nao encontrado');
    if (campos.nome !== undefined && String(campos.nome).trim()) f.nome = String(campos.nome).trim().slice(0, 60);
    // campo nao enviado chega como '' (extrairParam): so altera o que veio preenchido
    if (campos.dono !== undefined && campos.dono !== '') f.dono = String(campos.dono).slice(0, 64);
    if (campos.preco_sala !== undefined && campos.preco_sala !== '') f.preco_sala = cent(campos.preco_sala);
    if (campos.ativa !== undefined && campos.ativa !== '') f.ativa = ['true', '1', true, 1].includes(campos.ativa);
    salvar();
    return publico(f);
}

function ajustarSaldo(key, valor, tipo, obs) {
    const f = obter(key);
    if (!f) throw new Error('filho nao encontrado');
    const c = cent(valor);
    if (c <= 0) throw new Error('valor deve ser maior que zero');
    if (tipo === 'debito' && f.saldo < c) throw new Error('saldo insuficiente para remover esse valor');
    f.saldo += tipo === 'credito' ? c : -c;
    lancar(f, tipo, c, obs);
    salvar();
    return publico(f);
}

function excluir(key) {
    if (!obter(key)) throw new Error('filho nao encontrado');
    delete carregar().filhos[key];
    salvar();
}

function extrato(key, limite = 50) {
    const f = obter(key);
    if (!f) throw new Error('filho nao encontrado');
    return f.historico.slice(-Math.min(Number(limite) || 50, MAX_HIST)).reverse();
}


// ---- modos customizados do filho ----
// Cada filho guarda os proprios modos: { id, nome, base (1..5), campos, config_hex?, criado_em, atualizado_em }.
// A validacao do conteudo (campos/hex) e feita por quem chama (room_custom.resolverConfig) antes de salvar.
const MAX_MODOS = 50;
const ID_MODO = /^[a-z0-9_-]{1,32}$/;

function modosDe(f) {
    if (!f.modos || typeof f.modos !== 'object') f.modos = {};
    return f.modos;
}
function modoPublico(m) {
    return { id: m.id, nome: m.nome, base: m.base, campos: m.campos || {}, config_hex: m.config_hex || null, criado_em: m.criado_em, atualizado_em: m.atualizado_em };
}
function listarModos(key) {
    const f = obter(key);
    if (!f) throw new Error('filho nao encontrado');
    return Object.values(modosDe(f)).map(modoPublico);
}
function obterModo(key, id) {
    const f = obter(key);
    if (!f) throw new Error('filho nao encontrado');
    const m = modosDe(f)[String(id || '').toLowerCase()];
    return m ? modoPublico(m) : null;
}
// mapa { id: {nome, base, campos, config_hex} } para o room_custom.resolverConfig
function modosComoPerfis(key) {
    const f = obter(key);
    return f ? modosDe(f) : {};
}
function salvarModo(key, { id, nome, base = 1, campos = {}, config_hex = '' }) {
    const f = obter(key);
    if (!f) throw new Error('filho nao encontrado');
    id = String(id || '').trim().toLowerCase();
    if (!ID_MODO.test(id)) throw new Error("'id' invalido: use 1 a 32 caracteres entre a-z, 0-9, _ e -");
    nome = String(nome || '').trim().slice(0, 40) || id;
    const modos = modosDe(f);
    if (!modos[id] && Object.keys(modos).length >= MAX_MODOS) throw new Error(`limite de ${MAX_MODOS} modos por filho atingido`);
    const agora = Math.floor(Date.now() / 1000);
    const antigo = modos[id];
    modos[id] = {
        id, nome, base: Number(base), campos: campos || {},
        config_hex: config_hex ? String(config_hex).replace(/\s+/g, '').toLowerCase() : '',
        criado_em: antigo ? antigo.criado_em : agora, atualizado_em: agora,
    };
    salvar();
    return { modo: modoPublico(modos[id]), atualizado: !!antigo };
}
function excluirModo(key, id) {
    const f = obter(key);
    if (!f) throw new Error('filho nao encontrado');
    id = String(id || '').trim().toLowerCase();
    const modos = modosDe(f);
    if (!modos[id]) throw new Error('modo nao encontrado');
    delete modos[id];
    salvar();
}

// ---- cobranca na criacao de sala ----
// Retorna { ok, preco (centavos) } ou { ok:false, codigo, msg }
function cobrarSala(key) {
    const f = obter(key);
    if (!f) return { ok: false, codigo: 'KEY_INVALIDA', msg: 'key de filho nao encontrada' };
    if (!f.ativa) return { ok: false, codigo: 'KEY_INATIVA', msg: 'sua API esta desativada' };
    if (f.saldo < f.preco_sala) {
        return { ok: false, codigo: 'SALDO_INSUFICIENTE', msg: 'API sem saldo', detalhe: `a sala custa R$ ${reais(f.preco_sala).toFixed(2)} e voce tem R$ ${reais(f.saldo).toFixed(2)}`, saldo: reais(f.saldo), preco_sala: reais(f.preco_sala) };
    }
    f.saldo -= f.preco_sala;
    f.total_gasto += f.preco_sala;
    f.salas_criadas += 1;
    lancar(f, 'sala', f.preco_sala, 'criacao de sala');
    salvar();
    return { ok: true, preco: f.preco_sala, saldo: reais(f.saldo) };
}

function estornarSala(key, preco, motivo = 'falha ao criar sala') {
    const f = obter(key);
    if (!f || !(preco > 0)) return;
    f.saldo += preco;
    f.total_gasto = Math.max(0, f.total_gasto - preco);
    f.salas_criadas = Math.max(0, f.salas_criadas - 1);
    lancar(f, 'estorno', preco, motivo);
    salvar();
}

module.exports = {
    obter, listar, criar, editar, ajustarSaldo, excluir, extrato, cobrarSala, estornarSala,
    listarModos, obterModo, modosComoPerfis, salvarModo, excluirModo,
    publico, adminAutorizado, tokenAdminAtual, reais,
};
