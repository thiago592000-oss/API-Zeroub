/**
 * api_handlers.js — Handlers da API pública
 * Convertido de internal/http/handlers/api_handlers.go
 * Agora faz proxy direto para o room_bridge.js Node.js (em vez de Python)
 */
'use strict';

const http = require('http');
const crypto = require('crypto');
const config = require('../config');
const mw = require('../middleware/middleware');
const h = require('./helpers');
const { Logger } = require('../../utils');
const { ROOM_MODES, normalizePublicRoomMode, getRoomModeMenu, getConfigDoModo } = require('../../room_modes');

const bridgeAgent = new http.Agent({ keepAlive: true, maxSockets: 50 });

function sanitizarLog(value, secrets = []) {
    let text = String(value || '').replace(/[\r\n\t]/g, ' ').slice(0, 300);
    for (const secret of secrets) {
        if (secret) text = text.split(secret).join('[redigido]');
    }
    return text;
}

function getBridgeURL() {
    return `http://127.0.0.1:${config.BridgePort}`;
}

// So repete quando o pedido NAO chegou na ponte (ela ainda subindo / oscilando).
// Timeout ou conexao cortada depois do envio NAO repete: a sala pode ja ter sido criada.
const _erroSemEnvio = (err) => !!err && ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH'].includes(err.code);
const _esperaRetry = (n) => 500 * (n + 1); // 0.5s, 1s, 1.5s, 2s, 2.5s
const _MAX_RETRY_PONTE = 5;
const _timeoutPonte = (p) => (p === '/bridge/create-room' || p === '/bridge/criar-sala-sync' ? 90000 : 20000);

function proxyToBridge(res, bridgePath, data) {
    const body = JSON.stringify(data);
    const url = new URL(bridgePath, getBridgeURL());

    const doRequest = (retry) => {
        const req = http.request({
            hostname: url.hostname,
            port: url.port,
            path: url.pathname,
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
            agent: bridgeAgent,
            timeout: _timeoutPonte(bridgePath),
        }, (bridgeRes) => {
            const chunks = [];
            bridgeRes.on('data', c => chunks.push(c));
            bridgeRes.on('end', () => {
                const respBody = Buffer.concat(chunks);
                res.setHeader('Content-Type', 'application/json');
                res.writeHead(bridgeRes.statusCode);
                res.end(respBody);
            });
        });
        req.on('error', (err) => {
            if (retry > 0 && _erroSemEnvio(err)) {
                setTimeout(() => doRequest(retry - 1), _esperaRetry(_MAX_RETRY_PONTE - retry));
            } else {
                mw.jsonResponse(res, { status: 'BRIDGE_OFFLINE', msg: 'Servico interno indisponivel' }, 503);
            }
        });
        req.on('timeout', () => { req.destroy(); });
        req.write(body);
        req.end();
    };
    doRequest(_MAX_RETRY_PONTE);
}

function proxyToBridgeWithCallback(bridgePath, data, callback) {
    const body = JSON.stringify(data);
    const url = new URL(bridgePath, getBridgeURL());

    const doRequest = (retry) => {
        const req = http.request({
            hostname: url.hostname,
            port: url.port,
            path: url.pathname,
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
            agent: bridgeAgent,
            timeout: _timeoutPonte(bridgePath),
        }, (bridgeRes) => {
            const chunks = [];
            bridgeRes.on('data', c => chunks.push(c));
            bridgeRes.on('end', () => {
                callback(null, bridgeRes.statusCode, Buffer.concat(chunks));
            });
        });
        req.on('error', (err) => {
            if (retry > 0 && _erroSemEnvio(err)) {
                setTimeout(() => doRequest(retry - 1), _esperaRetry(_MAX_RETRY_PONTE - retry));
            } else {
                callback(err, 503, null);
            }
        });
        req.on('timeout', () => { req.destroy(); });
        req.write(body);
        req.end();
    };
    doRequest(_MAX_RETRY_PONTE);
}

