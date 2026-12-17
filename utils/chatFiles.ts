import type { VisionApiConfig } from '../types';
import { ensureAudioBlob, readAudioDuration } from './audioApi';
import { putImageBlob, putImageBlobDeduped } from './blobRef';
import { prepareChatImage } from './chatImageQuality';

type Item = { file: File; kind: 'image' | 'audio' };
type Current = () => boolean;
type Report = (index: number, error?: string) => void;
export interface DesktopFiles {
    reviewing: boolean;
    audioReady: boolean;
    send: (items: Item[], current: Current, settle: Report) => Promise<void>;
    jobs?: (files: File[], current: Current) => Promise<void>;
}

export async function storeChatAudio(file: File) {
    const blob = ensureAudioBlob(file);
    const [content, duration] = await Promise.all([putImageBlob(blob), readAudioDuration(blob)]);
    return {
        type: 'audio' as const, content,
        metadata: {
            fileName: file.name, mimeType: blob.type || 'audio/mpeg', fileSize: file.size,
            ...(duration ? { duration } : {}),
        },
    };
}

export async function storeChatImage(file: File, config?: VisionApiConfig, original?: boolean) {
    const blob = await prepareChatImage(file, config, original);
    const { token } = await putImageBlobDeduped(blob);
    return { type: 'image' as const, content: token };
}

type Stored = Awaited<ReturnType<typeof storeChatAudio | typeof storeChatImage>>;

export async function sendChatFiles(
    items: Item[], current: Current, settle: Report, config: VisionApiConfig | undefined,
    commit: (item: Stored, first: boolean) => Promise<void>,
) {
    const images: string[] = [];
    let count = 0;
    for (const [index, {file, kind}] of items.entries()) {
        if (!current()) break;
        try {
            const stored = kind === 'image' ? await storeChatImage(file, config) : await storeChatAudio(file);
            if (!current()) break;
            await commit(stored, count === 0);
            if (stored.type === 'image') images.push(stored.content);
            count++;
            settle(index);
        } catch (err) {
            settle(index, err instanceof Error && err.message ? err.message : '附件未能保存');
        }
    }
    return { images, count };
}
