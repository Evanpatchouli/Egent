const path = require('node:path');
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const semver = require('semver');
const { downloadAsset, fetchUpdateMetadata } = require('./update-download.cjs');

const repository = 'https://github.com/Evanpatchouli/Egent';
const releaseApi = 'https://api.github.com/repos/Evanpatchouli/Egent/releases/tags/';

function resolveUpdateTarget({ launcher, resources, executable, pid, parentPid }) {
  if (launcher) return { kind: 'portable', executable: launcher, pid: parentPid };
  try {
    const installedAt = readFileSync(
      path.join(resources, 'egent-install-location'),
      'utf16le',
    ).replace(/^\uFEFF/, '');
    if (
      path.win32.isAbsolute(installedAt) &&
      path.win32.normalize(installedAt).replace(/\\$/, '').toLowerCase() ===
        path.win32.dirname(executable).toLowerCase()
    )
      return { kind: 'installed', executable, pid };
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
  return null;
}

async function resolveAsset({ current, requested: version, kind, fetch, signal, progress }) {
  if (
    semver.valid(version) !== version ||
    !semver.gt(version, current) ||
    semver.prerelease(version)
  )
    throw new Error('请求的发行版本无效，请重新检查更新。');

  const tag = 'v' + version;
  const base = repository + '/releases/download/' + tag + '/';
  const name = (kind === 'installed' ? 'Egent-Setup-' : 'Egent-') + version + '-x64.exe';
  const url = base + name;
  const options = { fetch, signal, progress };
  const manifest = await fetchUpdateMetadata({
    ...options,
    url: base + 'update.json',
    allowMissing: true,
  });
  let asset;
  let hash;
  if (manifest === undefined) {
    const release = await fetchUpdateMetadata({ ...options, url: releaseApi + tag });
    if (release?.tag_name !== tag || release.draft || release.prerelease)
      throw new Error('发行版本不符，请重新检查更新。');
    asset = Array.isArray(release.assets)
      ? release.assets.find((item) => item?.name === name && item.browser_download_url === url)
      : undefined;
    const digest = asset?.digest;
    if (typeof digest === 'string' && digest.startsWith('sha256:')) hash = digest.slice(7);
  } else {
    if (manifest?.version !== version) throw new Error('更新清单版本不符，请重新检查更新。');
    asset = Array.isArray(manifest.assets)
      ? manifest.assets.find((item) => item?.name === name)
      : undefined;
    hash = asset?.sha256;
  }
  if (
    !asset ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 1024 ** 3 ||
    typeof hash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(hash)
  ) {
    const type = kind === 'installed' ? '安装包' : '便携包';
    throw new Error('该发行版缺少可校验的 Windows x64 ' + type + '。');
  }
  return { url, size: asset.size, hash };
}

// The helper signals readiness only after opening the process it must wait for
// and verifying the staged file. Its stdin closes without a command on failure.
async function handoff(helper, target, staged, hash, signal) {
  const child = spawn(helper, [String(target.pid), target.executable, staged, hash, target.kind], {
    cwd: path.dirname(staged),
    windowsHide: true,
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('等待更新程序就绪超时。')), 30000);
      function finish(error) {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      }
      child.once('error', finish);
      child.once('exit', () => finish(new Error('无法准备更新，请检查程序路径和目录权限。')));
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk.toString();
        if (output.includes('READY\n')) finish();
      });
      child.stdin.on('error', finish);
    });
    signal.throwIfAborted();
    await new Promise((resolve, reject) =>
      child.stdin.end('INSTALL\n', (error) => (error ? reject(error) : resolve())),
    );
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    child.stdout.destroy();
    child.unref();
  }
}

async function installUpdate({ root, data, target, current, requested, fetch, progress, signal }) {
  const asset = await resolveAsset({
    current,
    requested,
    kind: target.kind,
    fetch,
    signal,
    progress,
  });
  const stagingParent = target.kind === 'portable' ? path.dirname(target.executable) : data;
  const directory = await fs.mkdtemp(path.join(stagingParent, '.egent-update-'));
  const staged = path.join(directory, 'update.exe');
  try {
    await downloadAsset({ fetch, asset, file: staged, progress, signal });
    const helper = path.join(data, 'EgentUpdate.exe');
    await fs.copyFile(path.join(root, 'EgentUpdate.exe'), helper);
    signal.throwIfAborted();
    await handoff(helper, target, staged, asset.hash, signal);
  } catch (error) {
    await fs.rm(staged, { force: true });
    await fs.rmdir(directory);
    throw error;
  }
}

module.exports = { installUpdate, resolveUpdateTarget };