// ─── API Verificar Key ───
async function APIVerificarKey(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    if (!oauthKey) {
        return mw.jsonResponse(res, { sucesso: false, erro: 'KEY_VAZIA', msg: 'Parametro oauth_key e obrigatorio' }, 400);
    }
    const dados = h.carregarKeysDB();
    const keys = dados.keys || [];
    for (const keyInfo of keys) {
        if (!keyInfo || h.getString(keyInfo, 'key') !== oauthKey) continue;
        let usos = h.getFloat(keyInfo, 'usos_totais') || h.getFloat(keyInfo, 'total_usos');
        const ativa = h.getBool(keyInfo, 'ativa');
        const restantes = ativa ? 'ilimitado' : 0;
        return mw.jsonResponse(res, {
            sucesso: true, key: oauthKey, nome: h.getString(keyInfo, 'nome'),
            ativa, limite_usos: ativa ? 0 : h.getFloat(keyInfo, 'limite_usos'), usos_totais: usos,
            usos_restantes: restantes, criada_em: h.getString(keyInfo, 'criada_em'),
            ultima_request: keyInfo.ultima_request, user_id: h.getString(keyInfo, 'user_id'),
        }, 200);
    }
    mw.jsonResponse(res, { sucesso: false, erro: 'KEY_INVALIDA', msg: 'A key fornecida nao existe' }, 404);
}

// ─── API Status / Info System ───
async function APIStatus(req, res) { proxyToBridge(res, '/bridge/status', {}); }
async function APIInfoSystem(req, res) { proxyToBridge(res, '/bridge/info-system', {}); }

// ─── Menu de modos (/criar e .cs) ───
function APIMenuModos(req, res) {
    mw.jsonResponse(res, { sucesso: true, msg: 'Escolha um modo', modos: getRoomModeMenu() }, 200);
}


// ─── Painel web (/criar no navegador): editar campos da sala e salvar o .cs6 ───
// Navegador (Accept: text/html) recebe o painel; bots e apps continuam recebendo o JSON do menu.
function APIPainelCriar(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const querHtml = url.pathname === '/painel' || String(req.headers['accept'] || '').includes('text/html');
    if (!querHtml) return APIMenuModos(req, res);
    const fs = require('fs');
    const path = require('path');
    let html;
    try { html = fs.readFileSync(path.join(__dirname, '..', 'painel_salas.html'), 'utf8'); }
    catch (e) { return mw.jsonResponse(res, { status: 'ERRO', msg: 'painel indisponivel' }, 500); }
    mw.noCacheHeaders(res);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.writeHead(200);
    res.end(html);
}

// Salva os campos do .cs6 (sobre o .cs1) em salasff/cs6_config.json. Exige o token de administrador.
async function APIPainelSalvarModo(req, res) {
    const corpo = await mw.parseBody(req);
    const admin = require('../filhos').adminAutorizado(req);
    try {
        const modo = normalizePublicRoomMode(mw.extrairParam(req, 'modo', 'cs6', corpo));
        if (!modo || !ROOM_MODES[modo].perfilCustom) throw new Error('so o modo .cs6 pode ser salvo aqui');
        let campos = mw.extrairParam(req, 'campos', '', corpo);
        if (typeof campos === 'string' && campos.trim()) {
            try { campos = JSON.parse(campos); } catch (e) { throw new Error("'campos' nao e um JSON valido"); }
        }
        if (!campos || typeof campos !== 'object' || Array.isArray(campos) || Object.keys(campos).length === 0) {
            throw new Error("envie 'campos' com pelo menos um campo");
        }
        // Sem token de administrador (painel), so e aceito UM campo numerico: o de vida.
        if (!admin) {
            const ks = Object.keys(campos);
            const v = campos[ks[0]];
            if (ks.length !== 1 || !/^\d{1,4}$/.test(ks[0]) || !Number.isInteger(v) || v < 1 || v > 99999) {
                throw new Error('envie apenas o campo de vida (numero do campo e vida de 1 a 99999)');
            }
        }
        // monta a config de verdade; se der erro, nada e salvo
        const r = require('../../room_custom').resolverConfig({ campos, baseClientMode: ROOM_MODES[modo].clientMode });
        if (!r) throw new Error('nenhum campo valido');
        const fs = require('fs');
        const path = require('path');
        const arq = path.join(__dirname, '..', '..', `${ROOM_MODES[modo].perfilCustom}_config.json`);
        let antigo = {};
        try { antigo = JSON.parse(fs.readFileSync(arq, 'utf8')); } catch (e) {}
        const novo = { _ajuda: antigo._ajuda, campos, config_hex: '' };
        if (novo._ajuda === undefined) delete novo._ajuda;
        fs.writeFileSync(arq, JSON.stringify(novo, null, 2) + '\n', 'utf8');
        Logger.api(`[PAINEL] Modo .cs${modo} salvo (${Object.keys(campos).length} campo(s))`);
        return mw.jsonResponse(res, { status: 'OK', msg: `.cs${modo} salvo`, modo, campos }, 200);
    } catch (e) {
        return mw.jsonResponse(res, { status: 'ERRO', msg: e.message }, 400);
    }
}

