'use strict';
// Zeroun API - inicia tudo em um único serviço (Render, VPS ou local):
//   1) tcpbot.js      -> bot + bridge interno (127.0.0.1:BRIDGE_PORT)
//   2) web/server.js  -> API HTTP pública na porta $PORT (0.0.0.0)
require('./load_env')();
require('./data_guard')();
require('./seed_data')();
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// Persistência (Render Disk): DATA_DIR=/var/data
// Move DB_SYSTEM e Contas para o disco na 1ª vez e cria links simbólicos.
const DATA_DIR = process.env.DATA_DIR;
if (DATA_DIR) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    for (const nome of ['DB_SYSTEM', 'Contas']) {
        const local = path.join(__dirname, nome);
        const alvo = path.join(DATA_DIR, nome);
        try {
            if (fs.existsSync(local) && fs.lstatSync(local).isSymbolicLink()) continue;
            if (!fs.existsSync(alvo)) {
                if (fs.existsSync(local)) fs.cpSync(local, alvo, { recursive: true });
                else fs.mkdirSync(alvo, { recursive: true });
            }
            fs.rmSync(local, { recursive: true, force: true });
            fs.symlinkSync(alvo, local, 'dir');
            console.log(`[START] ${nome} -> ${alvo}`);
        } catch (e) {
            console.error(`[START] Falha ao ligar ${nome} ao disco: ${e.message}`);
        }
    }
}

const filhos = [];
let encerrando = false;

function subir(nome, arquivo, extraEnv = {}) {
    const p = spawn(process.execPath, [path.join(__dirname, arquivo)], {
        cwd: __dirname,
        env: { ...process.env, ...extraEnv },
        stdio: 'inherit',
    });
    p.on('exit', (code) => {
        const i = filhos.indexOf(p);
        if (i >= 0) filhos.splice(i, 1);
        if (encerrando) return;
        console.error(`[START] ${nome} encerrou (code=${code}). Reiniciando em 5s...`);
        setTimeout(() => { if (!encerrando) filhos.push(subir(nome, arquivo, extraEnv)); }, 5000);
    });
    return p;
}

const BRIDGE_PORT = process.env.BRIDGE_PORT || '25566';
filhos.push(subir('BOT', 'tcpbot.js', { BRIDGE_PORT }));
// A API sobe um pouco depois para a bridge já estar de pé
setTimeout(() => { if (!encerrando) filhos.push(subir('API', 'web/server.js', { BRIDGE_PORT })); }, 3000);

function encerrar(sinal) {
    if (encerrando) return;
    encerrando = true;
    console.log(`[START] ${sinal} recebido, encerrando...`);
    for (const p of filhos) { try { p.kill('SIGTERM'); } catch (_) {} }
    setTimeout(() => process.exit(0), 5000);
}
process.on('SIGTERM', () => encerrar('SIGTERM'));
process.on('SIGINT', () => encerrar('SIGINT'));
