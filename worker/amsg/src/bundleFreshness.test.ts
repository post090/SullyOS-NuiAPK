// 用户的 Worker 自动更新只认提交进仓库的 worker.bundle.js。改了 worker 代码、按规矩升了
// AMSG_BUNDLE_VERSION，却忘了跑 `pnpm run build:workers`，线上就永远拿不到这次改动，
// 前端还会一直认为「有新版可更」。这里核对一下打包产物里的版本号，把这种漏打包拦在提交前。
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { build, type BuildOptions } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { workerBundleOptions, workerBundleBanner } from '../../../scripts/worker-bundle-options.mjs';
import { AMSG_BUNDLE_VERSION } from '../../../utils/amsgBundleVersion';

const bundle = readFileSync(new URL('../worker.bundle.js', import.meta.url), 'utf8');

it('提交的 worker.bundle.js 和源码版本号一致（改了 worker 要重新打包）', () => {
  const bundled = bundle.match(/var AMSG_BUNDLE_VERSION = "([^"]+)";/)?.[1];
  expect(bundled, '版本号对不上就跑 pnpm run build:workers，再把 worker/amsg/worker.bundle.js 一起提交').toBe(AMSG_BUNDLE_VERSION);
});

function checkStartup(code: string) {
  const runtime = 'export class DurableObject {} export class WorkerEntrypoint {}';
  const runtimeUrl = 'data:text/javascript;base64,' + Buffer.from(runtime).toString('base64');
  const source = code.replaceAll('"cloudflare:workers"', JSON.stringify(runtimeUrl));
  const result = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: `delete globalThis.process;
globalThis.fetch = () => { throw new Error('Worker 初始化不应联网'); };
${source}`,
    encoding: 'utf8',
    timeout: 5000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
}

it('成品包在没有 Node process、Vite 和浏览器的环境启动，模块初始化不发请求', () => {
  checkStartup(bundle);
});

it('从工作区源码按实际选项构建并启动，不依赖设备模块', async () => {
  const { outputFiles } = await build({
    ...workerBundleOptions as BuildOptions,
    banner: workerBundleBanner,
    entryPoints: [fileURLToPath(new URL('./index.ts', import.meta.url))],
    write: false,
  });
  const code = outputFiles[0].text;
  expect(code).not.toMatch(/^\/\/ (utils\/(db|amsgInstantChat)\.ts|node_modules\/.*\/react\/index\.js)$/m);
  checkStartup(code);
}, 15_000);

it('主动消息不打包前端数据库和 React', () => {
  const clientModules = [...bundle.matchAll(/^\/\/ (utils\/db\.ts|node_modules\/.*\/react\/index\.js)$/gm)];
  expect(clientModules.map(match => match[1])).toEqual([]);
});
