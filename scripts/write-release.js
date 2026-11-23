const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

function writeRelease(provider, environment, revision, id) {
  const sha = /^[a-f0-9]{40}$/.test(revision || '') ? revision : null;
  const buildId = /^[a-zA-Z0-9_-]{1,80}$/.test(id || '') ? id : null;
  const metadata = { provider, environment, sha, buildId, version, builtAt: new Date().toISOString() };
  fs.writeFileSync(path.join(__dirname, '../public/release.json'), JSON.stringify(metadata) + '\n');
  return metadata;
}

if (require.main === module) {
  writeRelease('cloudflare', null, process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA,
    process.env.WORKERS_CI_BUILD_UUID || process.env.GITHUB_RUN_ID);
}

module.exports = { writeRelease };
