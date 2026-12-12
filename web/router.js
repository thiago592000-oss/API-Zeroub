'use strict';

const fs = require('fs');
const path = require('path');
const config = require('./config');
const mw = require('./middleware/middleware');
const api = require('./handlers/api_handlers');
const admin = require('./handlers/admin_handlers');
const dash = require('./handlers/dashboard_handlers');
const oauth2 = require('./handlers/oauth2_handlers');
const pag = require('./handlers/pagamento_handlers');
const tg = require('./handlers/telegram_handlers');
const partner = require('./handlers/parceria_handlers');
const rooms = require('./handlers/rooms_v2');

function pagamentoDesativado(req, res) {
    mw.jsonResponse(res, {
        erro: 'PAGAMENTOS_DESATIVADOS',
        msg: 'Pagamentos, compras, saldos e saques foram desativados. A criacao de salas e gratuita.',
    }, 410);
}

const rotasFinanceirasDesativadas = [
    '/api/injeta-key',
    '/api/bot/partner/generate-payment',
    '/api/bot/partner/order-status',
    '/api/bot/partner/saldo',
    '/api/bot/partner/transfer',
    '/api/bot/partner/lucro-afiliado',
    '/api/bot/partner/lucro-sistema',
    '/api/bot/partner/reset-lucro',
    '/api/bot/partner/compras',
    '/api/bot/partner/faturamento',
    '/api/bot/partner/comissao',
    '/api/bot/partner/saque',
    '/api/bot/partner/sacar',
    '/api/bot/partner/payout',
    '/admin/api/listar-pagamentos',
    '/admin/api/salvar-config-pagamento',
    '/admin/api/carregar-config-pagamento',
    '/admin/api/estornar-pagamento',
    '/admin/api/partner-keys/list',
    '/admin/api/partner-keys/add',
    '/admin/api/partner-keys/delete',
    '/admin/api/partner-keys/stats',
    '/admin/api/partner-keys/save-config',
    '/admin/api/partner-keys/reset-lucro',
    '/admin/api/partner-keys/saque',
    '/admin/api/partner-keys/toggle-pin',
    '/admin/api/turbofy/info',
    '/admin/api/turbofy/depositar',
    '/admin/api/turbofy/consultar-pix',
    '/api/v1/pagamento/config',
    '/api/v1/pagamento/saldo',
    '/api/v1/criar-pagamento',
    '/api/v1/pagamento/verificar',
    '/api/v1/pagamento/verificar-auto',
    '/api/v1/pagamento/comprar-com-saldo',
    '/api/v1/pagamento/minhas-keys',
    '/api/v1/pagamento/meus-pagamentos',
    '/api/v1/pagamento/verificar-tipo-usuario',
    '/api/v1/pagamento/buscar-usuario-destino',
    '/api/v1/pagamento/buscar-usuario',
    '/api/v1/pagamento/avisos',
    '/api/pagamento/config',
    '/api/callback-mp/webhook',
    '/api/callback-efi/webhook',
    '/api/v1/admin/pagamento/config',
    '/api/v1/admin/pagamento/todos',
    '/api/v1/admin/usuarios',
    '/api/v1/admin/add-saldo',
    '/api/v1/admin/add-key',
    '/api/v1/admin/buscar-usuarios',
    '/api/v1/admin/adicionar-fornecedor',
    '/api/v1/admin/remover-fornecedor',
    '/api/v1/admin/listar-fornecedores',
    '/api/v1/admin/salvar-precos-fornecedor',
];

function serveStaticDir(basePath, prefix, res, req, maxAge) {
    const relPath = req.url.replace(prefix, '').split('?')[0];
    const filePath = path.join(basePath, relPath);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404); res.end('Not Found'); return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
        '.css': 'text/css', '.js': 'application/javascript',
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
        '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
        '.eot': 'application/vnd.ms-fontobject', '.webp': 'image/webp',
        '.json': 'application/json', '.html': 'text/html',
    };
    const headers = { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' };
    if (maxAge) headers['Cache-Control'] = `public, max-age=${maxAge}, immutable`;
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
}

