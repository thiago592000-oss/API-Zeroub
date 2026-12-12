// Salas ativas. O nome do arquivo foi mantido, mas agora grava no SQLite (sem Redis).
const { pool } = require('./sqlite_db');

const TTL = 10800; // 3 horas (salas expiram naturalmente)
let _cache = {};
const agora = () => Math.floor(Date.now() / 1000);

const UPSERT = `INSERT INTO salas_ativas (sshash, data, expira) VALUES ($1, $2, $3)
    ON CONFLICT (sshash) DO UPDATE SET data=excluded.data, expira=excluded.expira`;

let _pronto = null;
function _preparar() {
    if (!_pronto) {
        _pronto = pool.query('CREATE TABLE IF NOT EXISTS salas_ativas (sshash TEXT PRIMARY KEY, data TEXT, expira INTEGER)')
            .catch(e => { _pronto = null; throw e; });
    }
    return _pronto;
}

function _erro(acao) {
    return e => console.error(`[DB-SALAS] Erro ao ${acao}:`, e.message);
}

function carregarTodasSalas() {
    return { ..._cache }; // sincrono
}

async function carregarTodasSalasAsync() {
    try {
        await _preparar();
        await pool.query('DELETE FROM salas_ativas WHERE expira <= $1', [agora()]);
        const { rows } = await pool.query('SELECT sshash, data FROM salas_ativas');
        const salas = {};
        for (const row of rows) {
            try {
                const data = JSON.parse(row.data);
                for (const k of ['partida_iniciada', 'saldo_devolvido', 'aguardando_reconexao', 'iniciar_ao_reconectar', 'auto_iniciada']) {
                    data[k] = Boolean(data[k]);
                }
                salas[row.sshash] = data;
            } catch (e) {
                _erro(`ler a sala ${row.sshash}`)(e);
            }
        }
        _cache = salas;
        console.log(`[DB-SALAS] ${Object.keys(salas).length} sala(s) carregada(s)`);
        return salas;
    } catch (e) {
        _erro('carregar salas')(e);
        return {};
    }
}

function salvarSala(sshash, data) {
    _cache[sshash] = { ...data };
    const json = JSON.stringify(data);
    _preparar().then(() => pool.query(UPSERT, [sshash, json, agora() + TTL])).catch(_erro(`salvar a sala ${sshash}`));
}

function salvarTodasSalas(salasDict) {
    _cache = { ...salasDict };
    const linhas = Object.entries(salasDict).map(([sshash, data]) => [sshash, JSON.stringify(data), agora() + TTL]);
    (async () => {
        await _preparar();
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query('DELETE FROM salas_ativas');
            for (const linha of linhas) await client.query(UPSERT, linha);
            await client.query('COMMIT');
        } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            throw e;
        } finally {
            client.release();
        }
    })().catch(_erro('salvar todas as salas'));
}

function deletarSala(sshash) {
    delete _cache[sshash];
    _preparar().then(() => pool.query('DELETE FROM salas_ativas WHERE sshash = $1', [sshash])).catch(_erro(`deletar a sala ${sshash}`));
}

function atualizarSalaCampos(sshash, campos) {
    if (_cache[sshash]) {
        Object.assign(_cache[sshash], campos);
        salvarSala(sshash, _cache[sshash]);
    }
}

async function fecharRedis() {
    await pool.end();
}

async function inicializarRedis() {
    await carregarTodasSalasAsync();
}

module.exports = {
    inicializarRedis,
    carregarTodasSalas,
    carregarTodasSalasAsync,
    salvarSala,
    salvarTodasSalas,
    deletarSala,
    atualizarSalaCampos,
    fecharRedis,
};