// ─── v34: modos customizados por filho ───
// modos do filho -> formato do room_custom (base vira o modo interno do cliente)
function perfisDoFilho(key) {
    const out = {};
    for (const [id, m] of Object.entries(require('../filhos').modosComoPerfis(key))) {
        const info = ROOM_MODES[m.base] || ROOM_MODES[1];
        out[id] = { nome: m.nome, base: info.clientMode, campos: m.campos || {}, config_hex: m.config_hex || undefined };
    }
    return out;
}

// valida e salva um modo do filho (usado pelas rotas do filho e do admin)
function salvarModoDoFilho(key, p) {
    const filhos = require('../filhos');
    const rc = require('../../room_custom');
    const id = String(p.id || '').trim().toLowerCase();
    const baseModo = p.base ? normalizePublicRoomMode(p.base) : 1;
    if (!baseModo || ROOM_MODES[baseModo].perfilCustom) throw new Error('base invalida: use 1 a 5 (ou cs1 a cs5)');
    let campos = p.campos;
    if (typeof campos === 'string' && campos.trim()) {
        try { campos = JSON.parse(campos); } catch (e) { throw new Error("'campos' nao e um JSON valido"); }
    }
    if (!campos || typeof campos !== 'object' || Array.isArray(campos)) campos = {};
    const config_hex = p.config_hex ? String(p.config_hex) : '';
    // teste: monta a config de verdade; se der erro, nada e salvo
    rc.resolverConfig({
        perfil: '__teste', baseClientMode: ROOM_MODES[baseModo].clientMode,
        perfisExtras: { __teste: { base: ROOM_MODES[baseModo].clientMode, campos, config_hex: config_hex || undefined } },
    });
    return filhos.salvarModo(key, { id, nome: p.nome, base: baseModo, campos, config_hex });
}

