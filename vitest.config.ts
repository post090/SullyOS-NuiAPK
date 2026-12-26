import { defineConfig } from 'vitest/config';
import { customAppSandboxPlugin } from './scripts/custom-app-sandbox-plugin';

import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [customAppSandboxPlugin()],
  resolve: {
    alias: {
      'cloudflare:workers': fileURLToPath(new URL('./test/stubs/cloudflare-workers.ts', import.meta.url)),
    },
  },
  test: {
    // These inline styles are part of the chat appearance compatibility contract.
    css: { include: [/ChatNoticeCompat\.css/, /chatInputIcon\.css/, /chat(?:Short|SideInset)\.css/, /chatLocationPin\.css/, /ChatCharacterProfile\.css/, /chat(?:Runtime|Preview)\.generated\.css/, /silver-halo(?:-spacing)?\.css/, /lavender-card-palette\.css/] },
    // Transform UI CSS modules and resolve the Worker runtime alias inside the OAuth library.
    server: { deps: { inline: ['animal-island-ui', '@cloudflare/workers-oauth-provider'] } },
    testTimeout: 120_000,
    environment: 'node',
    setupFiles: ['./test-setup.ts'],
    include: [
      'utils/**/*.test.ts',
      'utils/contractActivity.test.tsx',
      'utils/liveChatPreferences.test.tsx',
      'utils/androidRuntimeSettings.test.tsx',
      'utils/dialogueDrafts.test.tsx',
      'hooks/useCharacterRecord.test.tsx',
      'worker/**/*.test.{ts,mjs}',
      'components/events/christmas/window/**/*.test.ts',
      'components/events/christmas/fifth/**/*.test.ts',
      'scripts/**/*.test.ts',
      'native/windows/phone/**/*.test.ts',
      // 3D 小人模型与动作的检查，命名沿用美术目录的 -qa
      'art/**/*-qa.ts',
    ],
    // 需要 DOM 的测试在文件头指定 jsdom
    exclude: ['node_modules', '**/node_modules/**', '.worktrees', 'dist'],
  },
});
