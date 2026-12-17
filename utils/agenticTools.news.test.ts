import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchAgenticTool, runReadNews, type AgenticToolCtx } from './agenticTools';
import type { UserProfile } from '../types';

const { snapshot, article, video } = vi.hoisted(() => ({
  snapshot: vi.fn(), article: vi.fn(), video: vi.fn(),
}));
vi.mock('./db', () => ({ DB: { getLatestHotNewsSnapshot: snapshot } }));
vi.mock('./webpageExtractor', () => ({ extractWebpageContent: article }));
vi.mock('./videoParser', () => ({
  isVideoShareUrl: (url: string) => url.endsWith('/video'), parseVideoShareUrl: video,
}));

const ctx: AgenticToolCtx = { char: { name: '测试', memories: [] }, userProfile: { name: '用户' } as UserProfile };
const title = '花展';

describe('本机热点与后台工具边界', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('按快照原址读全文，保留标题、来源和正文上限', async () => {
    const url = 'https://news.test/flower';
    snapshot.mockResolvedValue({ items: [{ title: '周末花展', source: '新闻', url }] });
    article.mockResolvedValue({ title, content: '花'.repeat(6010) });
    const result = await runReadNews({ title }, ctx);
    expect(article).toHaveBeenCalledWith(url);
    expect(result).toMatchObject({ ok: true, matchedTitle: '周末花展', source: '新闻', contentText: '花'.repeat(6000) });
    expect(video).not.toHaveBeenCalled();
  });

  it('未生成热点时不访问网页', async () => {
    snapshot.mockResolvedValue(null);
    expect(await runReadNews({ title }, ctx)).toEqual({ ok: false, reason: 'no_snapshot', title });
    expect(article).not.toHaveBeenCalled();
    expect(video).not.toHaveBeenCalled();
  });

  it('视频有简介时不重复抓网页', async () => {
    const url = 'https://news.test/video';
    snapshot.mockResolvedValue({ items: [{ title, url }] });
    video.mockResolvedValue({ title, content: '现场片段' });
    expect(await runReadNews({ title }, ctx)).toMatchObject({ ok: true, isVideo: true, contentText: '现场片段' });
    expect(video).toHaveBeenCalledWith(url);
    expect(article).not.toHaveBeenCalled();
  });

  it('云端工具分发不读取本机快照，已有记忆工具仍可用', async () => {
    await expect(dispatchAgenticTool('read_news', { title }, ctx)).rejects.toThrow('Unknown agentic tool');
    expect(snapshot).not.toHaveBeenCalled();
    const disabled = { ...ctx, char: { ...ctx.char, monthlyRecallEnabled: false } };
    expect(await dispatchAgenticTool('recall', { year: '2026', month: '06' }, disabled)).toMatchObject({ ok: false, reason: 'disabled' });
  });
});