// ─── API Criar Sala ───
async function APICriarSala(req, res, modoComando) {
    const requestId = crypto.randomUUID().slice(0, 8);
    const corpo = await mw.parseBody(req);
    const pedido = String(modoComando || mw.extrairParam(req, 'modo', '1', corpo)).trim().toLowerCase();
    if (['.cs', 'cs', '/criar', 'criar'].includes(pedido)) return APIMenuModos(req, res);
    const modo = normalizePublicRoomMode(pedido);
    if (!modo) {
        return mw.jsonResponse(res, { status: 'MODO_INVALIDO', msg: 'Use .cs1 a .cs6', modos: getRoomModeMenu() }, 400);
    }
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarKeyCriarSala(oauthKey);
    if (!keyValida) {
        Logger.api(`[CREATE:${requestId}] Requisicao recusada na validacao da key (${resultado})`);
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        if (resultado === 'limite_excedido') return h.respostaLimiteExcedido(res);
        return h.respostaKeyInvalida(res);
    }
    const modoInfo = ROOM_MODES[modo];
    const filhos = require('../filhos');
    if (process.env.EXIGIR_KEY_FILHO === '1' && !filhos.obter(oauthKey)) {
        return mw.jsonResponse(res, { status: 'KEY_FILHO_OBRIGATORIA', msg: 'Use a key da sua API filho para criar salas' }, 403);
    }
    // v32: sala personalizada (perfil salvo, config_hex completa ou campos sobre uma base)
    let custom = null;
    try {
        const campos = mw.extrairParam(req, 'campos', '', corpo);
        custom = require('../../room_custom').resolverConfig({
            perfil: mw.extrairParam(req, 'perfil', '', corpo) || undefined,
            config_hex: mw.extrairParam(req, 'config_hex', '', corpo) || undefined,
            campos: campos || undefined,
            baseClientMode: modoInfo.clientMode,
            perfisExtras: filhos.obter(oauthKey) ? perfisDoFilho(oauthKey) : undefined,
        });
    } catch (eCustom) {
        return mw.jsonResponse(res, { status: 'PERSONALIZACAO_INVALIDA', msg: eCustom.message }, 400);
    }
    // por padrao qualquer key pode customizar sala; CUSTOM_SO_FILHO=1 no .env restringe a keys de API filho
    if (custom && !filhos.obter(oauthKey) && process.env.CUSTOM_SO_FILHO === '1') {
        return mw.jsonResponse(res, { status: 'CUSTOM_SO_FILHO', msg: 'Modos customizados exigem a key de uma API filho' }, 403);
    }
    const senha = mw.extrairParam(req, 'senha', '00', corpo);
    const nome = mw.extrairParam(req, 'nome', '', corpo);
    const roomImage = mw.extrairParam(req, 'room_image', '', corpo);
    const autoStartMin = mw.extrairParam(req, 'auto_start_min', '', corpo);
    const data = {
        oauth_key: oauthKey, modo, client_mode: modoInfo.clientMode,
        senha, nome, request_id: requestId,
        room_image: roomImage === 'true' || roomImage === '1',
        mode_name: modoInfo.name,
    };
    if (autoStartMin) data.auto_start_min = autoStartMin;
    if (custom) {
        data.config_hex = custom.configHex;
        data.mode_name = custom.nome || 'Sala Personalizada';
    }
    // v33: API filho paga por sala (debita do saldo; estorna se a criacao falhar)
    let cobranca = null;
    if (filhos.obter(oauthKey)) {
        cobranca = filhos.cobrarSala(oauthKey);
        if (!cobranca.ok) {
            return mw.jsonResponse(res, { status: cobranca.codigo, msg: cobranca.msg, detalhe: cobranca.detalhe, saldo: cobranca.saldo, preco_sala: cobranca.preco_sala }, cobranca.codigo === 'SALDO_INSUFICIENTE' ? 402 : 403);
        }
    }
    const estornar = () => { if (cobranca && cobranca.ok) { filhos.estornarSala(oauthKey, cobranca.preco); cobranca = null; } };
    Logger.api(`[CREATE:${requestId}] Solicitacao aceita; encaminhando para bridge (modo=${modo})`);

    proxyToBridgeWithCallback('/bridge/create-room', data, (err, statusCode, respBody) => {
        if (err) {
            Logger.api(`[CREATE:${requestId}] Bridge indisponivel (${err.code || err.name}: ${err.message})`);
            h.devolverUsoKey(oauthKey); estornar();
            return mw.jsonResponse(res, {
                status: 'BRIDGE_OFFLINE',
                msg: 'Servico interno indisponivel',
                request_id: requestId,
            }, 503);
        }
        let responseData = null;
        try {
            responseData = JSON.parse(respBody.toString());
        } catch {
            Logger.api(`[CREATE:${requestId}] Bridge retornou JSON invalido (HTTP ${statusCode}, ${respBody.length} bytes)`);
        }
        const responseStatus = responseData && (responseData.status || responseData.error);
        const responseMessage = responseData && (responseData.msg || responseData.message);
        if (statusCode === 200 && (!responseStatus || ['OK', 'SALA_CRIADA', 'ROOM_CREATED'].includes(responseStatus))) {
            Logger.api(`[CREATE:${requestId}] Sala criada com sucesso`);
        } else {
            const safeMessage = sanitizarLog(responseMessage, [oauthKey, senha]);
            Logger.api(`[CREATE:${requestId}] Falha retornada pela bridge (HTTP ${statusCode}, status=${responseStatus || 'desconhecido'}, msg=${safeMessage || 'sem detalhes'})`);
        }
        if (statusCode !== 200) {
            h.devolverUsoKey(oauthKey); estornar();
        } else if (responseStatus && !['OK', 'SALA_CRIADA', 'ROOM_CREATED'].includes(responseStatus)) {
            h.devolverUsoKey(oauthKey); estornar();
        }
        res.setHeader('Content-Type', 'application/json');
        res.writeHead(statusCode);
        if (responseData) {
            responseData.request_id = requestId;
            if (cobranca && cobranca.ok) { responseData.preco_cobrado = filhos.reais(cobranca.preco); responseData.saldo_restante = cobranca.saldo; }
            res.end(JSON.stringify(responseData));
        } else {
            res.end(respBody);
        }
    });
}

// ─── API Info / Iniciar / Check / Expulsar / Cancelar / Resultado Sala ───
async function APIInfoSala(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    proxyToBridge(res, '/bridge/info-room', { oauth_key: oauthKey, sshash });
}

