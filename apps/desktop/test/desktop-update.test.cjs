const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { installUpdate, resolveUpdateTarget } = require('../desktop-update.cjs');

const downloadRoot = 'https://github.com/Evanpatchouli/Egent/releases/download/';
const tagMetadata = 'https://api.github.com/repos/Evanpatchouli/Egent/releases/tags/v1.0.0';

test('a rejected or incomplete update leaves the original launcher intact', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'egent-update-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const launcher = path.join(directory, 'My Egent.exe');
  const target = { kind: 'portable', executable: launcher, pid: process.ppid };
  await fs.writeFile(launcher, 'original');
  const bytes = Buffer.from('test release');
  const asset = {
    name: 'Egent-1.0.0-x64.exe',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  for (const [label, overrides, manifestVersion, downloads] of [
    ['mismatched manifest version', {}, '1.0.1', 0],
    ['different file name', { name: '../Egent-1.0.0-x64.exe' }, '1.0.0', 0],
    ['missing checksum', { sha256: null }, '1.0.0', 0],
    ['truncated download', { size: bytes.length + 1 }, '1.0.0', 4],
    ['oversized download', { size: bytes.length - 1 }, '1.0.0', 1],
    ['checksum mismatch', { sha256: '0'.repeat(64) }, '1.0.0', 1],
  ]) {
    await t.test(label, async () => {
      const calls = [];
      await assert.rejects(
        installUpdate({
          root: directory,
          data: directory,
          target,
          current: '0.9.0',
          requested: '1.0.0',
          signal: new AbortController().signal,
          progress() {},
          async fetch(url) {
            calls.push(url);
            return calls.length === 1
              ? Response.json({
                  version: manifestVersion,
                  assets: [{ ...asset, ...overrides }],
                })
              : new Response(bytes);
          },
        }),
        /更新清单版本不符|缺少可校验|更新包大小|更新包校验失败|下载多次中断/,
      );
      assert.deepEqual(calls, [
        downloadRoot + 'v1.0.0/update.json',
        ...Array(downloads).fill(downloadRoot + 'v1.0.0/' + asset.name),
      ]);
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
          if (calls === 1) return Response.json({ version: '1.0.0', assets: [asset] });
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
            if (calls === 1) return Response.json({ version: '1.0.0', assets: [asset] });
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
  const base = downloadRoot + 'v1.0.0/';
  const body = Buffer.from('fixture installer');
  const sha256 = createHash('sha256').update(body).digest('hex');
  const assets = ['Egent-1.0.0-x64.exe', 'Egent-Setup-1.0.0-x64.exe'].map((name) => ({
    name,
    size: body.length,
    sha256,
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
            ? Response.json({ version: '1.0.0', assets: files })
            : new Response(body);
        },
      }),
      files.length === 2 ? { code: 'ENOENT' } : /缺少可校验的 Windows x64 安装包/,
    );
    assert.deepEqual(calls, [
      base + 'update.json',
      ...(files.length === 2 ? [base + assets[1].name] : []),
    ]);
    assert.deepEqual(await fs.readdir(directory), []);
  }
});

test('only a missing manifest falls back to metadata for the requested release tag', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'egent-legacy-update-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const manifestUrl = downloadRoot + 'v1.0.0/update.json';
  const name = 'Egent-1.0.0-x64.exe';
  const asset = {
    name,
    browser_download_url: downloadRoot + 'v1.0.0/' + name,
    size: 1,
    digest: 'sha256:' + createHash('sha256').update('x').digest('hex'),
  };
  for (const [response, expected, calls] of [
    [
      new Response(null, { status: 404 }),
      { code: 'ENOENT' },
      [manifestUrl, tagMetadata, asset.browser_download_url],
    ],
    [new Response(null, { status: 403 }), /HTTP 403/, [manifestUrl]],
    [Response.json(null), /更新清单版本不符/, [manifestUrl]],
  ]) {
    const requestedUrls = [];
    await assert.rejects(
      installUpdate({
        root: directory,
        data: directory,
        target: {
          kind: 'portable',
          executable: path.join(directory, 'Egent.exe'),
          pid: process.pid,
        },
        current: '0.9.0',
        requested: '1.0.0',
        signal: new AbortController().signal,
        progress() {},
        async fetch(url) {
          requestedUrls.push(url);
          if (url === manifestUrl) return response;
          if (url === tagMetadata) return Response.json({ tag_name: 'v1.0.0', assets: [asset] });
          assert.equal(url, asset.browser_download_url);
          return new Response('x');
        },
      }),
      expected,
    );
    assert.deepEqual(requestedUrls, calls);
    assert.deepEqual(await fs.readdir(directory), []);
  }
});
