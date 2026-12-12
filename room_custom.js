"use strict";
// Salas personalizaveis: parte de uma config base (um dos modos conhecidos) e troca/adiciona campos.
// A config da sala e um protobuf; cada "campo" e identificado pelo numero. Os numeros que mudam
// vida, velocidade etc. voce descobre comparando duas salas criadas no jogo (veja decodificar_config.js).
const fs = require("fs");
const path = require("path");

// config base por modo interno do cliente (1..7), copiada do que o jogo envia
const BASES = {
    "1": "3008380140014801580170d89281117a0c0a044944433210321a0242527a0c0a044944433110061a02425282010f01030407090a0b1216191a201d27299001c8c89005a80101b201610f061008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000d8010192026100011008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000c2020570742d6272f002d0088003018a03050803108a038a030508041087038a0305080510c0018a0305081d10cc018a0304081610788a0305080e10af018a0302081592030c08c092811110c8c8900518509a0315615f36373637303831333634353434383631393332c00301",
    "2": "3008380140014801580170d89381117a0c0a044944433210311a0242527a0c0a044944433110051a02425282010f01030407090a0b1216191a201d27299001c8c89005a80101b201610f061008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000d8010192026100011008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000c2020570742d6272f002d0088003018a03050803108a038a030508041087038a0305080510c0018a0305081d10cc018a0304081610788a0305080e10af018a0302081592030c08c092811110c8c8900518509a0315615f36373637303831333634353434383631393332c00301",
    "3": "3008380140014801580170d89281117a0c0a044944433210321a0242527a0c0a044944433110051a02425282010f01030407090a0b1216191a201d27299001c8c8908502a80101b201610f061008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000d8010192026100011008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000c2020570742d6272f002d0088003018a03050803108a038a030508041087038a0305080510c0018a0305081d10cc018a0304081610788a0305080e10af018a0302081592030c08c092811110c8c8900518509a0315615f36373637303831333634353434383631393332c00301",
    "4": "3008380140014801580170d09281117a0c0a044944433210331a0242527a0c0a044944433110061a02425282010f01030407090a0b1216191a201d27299001c8c89005a80101b201610f061008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000d8010192026100011008100c14321e381e3d204d2455265d2c7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000c2020570742d6272f002d0088003018a03050803108a038a030508041087038a0305080510c0018a0305081d10cc018a0304081610788a0305080e10af018a0302081592030c08c092811110c8c8900518509a0315615f36373637303831333634353434383631393332c00301",
    "5": "3008380140014801580170d89281117a0c0a044944433210311a0242527a0c0a044944433110051a02425282010f01030407090a0b1216191a201d27299001c8c89005a80101b201610a06100810321e381e7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de2600000000de260000de260000d801019202610001100810321e381e7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de2600000000de260000de260000c2020570742d6272f002d0088003018a03050803108a038a030508041087038a0305080510c0018a0305081d10cc018a0304081610788a0305080e10af018a0302081592030c08c092811110c8c8900518509a0315615f36373637303831333634353434383631393332c00301",
    "6": "3008380140014801580170d89381117a0c0a044944433210311a0242527a0c0a044944433110041a02425282010f01030407090a0b1216191a201d27299001c8c89005a80101b201610a06100810321e381e7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de2600000000de260000de260000d801019202610001100810321e381e7b066a086b146d047004860206986499649a649b649c649d640dde260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de260000de2600000000de260000de260000c2020570742d6272f002d0088003018a03050803108a038a030508041087038a0305080510c0018a0305081d10cc018a0304081610788a0305080e10af018a0302081592030c08c092811110c8c8900518509a0315615f36373637303831333634353434383631393332c00301",
    "7": "3008380140014801580170d09281117a0c0a044944433210311a0242527a0c0a044944433110051a02425282010f01030407090a0b1216191a201d27299001c8c89005a80101b20161170308050a061008100c141c1a281c301e321e381e442047224d24542455265d2c76067b066a086b146d047004860206980a99049a049b149c309d0207f4010000840300004c040000a40600003408000060090000b80b0000de260000de260000d80101920261000108050a061008100c141c1a281c301e321e381e442047224d24542455265d2c76067b066a086b146d047004860206980a99049a049b149c309d0207f4010000840300004c040000a40600003408000060090000b80b0000de260000de260000c2020570742d6272f002d0088003018a03050803108a038a030508041087038a0305080510c0018a0305081d10cc018a0304081610788a0305080e10af018a0302081592030c08c092811110c8c8900518509a0315615f36373637303831333634353434383631393332c00301"
};
const ARQ_PERFIS = path.join(__dirname, "modos_custom.json");

function lerVarint(b, p) {
    let v = 0, mul = 1;
    while (p < b.length) {
        const x = b[p++];
        v += (x & 0x7f) * mul;
        if (!(x & 0x80)) return [v, p];
        mul *= 128;
    }
    throw new Error("varint truncado");
}
function escVarint(n) {
    const out = [];
    n = Number(n);
    if (!Number.isFinite(n) || n < 0) throw new Error("valor numerico invalido");
    do { let x = n % 128; n = Math.floor(n / 128); if (n > 0) x |= 0x80; out.push(x); } while (n > 0);
    return Buffer.from(out);
}