async function APIIniciarSala(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    /*if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }*/
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    const enviarMsg = mw.extrairParam(req, 'enviar_msg', 'true', corpo);
    proxyToBridge(res, '/bridge/start-room', { oauth_key: oauthKey, sshash, enviar_msg: enviarMsg });
}

// v31: confirmacao de GO por equipe (Discord .go). GET/POST /api/v2/go:room?sshash=...&equipe=1
async function APIGoSala(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    const equipe = mw.extrairParam(req, 'equipe', '', corpo);
    const quem = mw.extrairParam(req, 'quem', '', corpo);
    proxyToBridge(res, '/bridge/go-room', { oauth_key: oauthKey, sshash, equipe, quem });
}

// v32: mostra os campos (numero/valor) da config de um modo base ou perfil, para descobrir o que alterar
async function APIConfigModo(req, res) {
    const corpo = await mw.parseBody(req);
    const rc = require('../../room_custom');
    try {
        const pedido = String(mw.extrairParam(req, 'base', mw.extrairParam(req, 'modo', '1', corpo), corpo)).trim().toLowerCase();
        const modo = normalizePublicRoomMode(pedido);
        if (!modo) return mw.jsonResponse(res, { status: 'MODO_INVALIDO', msg: 'Use base=1 a 6 (ou cs1 a cs6)' }, 400);
        const keyCfg = mw.extrairOAuthKey(req, corpo);
        const ehFilho = !!require('../filhos').obter(keyCfg);
        const r = rc.resolverConfig({
            perfil: mw.extrairParam(req, 'perfil', '', corpo) || undefined,
            baseClientMode: ROOM_MODES[modo].clientMode,
            perfisExtras: ehFilho ? perfisDoFilho(keyCfg) : undefined,
        });
        const hex = r ? r.configHex : (getConfigDoModo(modo) || rc.baseHexDoModo(ROOM_MODES[modo].clientMode));
        return mw.jsonResponse(res, { status: 'OK', base: modo, config_hex: hex, campos: rc.descreverCampos(hex), perfis: Object.keys(rc.lerPerfis()), meus_modos: ehFilho ? Object.keys(perfisDoFilho(keyCfg)) : [] }, 200);
    } catch (e) {
        return mw.jsonResponse(res, { status: 'ERRO', msg: e.message }, 400);
    }
}


// ─── v33: APIs filho (revenda) ───
async function APIFilhosAdmin(req, res) {
    const filhos = require('../filhos');
    if (!filhos.adminAutorizado(req)) return mw.jsonResponse(res, { status: 'NAO_AUTORIZADO', msg: 'token de administrador invalido' }, 401);
    const corpo = await mw.parseBody(req);
    const acao = new URL(req.url, 'http://localhost').pathname.split('/').pop();
    const p = (n, d = '') => mw.extrairParam(req, n, d, corpo);
    try {
        if (acao === 'criar') return mw.jsonResponse(res, { status: 'OK', filho: filhos.criar({ nome: p('nome'), dono: p('dono'), preco_sala: p('preco_sala', '0'), saldo: p('saldo', '0') }) }, 200);
        if (acao === 'listar') return mw.jsonResponse(res, { status: 'OK', filhos: filhos.listar() }, 200);
        const key = p('key_filho');
        if (acao === 'info') { const f = filhos.obter(key); if (!f) throw new Error('filho nao encontrado'); return mw.jsonResponse(res, { status: 'OK', filho: filhos.publico(f) }, 200); }
        if (acao === 'editar') return mw.jsonResponse(res, { status: 'OK', filho: filhos.editar(key, { nome: p('nome', undefined), dono: p('dono', undefined), preco_sala: p('preco_sala', undefined), ativa: p('ativa', undefined) }) }, 200);
        if (acao === 'saldo-add') return mw.jsonResponse(res, { status: 'OK', filho: filhos.ajustarSaldo(key, p('valor'), 'credito', p('obs', 'credito pelo admin')) }, 200);
        if (acao === 'saldo-remover') return mw.jsonResponse(res, { status: 'OK', filho: filhos.ajustarSaldo(key, p('valor'), 'debito', p('obs', 'debito pelo admin')) }, 200);
        if (acao === 'excluir') { filhos.excluir(key); return mw.jsonResponse(res, { status: 'OK', msg: 'filho excluido' }, 200); }
        if (acao === 'extrato') return mw.jsonResponse(res, { status: 'OK', extrato: filhos.extrato(key, p('limite', '50')) }, 200);
        if (acao === 'modos') return mw.jsonResponse(res, { status: 'OK', modos: filhos.listarModos(key) }, 200);
        if (acao === 'modo-salvar') {
            const r = salvarModoDoFilho(key, { id: p('id'), nome: p('nome'), base: p('base', '1'), campos: p('campos'), config_hex: p('config_hex') });
            return mw.jsonResponse(res, { status: 'OK', msg: r.atualizado ? 'modo atualizado' : 'modo criado', modo: r.modo }, 200);
        }
        if (acao === 'modo-excluir') { filhos.excluirModo(key, p('id')); return mw.jsonResponse(res, { status: 'OK', msg: 'modo excluido' }, 200); }
        return mw.jsonResponse(res, { status: 'ACAO_INVALIDA' }, 404);
    } catch (e) {
        return mw.jsonResponse(res, { status: 'ERRO', msg: e.message }, 400);
    }
}

