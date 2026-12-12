// Mostra os campos (numero/valor) de uma config de sala.
//   node decodificar_config.js <config_hex>
//   node decodificar_config.js base 5        (config do modo base 1..7)
// Para descobrir o campo de vida, velocidade etc.: crie duas salas no jogo mudando UMA opcao,
// rode isso nas duas configs e veja qual campo mudou.
const rc = require('./room_custom');
const [a, b] = process.argv.slice(2);
const hex = a === 'base' ? rc.baseHexDoModo(Number(b)) : a;
if (!hex) { console.log('uso: node decodificar_config.js <config_hex> | base <1-7>'); process.exit(1); }
for (const c of rc.descreverCampos(hex)) console.log(c.campo, c.tipo, c.valor ?? c.hex);
