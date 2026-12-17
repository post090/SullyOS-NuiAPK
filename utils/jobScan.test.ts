// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {readJobDocument, updateJobPage, type JobDocument} from './jobDocument';
import {scanJobPages} from './jobScan';
import {resolveVisionApiEndpoint} from './visionApi';

const mock = vi.hoisted(() => ({
    load: vi.fn(), request: vi.fn(), config: vi.fn(), plans: vi.fn(), character: vi.fn(),
}));
vi.mock('pdfjs-dist', () => ({getDocument: mock.load, GlobalWorkerOptions: {}}));
vi.mock('./db', () => ({DB: {getJobPlans: mock.plans, getCharacter: mock.character}}));
vi.mock('./apiSlots', async load => ({...await load<typeof import('./apiSlots')>(), readStoredMainApi: mock.config}));
vi.mock('./safeApi', async load => ({...await load<typeof import('./safeApi')>(), safeFetchJson: mock.request}));

const visionApi = {enabled:true, baseUrl:'https://example.invalid/v1', model:'vision', apiKey:'mock'};
const file = () => Object.assign(new File(['原始文件'], '资料.pdf'), {arrayBuffer: async () => new ArrayBuffer(4)});
const reply = (content: string, finish_reason = 'stop') => ({choices:[{message:{content}, finish_reason}]});
const cleanup = vi.fn();
const destroy = vi.fn();
const rendered: number[] = [];
let access: {enabled:boolean; collect:boolean; revision:number};
let doc: JobDocument;
let input: File;
const run = (single?: number, controller = new AbortController()) => scanJobPages({
    file:input, document:doc, plan:'main', role:'c', onChange: next => {doc=next;},
}, resolveVisionApiEndpoint(visionApi)!, controller.signal, () => {}, single);

beforeEach(async () => {
    vi.resetAllMocks();
    rendered.length = 0;
    access = {enabled:true, collect:true, revision:1};
    mock.plans.mockResolvedValue({active:'main', entries:[{id:'main', roles:{c:access}}]});
    mock.character.mockResolvedValue({jobHuntEnabled:true});
    mock.config.mockReturnValue({visionApi});
    mock.request.mockResolvedValue(reply('识别文字'));
    mock.load.mockImplementation(() => ({
        destroy, promise:Promise.resolve({
            destroy, numPages:4,
            getPage: async (n:number) => ({
                cleanup,
                getTextContent: async () => {
                    if (n === 3) throw new Error('损坏');
                    return {items:[{str:n === 1 ? '本地原文' : ''}]};
                },
                getViewport: () => ({width:100,height:120}),
                render: () => {rendered.push(n); return {promise:Promise.resolve()};},
            }),
        }),
    }));
    vi.spyOn(HTMLCanvasElement.prototype as Pick<HTMLCanvasElement,'toDataURL'> & {
        getContext(id:'2d'):CanvasRenderingContext2D|null;
    },'getContext').mockReturnValue({} as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,AA==');
    input = file();
    doc = await readJobDocument(input,true);
});
afterEach(() => {vi.restoreAllMocks();});

it('混排 PDF 保留原页码和失败来源，同名文件独立，补录、跳过与识图互不覆盖', async () => {
    const other = await readJobDocument(file(),true);
    expect(other.documentId).not.toBe(doc.documentId);
    expect(doc.emptyPages).toEqual([2,3,4]);
    expect(doc.failedPages).toEqual([3]);
    const id = doc.documentId;
    doc = updateJobPage(doc,3,{status:'manual',text:'手动文字'});
    doc = updateJobPage(doc,4,{status:'skipped',text:''});
    expect(doc.emptyPages).toEqual([2]);
    expect(mock.request).not.toHaveBeenCalled();
    const full = '字'.repeat(4300)+'\n尾行';
    mock.request.mockResolvedValueOnce(reply(full));
    await run();
    expect(rendered).toEqual([2]);
    expect(doc.documentId).toBe(id);
    expect(doc.pages.map(p=>p.status)).toEqual(['read','recognized','manual','skipped']);
    expect(doc.pages[2].source).toBe('failed');
    expect(doc.rawText).toBe('【第 1 页】\n本地原文\n\n【第 2 页】\n'+full+'\n\n【第 3 页】\n手动文字');
    expect(doc.emptyPages).toBeUndefined();
    expect(other.emptyPages).toEqual([2,3,4]);
    const [url, options, retries] = mock.request.mock.calls[0];
    expect(url).toBe('https://example.invalid/v1/chat/completions');
    expect(retries).toBe(0);
    expect(options.body).not.toMatch(/原始文件|资料.pdf|本地原文|手动文字/);
    expect(JSON.parse(options.body).messages[0].content[1].image_url.url).toBe('data:image/png;base64,AA==');
    expect(cleanup).toHaveBeenCalledTimes(9);
    expect(destroy).toHaveBeenCalledTimes(3);
});

it('输出截断停止批量，继续只处理未尝试页，显式重试只发送该页', async () => {
    mock.request.mockResolvedValueOnce(reply('已读')).mockResolvedValueOnce(reply('半页','length'));
    await run();
    expect(doc.emptyPages).toEqual([3,4]);
    expect(doc.pages[2].issue).toContain('输出上限');
    expect(doc.rawText).not.toContain('半页');
    await run();
    expect(rendered).toEqual([2,3,4]);
    await run(3);
    expect(rendered).toEqual([2,3,4,3]);
    expect(doc.emptyPages).toBeUndefined();
});

it('用户中断已发出的请求后保留成功页，不继续发送', async () => {
    const controller = new AbortController();
    mock.request.mockResolvedValueOnce(reply('已读')).mockImplementationOnce(async () => {
        controller.abort();
        throw new DOMException('停止','AbortError');
    });
    await run(undefined,controller);
    expect(rendered).toEqual([2,3]);
    expect(doc.pages[1].text).toBe('已读');
    expect(doc.pages[2].issue).toContain('可能已计费');
    expect(doc.emptyPages).toEqual([3,4]);
    expect(destroy).toHaveBeenCalledTimes(2);
});

it('未开启独立识图、角色撤权、绘制期间委托变更均不发送', async () => {
    mock.config.mockReturnValueOnce({visionApi:{...visionApi,enabled:false}});
    await expect(run()).rejects.toThrow('独立识图');
    mock.character.mockResolvedValueOnce({jobHuntEnabled:false});
    await expect(run()).rejects.toThrow('授权');
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementationOnce(() => {
        access.revision++;
        return 'data:image/png;base64,AA==';
    });
    await expect(run()).rejects.toThrow('授权');
    expect(mock.request).not.toHaveBeenCalled();
});

it('识别中切换用户不回填旧结果，也不发送下一页', async () => {
    mock.request.mockImplementationOnce(async () => {
        localStorage.setItem('sully_active_user_space_v1','u_other');
        return reply('旧用户内容');
    });
    try {
        await expect(run()).rejects.toThrow('用户已切换');
        expect(doc.rawText).not.toContain('旧用户内容');
        expect(mock.request).toHaveBeenCalledTimes(1);
    } finally {
        localStorage.removeItem('sully_active_user_space_v1');
    }
});
