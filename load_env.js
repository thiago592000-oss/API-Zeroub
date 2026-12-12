'use strict';
// Carrega o arquivo .env (se existir) em process.env.
// Variáveis já definidas no ambiente (ex.: painel do Render) NÃO são sobrescritas.
const fs = require('fs');
const path = require('path');

module.exports = function loadEnv(file) {
    const envFile = file || path.join(__dirname, '.env');
    if (!fs.existsSync(envFile)) return false;
    for (const linha of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
        const l = linha.trim();
        if (!l || l.startsWith('#')) continue;
        const i = l.indexOf('=');
        if (i < 1) continue;
        const k = l.slice(0, i).trim();
        let v = l.slice(i + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        if (process.env[k] === undefined) process.env[k] = v;
    }
    return true;
};
