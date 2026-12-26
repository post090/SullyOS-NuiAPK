// 群聊「密钥留空也能用」的接线守卫（源码级，同 chatOutputLimit.wiring.test.ts 的做法）。
// 设置页写着「本地免密模型可留空」，轮流模式一直是不看密钥的；导演模式和话题盒整理也只看地址和模型填没填。
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../../apps/GroupChat.tsx', import.meta.url)), 'utf8');

describe('群聊不因为密钥留空拦下请求', () => {
  it('没有按密钥是否为空的拦截，改用地址和模型是否填好的判断', () => {
    expect(source).not.toMatch(/!\s*\w+\.apiKey\b/);
    // 导演模式看解析后的全局主 API，话题盒看解析后的总结 API
    expect(source).toContain('!isRunnableLlmApi(mainApi)');
    expect(source).toContain('const runnable = isRunnableLlmApi(summaryApi);');
    expect(source).toContain('if (!runnable) throw new Error');
    const member = source.slice(source.indexOf('const triggerRoundRobin'), source.indexOf('const triggerGroupAI'));
    const resolved = member.indexOf('resolveDialogueApi(apiConfig, member)');
    const checked = member.indexOf('!isRunnableLlmApi(dialogueApi)');
    expect(resolved).toBeGreaterThan(0);
    expect(checked).toBeGreaterThan(resolved);
    expect(checked).toBeLessThan(member.indexOf('await buildMemberBlock'));
    expect(member).toContain("throw new GroupConfigError('缺少接口地址或模型')");
  });

  it('轮询编排使用全局主 API，草稿和点名复用成员 API', () => {
    const round = source.slice(source.indexOf('const triggerRoundRobin'), source.indexOf('const triggerGroupAI'));
    expect(round).toContain('const mainApi = resolveGlobalMainApi(apiConfig)');
    expect(round).toContain('!isRunnableLlmApi(mainApi)');
    expect(round).toContain('safeFetchJson(`${mainApi.baseUrl');
    expect(round).toContain('url: `${ctx.dialogueApi.baseUrl');
    expect(round.match(/await requestMember\(ctx,/g)).toHaveLength(2);
    expect(round).toContain('callbacks.filter(cb => contexts.has(cb.charId))');
  });

  it('密钥留空时请求头里放占位值，导演、轮询成员、轮询编排、话题盒四处一致', () => {
    expect(source).not.toMatch(/Bearer \$\{[\w.]+\.apiKey\}/);
    expect(source.match(/Bearer \$\{(?:mainApi|ctx\.dialogueApi|summaryApi)\.apiKey \|\| 'sk-none'\}/g)?.length).toBe(4);
  });
});
