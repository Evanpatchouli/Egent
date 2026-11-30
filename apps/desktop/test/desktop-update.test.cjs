const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { installUpdate, resolveUpdateTarget } = require('../desktop-update.cjs');

test('a rejected or incomplete update leaves the original launcher intact', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'egent-update-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const launcher = path.join(directory, 'My Egent.exe');
  const target = { kind: 'portable', executable: launcher, pid: process.ppid };
  await fs.writeFile(launcher, 'original');
  const bytes = Buffer.from('test release');
  const asset = {
    name: 'Egent-1.0.0-x64.exe',
    browser_download_url:
      'https://github.com/Evanpatchouli/Egent/releases/download/v1.0.0/Egent-1.0.0-x64.exe',
    size: bytes.length,
    digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
  };
  for (const [label, overrides, releaseOverrides, requested, downloads] of [
    ['changed since check', {}, {}, '1.0.1', 0],
    ['prerelease', {}, { prerelease: true }, '1.0.0', 0],
    [
      'different download URL',
      { browser_download_url: 'https://example.org/file.exe' },
      {},
      '1.0.0',
      0,
    ],
    ['missing checksum', { digest: null }, {}, '1.0.0', 0],
    ['truncated download', { size: bytes.length + 1 }, {}, '1.0.0', 4],
    ['oversized download', { size: bytes.length - 1 }, {}, '1.0.0', 1],
    ['checksum mismatch', { digest: 'sha256:' + '0'.repeat(64) }, {}, '1.0.0', 1],
  ]) {
    await t.test(label, async () => {
      const calls = [];
      await assert.rejects(
        installUpdate({
          root: directory,
          data: directory,
          target,
          current: '0.9.0',
          requested,
          signal: new AbortController().signal,
          progress() {},
          async fetch(url) {
            calls.push(url);
            return calls.length === 1
              ? Response.json({
                  tag_name: 'v1.0.0',
                  assets: [{ ...asset, ...overrides }],
                  ...releaseOverrides,
                })
              : new Response(bytes);
          },
        }),
        /发行版本已变化|缺少可校验|更新包大小|更新包校验失败|下载多次中断/,
      );
      assert.equal(calls.length, downloads + 1);
      assert.deepEqual(await fs.readdir(directory), ['My Egent.exe']);
      assert.equal(await fs.readFile(launcher, 'utf8'), 'original');
    });
  }
  await t.test('cancel during retry cleans partial files and preserves the launcher', async () => {
    const abort = new AbortController();
    let calls = 0;
    await assert.rejects(
      installUpdate({
        root: directory,
        data: directory,
        target,
        current: '0.9.0',
        requested: '1.0.0',
        signal: abort.signal,
        progress: (event) => {
          if (event.retry) abort.abort();
        },
        async fetch() {
          calls++;
          if (calls === 1) return Response.json({ tag_name: 'v1.0.0', assets: [asset] });
          throw new TypeError('network unavailable');
        },
      }),
      { name: 'AbortError' },
    );
    assert.equal(calls, 2);
    assert.deepEqual(await fs.readdir(directory), ['My Egent.exe']);
    assert.equal(await fs.readFile(launcher, 'utf8'), 'original');
  });
  await t.test(
    'cancel during a partial download removes it and preserves the launcher',
    async () => {
      const abort = new AbortController();
      let calls = 0;
      await assert.rejects(
        installUpdate({
          root: directory,
          data: directory,
          target,
          current: '0.9.0',
          requested: '1.0.0',
          signal: abort.signal,
          progress: (event) => {
            if (event.percent > 0) abort.abort();
          },
          async fetch(_url, options) {
            calls++;
            if (calls === 1) return Response.json({ tag_name: 'v1.0.0', assets: [asset] });
            let sent = false;
            return new Response(
              new ReadableStream({
                start(controller) {
                  options.signal.addEventListener(
                    'abort',
                    () => controller.error(options.signal.reason),
                    {
                      once: true,
                    },
                  );
                },
                pull(controller) {
                  if (!sent) {
                    sent = true;
                    controller.enqueue(bytes.subarray(0, 4));
                  }
                },
              }),
            );
          },
        }),
        { name: 'AbortError' },
      );
      assert.equal(calls, 2);
      assert.deepEqual(await fs.readdir(directory), ['My Egent.exe']);
      assert.equal(await fs.readFile(launcher, 'utf8'), 'original');
    },
  );
});

test('only the recorded installation directory or a portable launcher enables updates', async (t) => {
  const resources = await fs.mkdtemp(path.join(os.tmpdir(), 'egent-distribution-test-'));
  t.after(() => fs.rm(resources, { recursive: true, force: true }));
  const executable = 'C:\\Apps\\Egent 工作区\\Egent.exe';
  const options = { resources, executable, pid: 27, parentPid: 41 };
  assert.equal(resolveUpdateTarget(options), null);
  await fs.writeFile(
    path.join(resources, 'egent-install-location'),
    '\uFEFFc:\\Apps\\Egent 工作区',
    'utf16le',
  );
  assert.deepEqual(resolveUpdateTarget(options), { kind: 'installed', executable, pid: 27 });
  assert.equal(resolveUpdateTarget({ ...options, executable: 'C:\\unpacked\\Egent.exe' }), null);
  const launcher = 'C:\\downloads\\my application.exe';
  assert.deepEqual(resolveUpdateTarget({ ...options, launcher }), {
    kind: 'portable',
    executable: launcher,
    pid: 41,
  });
});

test('installed updates only download the matching setup asset', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'egent-setup-update-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const origin = 'https://github.com/Evanpatchouli/Egent/releases/download/v1.0.0/';
  const body = Buffer.from('fixture installer');
  const digest = 'sha256:' + createHash('sha256').update(body).digest('hex');
  const assets = ['Egent-1.0.0-x64.exe', 'Egent-Setup-1.0.0-x64.exe'].map((name) => ({
    name,
    browser_download_url: origin + name,
    size: body.length,
    digest,
  }));
  for (const files of [assets, assets.slice(0, 1)]) {
    const calls = [];
    await assert.rejects(
      installUpdate({
        root: directory,
        data: directory,
        target: {
          kind: 'installed',
          executable: path.join(directory, 'Egent.exe'),
          pid: process.pid,
        },
        current: '0.9.0',
        requested: '1.0.0',
        signal: new AbortController().signal,
        progress() {},
        async fetch(url) {
          calls.push(url);
          return calls.length === 1
            ? Response.json({ tag_name: 'v1.0.0', assets: files })
            : new Response(body);
        },
      }),
      files.length === 2 ? { code: 'ENOENT' } : /缺少可校验的 Windows x64 安装包/,
    );
    assert.deepEqual(calls.slice(1), files.length === 2 ? [assets[1].browser_download_url] : []);
    assert.deepEqual(await fs.readdir(directory), []);
  }
});