// o proprio filho consulta saldo/preco e extrato com a key dele
async function APIFilhoSaldo(req, res) {
    const filhos = require('../filhos');
    const corpo = await mw.parseBody(req);
    const f = filhos.obter(mw.extrairOAuthKey(req, corpo));
    if (!f) return mw.jsonResponse(res, { status: 'KEY_INVALIDA', msg: 'key de filho nao encontrada' }, 404);
    const { key, dono, ...resto } = filhos.publico(f);
    return mw.jsonResponse(res, { status: 'OK', ...resto }, 200);
}
async function APIFilhoExtrato(req, res) {
    const filhos = require('../filhos');
    const corpo = await mw.parseBody(req);
    const f = filhos.obter(mw.extrairOAuthKey(req, corpo));
    if (!f) return mw.jsonResponse(res, { status: 'KEY_INVALIDA', msg: 'key de filho nao encontrada' }, 404);
    return mw.jsonResponse(res, { status: 'OK', extrato: filhos.extrato(f.key, mw.extrairParam(req, 'limite', '50', corpo)) }, 200);
}

// o filho gerencia os proprios modos customizados com a key dele
async function APIFilhoModos(req, res) {
    const filhos = require('../filhos');
    const corpo = await mw.parseBody(req);
    const key = mw.extrairOAuthKey(req, corpo);
    if (!filhos.obter(key)) return mw.jsonResponse(res, { status: 'KEY_INVALIDA', msg: 'Modos customizados exigem a key de uma API filho' }, 404);
    const acao = new URL(req.url, 'http://localhost').pathname.split('/').pop();
    const p = (n, d = '') => mw.extrairParam(req, n, d, corpo);
    try {
        if (acao === 'modos') return mw.jsonResponse(res, { status: 'OK', modos: filhos.listarModos(key) }, 200);
        if (acao === 'modo-salvar') {
            const r = salvarModoDoFilho(key, { id: p('id'), nome: p('nome'), base: p('base', '1'), campos: p('campos'), config_hex: p('config_hex') });
            return mw.jsonResponse(res, { status: 'OK', msg: r.atualizado ? 'modo atualizado' : 'modo criado', modo: r.modo, usar_com: `/api/v1/create:room?perfil=${r.modo.id}&senha=1234` }, 200);
        }
        if (acao === 'modo-info') {
            const m = filhos.obterModo(key, p('id'));
            if (!m) return mw.jsonResponse(res, { status: 'NAO_ENCONTRADO', msg: 'modo nao encontrado' }, 404);
            return mw.jsonResponse(res, { status: 'OK', modo: m }, 200);
        }
        if (acao === 'modo-excluir') { filhos.excluirModo(key, p('id')); return mw.jsonResponse(res, { status: 'OK', msg: 'modo excluido' }, 200); }
        return mw.jsonResponse(res, { status: 'ACAO_INVALIDA' }, 404);
    } catch (e) {
        return mw.jsonResponse(res, { status: 'ERRO', msg: e.message }, 400);
    }
}

async function APICheckSala(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    proxyToBridge(res, '/bridge/check-room', { oauth_key: oauthKey, sshash });
}