function setup() {

    if (typeof admin.initAdminAPIToken === 'function') admin.initAdminAPIToken();
    try { require('./filhos').tokenAdminAtual(); } catch (e) { console.error('[FILHOS] token admin:', e.message); }

    const exactRoutes = {
        // Health / Ping
        '/ping': api.APIPing,
        '/health': api.APIHealth,

        // API Pública — Salas / Keys
        '/api/verificar-key': api.APIVerificarKey,
        '/api/v1/status': api.APIStatus,
        '/api/v1/info-system': api.APIInfoSystem,
        '/api/v1/me': api.APIMe,
        '/api/v1/verify/me': api.APIVerifyMe,
        '/api/v1/create:room': api.APICriarSala,

        // Comandos: menu e criação direta
        '/criar': api.APIPainelCriar,
        '/painel': api.APIPainelCriar,
        '/api/v1/painel/salvar-modo': api.APIPainelSalvarModo,
        '/.cs': api.APIMenuModos,
        ...Object.fromEntries([1, 2, 3, 4, 5, 6].map(n =>
            [`/.cs${n}`, (req, res) => api.APICriarSala(req, res, `cs${n}`)])),
        '/api/v2/info:room': api.APIInfoSala,
        '/api/v2/start:room': api.APIIniciarSala,
        '/api/v2/check:room': api.APICheckSala,
        '/api/v2/go:room': api.APIGoSala,
        '/api/v2/config:modo': api.APIConfigModo,
        '/api/v1/filhos-admin/criar': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/listar': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/info': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/editar': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/saldo-add': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/saldo-remover': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/excluir': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/extrato': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/modos': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/modo-salvar': api.APIFilhosAdmin,
        '/api/v1/filhos-admin/modo-excluir': api.APIFilhosAdmin,
        '/api/v1/filho/modos': api.APIFilhoModos,
        '/api/v1/filho/modo-salvar': api.APIFilhoModos,
        '/api/v1/filho/modo-info': api.APIFilhoModos,
        '/api/v1/filho/modo-excluir': api.APIFilhoModos,
        '/api/v1/filho/saldo': api.APIFilhoSaldo,
        '/api/v1/filho/extrato': api.APIFilhoExtrato,
        '/api/v2/go-room': api.APIGoSala,
        '/api/v2/senha:room': api.APITrocarSenha,
        '/api/v2/expulsar-player': api.APIExpulsarPlayer,
        '/api/v2/cancel:room': api.APICancelarSala,
        '/api/v2/result:room': api.APIResultadoSala,
        '/api/v1/imagem': tg.APIImagem,

        // API SalasBot
        '/api/bot/partner/generate-payment': partner.GeneratePayment,
        '/api/bot/partner/order-status': partner.OrderStatus,
        '/api/bot/partner/saldo': partner.Saldo,
        '/api/bot/partner/create-room': partner.CreateRoom,
        '/api/bot/partner/start-room': partner.StartRoom,
        '/api/bot/partner/stop-room': partner.StopRoom,
        '/api/bot/partner/players': partner.Players,
        '/api/bot/partner/kick-player': partner.KickPlayer,
        '/api/bot/partner/result-room': partner.ResultRoom,
        '/api/bot/partner/match-scoreboard': partner.ResultRoom,
        '/api/bot/partner/room-card': partner.RoomCard,
        '/api/bot/partner/preview-card': partner.PreviewCard,
        '/api/bot/partner/transfer': partner.Transfer,
        '/api/bot/partner/lucro-afiliado': partner.LucroAfiliado,
        '/api/bot/partner/lucro-sistema': partner.LucroSistema,
        '/api/bot/partner/reset-lucro': partner.ResetLucro,
        '/api/bot/partner/compras': partner.Compras,
        '/api/bot/partner/faturamento': partner.Faturamento,
        '/api/bot/partner/comissao': partner.Comissao,
        '/api/bot/partner/saque': partner.Saque,
        '/api/bot/partner/sacar': partner.Saque,
        '/api/bot/partner/payout': partner.Saque,

        // Admin Panel — OAuth + API
        '/admin/oauth': admin.AdminRedirecionarOAuth,
        '/admin/oauth/callback': admin.AdminOAuthCallback,
        '/dashadmin': admin.AdminPagina,
        '/serveradmin': admin.AdminPagina,
        '/erro-acesso': admin.AdminErroAcesso,
        '/admin/api/verificar-sessao': admin.AdminAPIVerificarSessao,
        '/admin/api/me': admin.AdminAPIMe,
        '/admin/api/logout': admin.AdminAPILogout,
        '/admin/api/backup': admin.AdminAPIBackup,
        '/admin/api/gerenciar-admins': admin.AdminAPIGerenciarAdmins,
        '/admin/api/salvar-config-geral': admin.AdminAPISalvarConfigGeral,
        '/admin/api/carregar-config': admin.AdminAPICarregarConfig,

        // Admin — Keys
        '/admin/api/listar-keys': admin.AdminAPIListarKeys,
        '/admin/api/criar-key': admin.AdminAPICriarKey,
        '/admin/api/toggle-key': admin.AdminAPIToggleKey,
        '/admin/api/deletar-key': admin.AdminAPIDeletarKey,
        '/admin/api/adicionar-limite': admin.AdminAPIAdicionarLimite,
        '/admin/api/editar-key': admin.AdminAPIEditarKey,
        '/admin/api/transferir-key': admin.AdminAPITransferirKey,
        '/admin/api/resetar-usos': admin.AdminAPIResetarUsos,
        '/admin/api/operacao-massa': admin.AdminAPIOperacaoMassa,

        // Admin — Salas
        '/admin/api/listar-salas': admin.AdminAPIListarSalas,
        '/admin/api/status-bot': admin.AdminAPIStatusBot,

        // Admin — Pagamentos
        '/admin/api/listar-pagamentos': admin.AdminAPIListarPagamentos,
        '/admin/api/salvar-config-pagamento': admin.AdminAPISalvarConfigPagamento,
        '/admin/api/carregar-config-pagamento': admin.AdminAPICarregarConfigPagamento,
        '/admin/api/estornar-pagamento': admin.AdminAPIEstornarPagamento,
        '/admin/api/partner-keys/list': admin.AdminAPIPartnerKeysList,
        '/admin/api/partner-keys/add': admin.AdminAPIPartnerKeysAdd,
        '/admin/api/partner-keys/delete': admin.AdminAPIPartnerKeysDelete,
        '/admin/api/partner-keys/stats': admin.AdminAPIPartnerKeysStats,
        '/admin/api/partner-keys/save-config': admin.AdminAPIPartnerKeysSaveConfig,
        '/admin/api/partner-keys/reset-lucro': admin.AdminAPIPartnerKeysResetLucro,
        '/admin/api/partner-keys/saque': admin.AdminAPIPartnerKeysSaque,
        '/admin/api/partner-keys/toggle-pin': admin.AdminAPIPartnerKeysTogglePin,
        '/admin/api/turbofy/info': admin.AdminAPITurbofyGetInfo,
        '/admin/api/turbofy/depositar': admin.AdminAPITurbofyDepositar,
        '/admin/api/turbofy/consultar-pix': admin.AdminAPITurbofyConsultarPix,

        // Admin — Fornecedores / Avisos / Telegram VIPs
        '/admin/api/fornecedores': admin.AdminAPIFornecedores,
        '/admin/api/avisos': admin.AdminAPIAvisos,
        '/admin/api/telegram-vips': admin.AdminAPITelegramVips,

        // Dashboard API — Rotas de Integração
        '/api/v1/dashboard/minhas-keys': dash.DashboardAPIMinhasKeys,
        '/api/v1/dashboard/minhas-salas': dash.DashboardAPIMinhasSalas,
        '/api/v1/dashboard/criar-sala': dash.DashboardAPICriarSala,
        '/api/v1/dashboard/info-sala': dash.DashboardAPIInfoSala,
        '/api/v1/dashboard/iniciar-sala': dash.DashboardAPIIniciarSala,
        '/api/v1/dashboard/status-api': dash.DashboardAPIStatusAPI,

        // Pagamentos — Pix / Saldo / Webhook
        '/api/v1/pagamento/config': pag.PagamentoConfig,
        '/api/v1/pagamento/saldo': pag.PagamentoSaldo,
        '/api/v1/criar-pagamento': pag.CriarPagamento,
        '/api/v1/pagamento/verificar': pag.VerificarPagamento,
        '/api/v1/pagamento/verificar-auto': pag.VerificarPagamentoAuto,
        '/api/v1/pagamento/comprar-com-saldo': pag.ComprarComSaldo,
        '/api/v1/pagamento/minhas-keys': pag.PagamentoMinhasKeys,
        '/api/v1/pagamento/meus-pagamentos': pag.PagamentoMeusPagamentos,
        '/api/v1/pagamento/verificar-tipo-usuario': pag.PagamentoVerificarTipoUsuario,
        '/api/v1/pagamento/buscar-usuario-destino': pag.PagamentoBuscarUsuarioDestino,
        '/api/v1/pagamento/buscar-usuario': pag.PagamentoBuscarUsuario,
        '/api/v1/pagamento/avisos': pag.PagamentoAvisos,
        '/api/pagamento/config': admin.APIPagamentoConfigGet,
        '/api/callback-mp/webhook': pag.CallbackMPWebhook,
        '/api/callback-efi/webhook': pag.CallbackEfiWebhook,

        // Admin — Pagamentos / Usuários / Fornecedores (v1)
        '/api/v1/admin/pagamento/config': pag.AdminPagamentoConfig,
        '/api/v1/admin/pagamento/todos': pag.AdminPagamentoTodos,
        '/api/v1/admin/usuarios': pag.AdminUsuarios,
        '/api/v1/admin/add-saldo': pag.AdminAddSaldo,
        '/api/v1/admin/add-key': pag.AdminAddKey,
        '/api/v1/admin/buscar-usuarios': pag.AdminBuscarUsuarios,
        '/api/v1/admin/adicionar-fornecedor': pag.AdminAdicionarFornecedor,
        '/api/v1/admin/remover-fornecedor': pag.AdminRemoverFornecedor,
        '/api/v1/admin/listar-fornecedores': pag.AdminListarFornecedores,
        '/api/v1/admin/salvar-precos-fornecedor': pag.AdminSalvarPrecosFornecedor,
        '/api/v1/admin/avisos/listar': pag.AdminAvisosListar,
        '/api/v1/admin/avisos/criar': pag.AdminAvisosCriar,
        '/api/v1/admin/avisos/deletar': pag.AdminAvisosDeletar,
        '/api/v1/admin/dashboard/adicionar-admin': pag.AdminDashboardAdicionarAdmin,
        '/api/v1/admin/dashboard/remover-admin': pag.AdminDashboardRemoverAdmin,
        '/api/v1/admin/dashboard/listar-admins': pag.AdminDashboardListarAdmins,

        // Telegram — Bot / Admin / API
        '/api/v1/admin/telegram/adicionar-vip': pag.AdminTelegramAdicionarVip,
        '/api/v1/admin/telegram/remover-vip': pag.AdminTelegramRemoverVip,
        '/api/v1/admin/telegram/adicionar-admin': pag.AdminTelegramAdicionarAdmin,
        '/api/v1/admin/telegram/remover-admin': pag.AdminTelegramRemoverAdmin,
        '/api/v1/admin/telegram/definir-dono': pag.AdminTelegramDefinirDono,
        '/api/v1/admin/telegram/listar-permissoes': pag.AdminTelegramListarPermissoes,
        '/api/v1/admin/telegram/salvar-config': pag.AdminTelegramSalvarConfig,
        '/api/v1/telegram/verificar-permissao': pag.TelegramVerificarPermissao,
        '/api/v1/telegram/obter-keys-usuario': pag.TelegramObterKeysUsuario,
        '/api/v1/telegram/usar-key': pag.TelegramUsarKey,
        '/api/v1/telegram/obter-config': pag.TelegramObterConfig,
        '/api/v1/telegram/atualizar-auto-start': pag.TelegramAtualizarAutoStart,
        '/api/v1/telegram/registrar-key': tg.TelegramRegistrarKey,
        '/api/v1/telegram/remover-key': tg.TelegramRemoverKey,
        '/api/v1/telegram/listar-keys': tg.TelegramListarKeys,

        '/telegram/api/verificar-sessao': tg.TelegramAPIVerificarSessao,
        '/telegramadmin': tg.TelegramAdminPagina,
        '/telegram/api/usuarios': tg.TelegramAPIUsuarios,
        '/telegram/api/estatisticas': tg.TelegramAPIEstatisticas,
        '/telegram/api/transmitir': tg.TelegramAPITransmitir,
        '/telegram/api/transmissoes': tg.TelegramAPITransmissoes,
        '/telegram/api/upload-imagem': tg.TelegramAPIUploadImagem,

        // Admin REST API — Token Auth
        '/api/v1/admin/stats': admin.AdminAPIRESTStats,
        '/api/v1/admin/keys': admin.AdminAPIRESTListarKeys,
        '/api/v1/admin/keys/info': admin.AdminAPIRESTInfoKey,
        '/api/v1/admin/keys/criar': admin.AdminAPIRESTCriarKey,
        '/api/v1/admin/keys/editar': admin.AdminAPIRESTEditarKey,
        '/api/v1/admin/keys/deletar': admin.AdminAPIRESTDeletarKey,
        '/api/v1/admin/keys/toggle': admin.AdminAPIRESTToggleKey,
        '/api/v1/admin/keys/add-limite': admin.AdminAPIRESTAdicionarLimite,
        '/api/v1/admin/keys/resetar-usos': admin.AdminAPIRESTResetarUsos,
        '/api/v1/admin/keys/massa': admin.AdminAPIRESTOperacaoMassa,
        '/api/v1/admin/salas': admin.AdminAPIRESTListarSalas,
        '/api/v1/admin/regenerar-token': admin.AdminAPIRESTRegenerarToken,
    };

    for (const route of rotasFinanceirasDesativadas) {
        exactRoutes[route] = pagamentoDesativado;
    }

    // Rotas com prefixo (path params)
    const prefixRoutes = [
        { prefix: '/telegram/api/transmissao/', handler: tg.TelegramAPITransmissao },
        { prefix: '/telegram/api/usuario/', handler: tg.TelegramAPIUsuario },
    ];

    // Handler principal
    return function routeHandler(req, res) {
        const urlObj = new URL(req.url, 'http://localhost');
        const pathname = urlObj.pathname;

        if (
            pathname.startsWith('/api/v1/pagamento/') ||
            pathname.startsWith('/api/v1/admin/pagamento/') ||
            pathname.startsWith('/admin/api/partner-keys/') ||
            pathname.startsWith('/admin/api/turbofy/')
        ) {
            return pagamentoDesativado(req, res);
        }

        // API ZEROUN APPS (/rooms/*) — ver DOCUMENTACAO_API.md
        if (pathname === '/rooms' || pathname.startsWith('/rooms/')) {
            return rooms.handle(req, res, pathname).catch((e) => {
                console.error('[ROOMS]', e && e.message);
                try { mw.jsonResponse(res, { error: 'internal_error' }, 500); } catch (e2) { /* ignore */ }
            });
        }

        // Rotas exatas
        if (exactRoutes[pathname]) {
            return exactRoutes[pathname](req, res);
        }

        // Rotas com prefixo
        for (const { prefix, handler } of prefixRoutes) {
            if (pathname.startsWith(prefix)) {
                return handler(req, res);
            }
        }

        // Arquivos estáticos — Admin
        if (pathname.startsWith('/static/css/')) return admin.AdminServirCSS(req, res);
        if (pathname.startsWith('/static/js/')) return admin.AdminServirJS(req, res);
        if (pathname.startsWith('/static/images/')) return serveStaticDir(path.join(config.SrcWebDir(), 'images'), '/static/images/', res, req, 3600);
        if (pathname.startsWith('/static/fonts/')) return serveStaticDir(path.join(config.SrcWebDir(), 'fonts'), '/static/fonts/', res, req, 86400);



        // Arquivos estáticos — Telegram
        if (pathname.startsWith('/telegram/static/css/')) return tg.TelegramServirCSS(req, res);
        if (pathname.startsWith('/telegram/static/js/')) return tg.TelegramServirJS(req, res);

        // Uploads
        if (pathname.startsWith('/uploads/')) return serveStaticDir(config.UploadsDir(), '/uploads/', res, req, 0);

        // Raiz
        if (pathname === '/') { res.writeHead(302, { Location: '/serveradmin' }); res.end(); return; }

        // 404
        api.APINotFound(req, res);
    };
}

module.exports = { setup };
