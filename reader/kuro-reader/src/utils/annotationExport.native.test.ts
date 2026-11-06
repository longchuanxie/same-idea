import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TOAST_EVENT, type ToastPayload } from '@/utils/toast';

const writeFileMock = vi.fn();

vi.mock('@capacitor/filesystem', () => ({
  Filesystem: { writeFile: (...args: unknown[]) => writeFileMock(...args) },
  Directory: { Documents: 'DOCUMENTS' },
  Encoding: { UTF8: 'utf8' },
}));

vi.mock('@/utils/capacitor', () => ({ isNativePlatform: () => true }));

import { downloadTextFile } from './annotationExport';

/** 收集窗口上派发的 toast 消息 */
function collectToasts(): { messages: string[]; dispose: () => void } {
  const messages: string[] = [];
  const listener = (e: Event) => messages.push((e as CustomEvent<ToastPayload>).detail.message);
  window.addEventListener(TOAST_EVENT, listener);
  return { messages, dispose: () => window.removeEventListener(TOAST_EVENT, listener) };
}

describe('downloadTextFile 原生通道（Android WebView 不支持 blob 下载）', () => {
  beforeEach(() => {
    writeFileMock.mockReset();
  });

  it('写公共 Documents 目录且显式 UTF-8（缺省会被当 base64 解码成毒文件）', async () => {
    writeFileMock.mockResolvedValue({ uri: 'file:///Documents/a.md' });
    const { messages, dispose } = collectToasts();
    try {
      await downloadTextFile('批注-a.md', '内容', 'text/markdown');
      expect(writeFileMock).toHaveBeenCalledWith({
        path: '批注-a.md',
        data: '内容',
        directory: 'DOCUMENTS',
        encoding: 'utf8',
      });
      expect(messages.some((m) => m.includes('Documents') && m.includes('批注-a.md'))).toBe(true);
    } finally {
      dispose();
    }
  });

  it('落盘失败 toast 带原因，不向调用方抛错', async () => {
    writeFileMock.mockRejectedValue(new Error('disk full'));
    const { messages, dispose } = collectToasts();
    try {
      await expect(downloadTextFile('a.md', '内容')).resolves.toBeUndefined();
      expect(messages.some((m) => m.includes('导出失败') && m.includes('disk full'))).toBe(true);
    } finally {
      dispose();
    }
  });
});
