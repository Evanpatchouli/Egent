import valid from 'semver/functions/valid.js';
import gt from 'semver/functions/gt.js';
import prerelease from 'semver/functions/prerelease.js';
import { EGENT_VERSION, type UpdateCheckResult } from '@egent/shared';
import { recordUpdate } from './notifications.js';

const releases = 'https://github.com/Evanpatchouli/Egent/releases';
const releaseUrl = releases + '/latest';
const interval = 5 * 60 * 1000;

/** One backend-owned checker continues while the renderer is hidden. */
export class UpdateChecker {
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<UpdateCheckResult>;
  private controller = new AbortController();
  constructor(
    private get: typeof fetch = fetch,
    private current = EGENT_VERSION,
  ) {}

  start() {
    if (this.timer) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), interval);
  }

  async stop() {
    clearInterval(this.timer);
    this.controller.abort();
    await this.active;
  }

  check(): Promise<UpdateCheckResult> {
    if (this.active) return this.active;
    this.active = this.run().finally(() => {
      this.active = undefined;
    });
    return this.active;
  }

  private async run(): Promise<UpdateCheckResult> {
    const timeout = AbortSignal.timeout(15000);
    try {
      const response = await this.get(releaseUrl, {
        method: 'HEAD',
        signal: AbortSignal.any([this.controller.signal, timeout]),
        redirect: 'manual',
      });
      if (response.status === 404) return { status: 'empty' };
      if (![301, 302, 303, 307, 308].includes(response.status))
        throw new Error('GitHub 返回 HTTP ' + response.status + '，请稍后重试。');
      const location = response.headers.get('location');
      const target = location ? URL.parse(location, releaseUrl) : null;
      if (target?.href === releases) return { status: 'empty' };
      const latest = valid(target?.pathname.split('/').at(-1) ?? '');
      if (!latest || target?.href !== releases + '/tag/v' + latest)
        throw new Error('GitHub 返回的发行版地址缺少有效版本号。');
      if (prerelease(latest) || !gt(latest, this.current)) return { status: 'current' };
      if (this.controller.signal.aborted) return { status: 'error', message: '检查已取消。' };
      await recordUpdate(latest);
      return { status: 'available', version: latest };
    } catch (error) {
      return {
        status: 'error',
        message: timeout.aborted
          ? '连接 GitHub 超时，请重试。'
          : error instanceof TypeError
            ? '无法连接 GitHub，请检查网络后重试。'
            : error instanceof Error
              ? error.message
              : '检查更新失败，请重试。',
      };
    }
  }
}
