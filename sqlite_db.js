'use strict';
// Banco SQLite (embutido no Node.js 22.13+). Imita o Pool do "pg" usado em db_postgres.js.
const fs = require('fs');
const path = require('path');

let DatabaseSync;
try {
    ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
    throw new Error(`SQLite precisa do Node.js 22.13 ou mais novo (atual: ${process.version})`);
}

const DB_PATH = process.env.SQLITE_PATH
    ? path.resolve(__dirname, process.env.SQLITE_PATH)
    : path.join(__dirname, 'DB_SYSTEM', 'salas.db');

let db = null;
let fila = Promise.resolve(); // uma query/transacao por vez nesta conexao

function _abrir() {
    if (db) return db;
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA busy_timeout = 5000'); // bot e API usam o mesmo arquivo
    for (let i = 0; ; i++) {
        try { db.exec('PRAGMA journal_mode = WAL'); break; } catch (e) {
            if (i >= 50) throw e;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        }
    }
    console.log(`[DB] SQLite aberto em ${DB_PATH}`);
    return db;
}

function _valor(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1n : 0n;
    if (typeof v === 'number') {
        if (Number.isSafeInteger(v)) return BigInt(v); // evita "123.0" em colunas TEXT
        return Number.isFinite(v) ? v : null;
    }
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
    return v;
}

function _executar(sql, params = []) {
    const valores = [];
    const texto = sql
        .replace(/\$(\d+)/g, (_, n) => { valores.push(_valor(params[n - 1])); return '?'; })
        .replace(/\bSERIAL PRIMARY KEY\b/g, 'INTEGER PRIMARY KEY AUTOINCREMENT');
    const rows = _abrir().prepare(texto).all(...valores).map(r => ({ ...r }));
    return { rows, rowCount: rows.length };
}

function _travar() {
    let liberar;
    const minhaVez = new Promise(r => { liberar = r; });
    const anterior = fila;
    fila = anterior.then(() => minhaVez);
    return anterior.then(() => liberar);
}

const pool = {
    async query(sql, params) {
        const liberar = await _travar();
        try { return _executar(sql, params); } finally { liberar(); }
    },
    async connect() {
        const liberar = await _travar();
        return {
            query: async (sql, params) => _executar(sql === 'BEGIN' ? 'BEGIN IMMEDIATE' : sql, params),
            release: liberar,
        };
    },
    async end() {
        const liberar = await _travar();
        try { if (db) { db.close(); db = null; } } finally { liberar(); }
    },
};

module.exports = { pool, DB_PATH };
