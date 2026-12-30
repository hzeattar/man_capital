'use strict';
const fs = require('node:fs');

// SQLite بيقفل ملف القاعدة عند حدث close. ويندوز بيرفض مسحه قبل ما ده يحصل.
module.exports = async function cleanup(dir, ...servers) {
  await Promise.all(servers.map((server) => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  })));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
};