async function APIExpulsarPlayer(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    let accountID = mw.extrairParam(req, 'accountid', '', corpo);
    if (!accountID) accountID = mw.extrairParam(req, 'account_id', '', corpo);
    proxyToBridge(res, '/bridge/expulsar', { oauth_key: oauthKey, sshash, accountid: accountID });
}

async function APICancelarSala(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    proxyToBridge(res, '/bridge/cancel-room', { oauth_key: oauthKey, sshash });
}

async function APITrocarSenha(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    const senha = mw.extrairParam(req, 'senha', '', corpo);
    proxyToBridge(res, '/bridge/trocar-senha', { oauth_key: oauthKey, sshash, senha });
}

async function APIResultadoSala(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const sshash = mw.extrairParam(req, 'sshash', '', corpo);
    const sendWebhook = mw.extrairParam(req, 'send_webhook', '', corpo);
    proxyToBridge(res, '/bridge/result-room', {
        oauth_key: oauthKey, sshash,
        send_webhook: sendWebhook === 'true' || sendWebhook === '1',
    });
}

// ─── API Ping / Health / NotFound ───
function APIPing(req, res) {
    mw.jsonResponse(res, { status: 'pong', time: Math.floor(Date.now() / 1000) }, 200);
}

function APIHealth(req, res) {
    mw.jsonResponse(res, { status: 'OK' }, 200);
}

function APINotFound(req, res) {
    mw.jsonResponse(res, { detail: 'Not Found' }, 404);
}

// ─── API Me / Verify Me ───
async function APIMe(req, res) {
    const corpo = await mw.parseBody(req);
    const userID = h.getString(corpo, 'user_id');
    if (!userID) return mw.jsonResponse(res, { sucesso: false, erro: 'user_id obrigatorio' }, 400);
    mw.jsonResponse(res, { sucesso: true, saldo: 0.0, creditos: 0 }, 200);
}

async function APIVerifyMe(req, res) {
    const corpo = await mw.parseBody(req);
    const userID = h.getString(corpo, 'user_id');
    const token = h.getString(corpo, 'token');
    if (!userID || !token) return mw.jsonResponse(res, { sucesso: false, erro: 'user_id e token obrigatorios' }, 400);
    const sessions = h.carregarAdminSessions();
    if (sessions) {
        const userSession = sessions[userID];
        if (userSession && h.getString(userSession, 'session_token') === token) {
            return mw.jsonResponse(res, { sucesso: true, verificado: true, user_id: userID }, 200);
        }
    }
    mw.jsonResponse(res, { sucesso: false, verificado: false }, 401);
}

// ─── API Listar Salas Ativas ───
async function APIListarSalasAtivas(req, res) {
    const corpo = await mw.parseBody(req);
    const oauthKey = mw.extrairOAuthKey(req, corpo);
    const [keyValida, resultado] = h.validarOAuthKey(oauthKey);
    if (!keyValida) {
        if (resultado === 'key_inativa') return h.respostaKeyInativa(res);
        return h.respostaKeyInvalida(res);
    }
    const salas = h.carregarSalasDB();
    const salasLista = [];
    for (const [sshash, sala] of Object.entries(salas)) {
        if (!sala || typeof sala !== 'object') continue;
        if (h.getString(sala, 'oauth_key') !== oauthKey) continue;
        salasLista.push({
            sshash, room_id: String(sala.room_id || ''),
            nome: h.getString(sala, 'nome'), modo: sala.modo,
            estado: h.getString(sala, 'estado'), created_at: h.getString(sala, 'created_at'),
            partida_iniciada: h.getBool(sala, 'partida_iniciada'),
        });
    }
    mw.jsonResponse(res, { status: 'OK', salas: salasLista, total: salasLista.length }, 200);
}

module.exports = {
    APIVerificarKey, APIStatus, APIInfoSystem, APICriarSala, APIMenuModos, APIPainelCriar, APIPainelSalvarModo, APITrocarSenha,
    APIInfoSala, APIIniciarSala, APICheckSala, APIGoSala, APIConfigModo, APIFilhosAdmin, APIFilhoSaldo, APIFilhoExtrato, APIFilhoModos, salvarModoDoFilho, perfisDoFilho, APIExpulsarPlayer,
    APICancelarSala, APIResultadoSala, APIPing, APIHealth, APINotFound,
    APIMe, APIVerifyMe, APIListarSalasAtivas,
    proxyToBridge, proxyToBridgeWithCallback,
};
