import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
process.env.EGENT_DATA_DIR = await mkdtemp(root + '.tmp/update-checker-');
const { initializeDatabase, prisma } = await import('@egent/database');
await initializeDatabase();
const { UpdateChecker } = await import('../src/device/updates.js');
const releaseRoot = 'https://github.com/Evanpatchouli/Egent/releases';
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

try {
  await test('the notification migration preserves data from an existing device database', async () => {
    await prisma.peer.create({
      data: {
        deviceId: 'a'.repeat(64),
        publicKey: 'existing-key',
        nickname: 'existing',
        address: 'http://127.0.0.1:43127',
      },
    });
    await prisma.$executeRawUnsafe('DROP TABLE NotificationDelivery');
    await prisma.$executeRawUnsafe('DROP TABLE Notification');
    await prisma.$executeRawUnsafe('DELETE FROM _EgentSchema WHERE version = 7');
    await initializeDatabase();
    assert.equal(
      (await prisma.peer.findUniqueOrThrow({ where: { deviceId: 'a'.repeat(64) } })).nickname,
      'existing',
    );
    assert.equal(await prisma.notification.count(), 0);
  });

  await test('startup and five-minute checks deduplicate a release without resetting read state', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    let calls = 0;
    const fetchRelease: typeof fetch = async (url, options) => {
      calls++;
      assert.equal(url, releaseRoot + '/latest');
      assert.equal(options?.method, 'HEAD');
      assert.equal(options?.redirect, 'manual');
      return redirect(releaseRoot + '/tag/v1.2.3');
    };
    const checker = new UpdateChecker(fetchRelease, '1.2.0');
    checker.start();
    assert.deepEqual(await checker.check(), { status: 'available', version: '1.2.3' });
    assert.equal(calls, 1);
    const notification = await prisma.notification.findUniqueOrThrow({
      where: { updateVersion: '1.2.3' },
    });
    await prisma.notification.update({ where: { id: notification.id }, data: { read: true } });
    t.mock.timers.tick(299999);
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    assert.deepEqual(await checker.check(), { status: 'available', version: '1.2.3' });
    assert.equal(calls, 2);
    assert.equal(await prisma.notification.count(), 1);
    assert.equal(
      (await prisma.notification.findUniqueOrThrow({ where: { id: notification.id } })).read,
      true,
    );
    await checker.stop();
  });

  await test('only a stable newer tag in the Egent repository can create a notice', async () => {
    const cases = [
      [new Response(null, { status: 404 }), 'empty'],
      [redirect('/Evanpatchouli/Egent/releases'), 'empty'],
      [redirect(releaseRoot + '/tag/v2.0.0-rc.1'), 'current'],
      [redirect(releaseRoot + '/tag/v1.0.0'), 'current'],
      [redirect(releaseRoot + '/tag/wrong'), 'error'],
      [redirect('https://github.com/other/Egent/releases/tag/v2.0.0'), 'error'],
      [redirect('https://example.com/Evanpatchouli/Egent/releases/tag/v2.0.0'), 'error'],
      [new Response(null, { status: 302 }), 'error'],
      [new Response(null, { status: 429 }), 'error'],
      [new Response(null, { status: 500 }), 'error'],
    ] as const;
    for (const [response, status] of cases) {
      const checker = new UpdateChecker(async () => response, '1.2.0');
      assert.equal((await checker.check()).status, status);
      await checker.stop();
    }
    assert.equal(await prisma.notification.count(), 1);
  });
} finally {
  await prisma.$disconnect();
}
