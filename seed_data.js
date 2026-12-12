const fs = require('fs'), path = require('path');
module.exports = function () {
  const D = process.env.DATA_DIR;
  const seed = path.join(__dirname, 'seed');
  if (!fs.existsSync(seed)) return;
  if (!D) return console.log('[SEED] DATA_DIR nao definido, ignorando seed');
  const marca = path.join(D, '.seeded');
  if (fs.existsSync(marca)) return;
  fs.mkdirSync(D, { recursive: true });
  for (const n of ['DB_SYSTEM', 'Contas']) {
    const o = path.join(seed, n);
    if (!fs.existsSync(o)) continue;
    fs.rmSync(path.join(D, n), { recursive: true, force: true });
    fs.cpSync(o, path.join(D, n), { recursive: true });
    console.log('[SEED] copiado ' + n + ' -> ' + D);
  }
  fs.writeFileSync(marca, new Date().toISOString());
};