// separa a config em campos mantendo os bytes originais (nada e perdido ao reescrever)
function lerCampos(buf) {
    const campos = [];
    let p = 0;
    while (p < buf.length) {
        const [tag, p1] = lerVarint(buf, p);
        const f = Math.floor(tag / 8), wt = tag % 8;
        let fim;
        if (wt === 0) { fim = lerVarint(buf, p1)[1]; }
        else if (wt === 2) { const [l, p2] = lerVarint(buf, p1); fim = p2 + l; }
        else if (wt === 1) fim = p1 + 8;
        else if (wt === 5) fim = p1 + 4;
        else throw new Error(`wire type ${wt} nao suportado (campo ${f})`);
        if (fim > buf.length) throw new Error("config truncada");
        campos.push({ f, wt, tagBytes: buf.slice(p, p1), valor: buf.slice(p1, fim) });
        p = fim;
    }
    return campos;
}

function descreverCampos(hex) {
    return lerCampos(Buffer.from(hex, "hex")).map(c => {
        if (c.wt === 0) return { campo: c.f, tipo: "numero", valor: lerVarint(c.valor, 0)[0] };
        if (c.wt === 2) {
            const [l, o] = lerVarint(c.valor, 0);
            return { campo: c.f, tipo: "bytes", hex: c.valor.slice(o, o + l).toString("hex") };
        }
        return { campo: c.f, tipo: `wt${c.wt}`, hex: c.valor.toString("hex") };
    });
}

function codificar(f, v) {
    const tag = (n) => escVarint(f * 8 + n);
    if (typeof v === "number" || (typeof v === "string" && /^-?\d+$/.test(v))) {
        return Buffer.concat([tag(0), escVarint(Number(v))]);
    }
    if (typeof v === "string" && /^hex:([0-9a-fA-F]{2})*$/.test(v)) {
        const b = Buffer.from(v.slice(4), "hex");
        return Buffer.concat([tag(2), escVarint(b.length), b]);
    }
    if (typeof v === "string") { // texto puro
        const b = Buffer.from(v, "utf8");
        return Buffer.concat([tag(2), escVarint(b.length), b]);
    }
    throw new Error(`valor invalido para o campo ${f} (use numero, "hex:..." ou texto)`);
}

// campos: { "14": 123, "22": "hex:0f06...", "49": ["hex:...", "hex:..."], "40": null (remove) }
function aplicarCampos(baseHex, overrides) {
    const lista = lerCampos(Buffer.from(baseHex, "hex"));
    const jaPosto = new Set();
    const out = [];
    for (const c of lista) {
        const chave = String(c.f);
        if (!(chave in overrides)) { out.push(Buffer.concat([c.tagBytes, c.valor])); continue; }
        if (jaPosto.has(chave)) continue; // campo repetido: o primeiro leva todos os novos valores
        jaPosto.add(chave);
        const v = overrides[chave];
        if (v === null) continue;
        for (const item of (Array.isArray(v) ? v : [v])) out.push(codificar(c.f, item));
    }
    for (const [chave, v] of Object.entries(overrides)) {
        if (jaPosto.has(chave) || v === null) continue;
        for (const item of (Array.isArray(v) ? v : [v])) out.push(codificar(Number(chave), item));
    }
    return Buffer.concat(out).toString("hex");
}

function lerPerfis() {
    try { return JSON.parse(fs.readFileSync(ARQ_PERFIS, "utf8")); } catch (e) { return {}; }
}

function baseHexDoModo(modoInterno) {
    return BASES[modoInterno] || null;
}

function validarOverrides(o) {
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("'campos' deve ser um objeto {numero: valor}");
    for (const k of Object.keys(o)) {
        if (!/^\d{1,4}$/.test(k) || Number(k) < 1) throw new Error(`numero de campo invalido: ${k}`);
    }
}

// Resolve o pedido da API: perfil salvo, config_hex completa, ou base + campos.
// Retorna { configHex, nome } ou null (pedido normal, sem personalizacao). Lanca Error com msg amigavel.
function resolverConfig({ perfil, config_hex, campos, baseClientMode, perfisExtras }) {
    let overrides = campos;
    if (typeof overrides === "string" && overrides.trim()) {
        try { overrides = JSON.parse(overrides); } catch (e) { throw new Error("'campos' nao e um JSON valido"); }
    }
    const temCampos = overrides && typeof overrides === "object" && Object.keys(overrides).length > 0;
    if (!perfil && !config_hex && !temCampos) return null;

    let baseHex, nome = null, ov = {};
    if (perfil) {
        // modos salvos pelo proprio filho tem prioridade sobre os globais de modos_custom.json
        const p = (perfisExtras && perfisExtras[perfil]) || lerPerfis()[perfil];
        if (!p) throw new Error(`perfil '${perfil}' nao existe`);
        nome = p.nome || perfil;
        if (p.config_hex) baseHex = p.config_hex;
        else baseHex = baseHexDoModo(p.base ?? baseClientMode);
        ov = p.campos || {};
    }
    if (config_hex) baseHex = String(config_hex).replace(/\s+/g, "").toLowerCase();
    if (!baseHex) baseHex = baseHexDoModo(baseClientMode);
    if (!baseHex || !/^([0-9a-f]{2})+$/.test(baseHex) || baseHex.length > 8192) throw new Error("config_hex invalido (hex com no maximo 4096 bytes)");
    if (temCampos) { validarOverrides(overrides); ov = { ...ov, ...overrides }; }
    validarOverrides(ov);
    const configHex = Object.keys(ov).length ? aplicarCampos(baseHex, ov) : baseHex;
    lerCampos(Buffer.from(configHex, "hex")); // garante que continua sendo um protobuf valido
    return { configHex, nome };
}

module.exports = { BASES, resolverConfig, descreverCampos, aplicarCampos, lerPerfis, baseHexDoModo };
