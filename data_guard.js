module.exports = function () {
  const D = process.env.DATA_DIR;
  if (!D) return;
  const fs = require('fs');
  try {
    fs.mkdirSync(D, { recursive: true });
    fs.accessSync(D, fs.constants.W_OK);
  } catch (e) {
    console.error('[START] DATA_DIR "' + D + '" inacessivel (' + e.code + '). Crie o Disk no Render. Seguindo SEM persistencia.');
    delete process.env.DATA_DIR;
  }
};
