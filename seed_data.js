const fs = require('fs'), path = require('path');
module.exports = function () {
  const seed = path.join(__dirname, 'seed');
  if (!fs.existsSync(seed)) return;
  const D = process.env.DATA_DIR;
  const destino = D || __dirname;
  if (D) {
    const marca = path.join(D, '.seeded');
    if (fs.existsSync(marca)) return;
    fs.mkdirSync(D, { recursive: true });
    fs.writeFileSync(marca, new Date().toISOString());
  }
  for (const n of ['DB_SYSTEM', 'Contas']) {
    const o = path.join(seed, n);
    if (!fs.existsSync(o)) continue;
    fs.rmSync(path.join(destino, n), { recursive: true, force: true });
    fs.cpSync(o, path.join(destino, n), { recursive: true });
    console.log('[SEED] copiado ' + n + ' -> ' + destino);
  }
};
