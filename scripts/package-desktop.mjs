import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { portableExe, setupExe, unpackedExe, version } from './release-paths.mjs';

const require = createRequire(import.meta.url);
const output = path.resolve(process.argv[2] ?? path.dirname(portableExe));
const artifact = (file) => path.join(output, path.basename(file));
const unpacked = path.join(output, path.basename(path.dirname(unpackedExe)));
const options = { windowsHide: true, stdio: 'inherit' };

async function describeArtifact(file) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { name: path.basename(file), size, sha256: hash.digest('hex') };
}

execFileSync(
  process.execPath,
  [
    require.resolve('electron-builder/cli.js'),
    '--config',
    'electron-builder.yml',
    '--win',
    '--x64',
    '--publish',
    'never',
    '-c.directories.output=' + output,
  ],
  options,
);

await mkdir(output, { recursive: true });
const staging = await mkdtemp(path.join(output, '.portable-'));
try {
  const archive = path.join(staging, 'runtime.zip');
  execFileSync(
    path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
        '[IO.Compression.ZipFile]::CreateFromDirectory($env:EGENT_PACKAGE_RUNTIME, ' +
        '$env:EGENT_PACKAGE_ZIP, [IO.Compression.CompressionLevel]::Optimal, $false)',
    ],
    {
      ...options,
      env: { ...process.env, EGENT_PACKAGE_RUNTIME: unpacked, EGENT_PACKAGE_ZIP: archive },
    },
  );
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  const metadata = path.join(staging, 'PortableMetadata.cs');
  await writeFile(
    metadata,
    'using System.Reflection;\n' +
      '[assembly: AssemblyTitle("Egent Portable")]\n' +
      '[assembly: AssemblyProduct("Egent")]\n' +
      `[assembly: AssemblyFileVersion("${version}")]\n` +
      `[assembly: AssemblyInformationalVersion("${version}")]\n` +
      `internal static class PortableMetadata { internal const string Payload = "${hash.digest('hex')}"; }\n`,
  );
  const temporaryExe = path.join(staging, path.basename(portableExe));
  execFileSync(
    path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    [
      '/nologo',
      '/codepage:65001',
      '/target:winexe',
      '/platform:x64',
      '/optimize+',
      '/reference:System.IO.Compression.dll',
      '/reference:System.IO.Compression.FileSystem.dll',
      '/reference:System.Windows.Forms.dll',
      '/win32icon:' + path.resolve('apps/desktop/assets/icon.ico'),
      '/resource:' + archive + ',egent-runtime.zip',
      '/out:' + temporaryExe,
      metadata,
      path.resolve('apps/desktop/PortableLauncher.cs'),
    ],
    options,
  );
  execFileSync(
    process.execPath,
    [
      'scripts/verify-icons.mjs',
      path.join(unpacked, path.basename(unpackedExe)),
      temporaryExe,
      artifact(setupExe),
    ],
    options,
  );
  const assets = await Promise.all([
    describeArtifact(temporaryExe),
    describeArtifact(artifact(setupExe)),
  ]);
  const manifest = path.join(staging, 'update.json');
  await writeFile(manifest, JSON.stringify({ version, assets }, null, 2) + '\n');
  await rename(temporaryExe, artifact(portableExe));
  await rename(manifest, path.join(output, 'update.json'));
} finally {
  await rm(staging, { recursive: true, force: true });
}
