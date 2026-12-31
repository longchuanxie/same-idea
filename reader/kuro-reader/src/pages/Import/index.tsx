import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';

import { Capacitor } from '@capacitor/core';
import { useLocation, useNavigate } from 'react-router-dom';

import { ReplaceConfirmDialog } from '@/components/molecules/ReplaceConfirmDialog';
import { APP_CONFIG, MAX_FILE_SIZE_MB } from '@/constants/config';
import { COPY } from '@/constants/copy';
import { ROUTES, bookDetailPath, customCloudPath, readerPathForBook, subLibraryPath } from '@/constants/routes';
import { t } from "@/i18n";
import { FilePicker } from '@/plugins/FilePickerPlugin';
import { type ImportOptions, useLibraryStore } from '@/stores/useLibraryStore';
import type { ImportBookType } from '@/types';
import { sanitizeFileName } from '@/utils/annotationExport';
import { isNativePlatform } from '@/utils/capacitor';
import { extractArchiveChapterInfo } from '@/utils/comicChapterSplit';
import { extractTitleFromFileName } from '@/utils/extractTitle';
import { isArchiveFile } from '@/utils/fileType';
import { toast } from '@/utils/toast';
const SUPPORTED_EXTENSIONS = APP_CONFIG.supportedFormats;
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.img'];
function getFileExtension(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot >= 0 ? name.substring(dot).toLowerCase() : '';
}
function isSupportedFile(name: string): boolean {
    return (SUPPORTED_EXTENSIONS as readonly string[]).includes(getFileExtension(name));
}
function isImageFile(name: string): boolean {
    return IMAGE_EXTENSIONS.includes(getFileExtension(name));
}
async function pathToFile(path: string, name: string, mimeType: string): Promise<File> {
    let accessiblePath = path;
    if (isNativePlatform() && (path.startsWith('/') || path.startsWith('file://'))) {
        accessiblePath = Capacitor.convertFileSrc(path);
    }
    const response = await fetch(accessiblePath);
    // 404 等错误响应的 body 为空，不校验会静默产出 0 字节 File 并进入解析
    if (!response.ok) {
        throw new Error(`读取文件失败: HTTP ${response.status}`);
    }
    const blob = await response.blob();
    return new File([blob], name, { type: mimeType });
}
export const ImportPage: React.FC = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const fileInputRef = useRef<HTMLInputElement>(null);
    const folderInputRef = useRef<HTMLInputElement>(null);
    const { books, loadBooks, importFile, importFolder, importArchivesAsBook, importArchivesAsSubLibrary, isImporting, importProgress, error, importWarning, pendingReplace, resolvePendingReplace, batchImportTotal, batchImportCurrent, batchImportCurrentFile, } = useLibraryStore();
    // 部分成功警示：整体导入成功但个别文件被跳过/解析失败时汇总告知（store 每次导入开始时复位）
    useEffect(() => {
        if (importWarning)
            toast(importWarning);
    }, [importWarning]);
    // 冷启动直达导入页时书单未加载：importFile 的同标题去重/替换拦截读 store.books，
    // 空列表会让同名剪报绕过替换确认直接入藏，挂载即补载
    useEffect(() => {
        loadBooks();
    }, [loadBooks]);
    // 特藏室目标模式：从特藏室页「导入」进入（路由 state 携带目标），新书直接归入该特藏室
    const importTarget = (location.state ?? {}) as {
        targetSubLibraryId?: string;
        targetSubLibraryName?: string;
    };
    const targetSubLibraryId = importTarget.targetSubLibraryId;
    const targetSubLibraryName = importTarget.targetSubLibraryName ?? '';
    // 本次导入的书籍类型声明：auto=按内容识别；comic/text=用户明确指定（PDF 等可两读格式由此决定走漫画还是文档管线）
    const [importBookType, setImportBookType] = useState<ImportBookType>('auto');
    const importOpts = useMemo<ImportOptions | undefined>(() => {
        const opts: ImportOptions = {};
        if (targetSubLibraryId)
            opts.subLibraryId = targetSubLibraryId;
        if (importBookType !== 'auto')
            opts.declaredType = importBookType;
        return Object.keys(opts).length > 0 ? opts : undefined;
    }, [targetSubLibraryId, importBookType]);
    const [importResult, setImportResult] = useState<{
        type: 'book' | 'sublibrary';
        title: string;
        id: string;
        count?: number;
    } | null>(null);
    // 剪报台：粘贴的文章（标题 + 正文）包装成 Markdown 文件走文本书管线
    const [clipTitle, setClipTitle] = useState('');
    const [clipContent, setClipContent] = useState('');
    const [isClipping, setIsClipping] = useState(false);
    const handleClipImport = async () => {
        const title = clipTitle.trim();
        const content = clipContent.trim();
        if (!title || !content) {
            toast(COPY.clip.emptyToast);
            return;
        }
        setIsClipping(true);
        setImportResult(null);
        try {
            // 正文前置一级标题：textParser 的标题提取按内容走，标题兜底由它处理
            const file = new File([`# ${title}\n\n${content}`], `${sanitizeFileName(title)}.md`, {
                type: 'text/markdown',
            });
            const book = await importFile(file, importOpts);
            if (book) {
                setImportResult({ type: 'book', title: book.title, id: book.id });
                setClipTitle('');
                setClipContent('');
                toast(t('《{{book}}》已入藏', { book: book.title }));
            }
            else if (useLibraryStore.getState().pendingReplace) {
                // 同书换新文件：替换确认弹窗已开，等用户裁定后由弹窗收口，不算失败
            }
            else {
                toast(COPY.clip.failedToast);
            }
        }
        catch {
            toast(COPY.clip.failedToast);
        }
        finally {
            setIsClipping(false);
        }
    };
    /** 替换确认弹窗裁定收口：成功给出可见反馈（挂起不算失败，弹窗本身就是进行态） */
    const handleResolveReplace = async (decision: 'replace' | 'keep-both' | 'cancel') => {
        const book = await resolvePendingReplace(decision);
        if (book) {
            toast(decision === 'replace' ? t('《{{book}}》已更新到新文件内容', { book: book.title }) : t('《{{book}}》已另藏一本', { book: book.title }));
        }
    };
    /** 散文件多选批量导入：全压缩包走合并/特藏室，其余逐本入藏（撞书计跳过不弹窗），末尾汇总播报 */
    const importLooseFiles = useCallback(async (picked: File[]) => {
        const files = picked.filter((f) => isSupportedFile(f.name) && f.size <= APP_CONFIG.maxFileSize);
        if (files.length === 0) {
            toast(COPY.importRejected.pickNoValidFiles);
            return;
        }
        const archives = files.filter((f) => isArchiveFile(f.name));
        const looseBooks = files.filter((f) => !isArchiveFile(f.name));

        // 全是压缩包（≥2）：章节命名 → 合并为一本书多章；否则一包一书进特藏室
        if (looseBooks.length === 0 && archives.length >= 2) {
            const mergeable = archives.every((f) => extractArchiveChapterInfo(f.name) !== null);
            if (mergeable) {
                const book = await importArchivesAsBook(archives, extractTitleFromFileName(archives[0].name), importOpts);
                if (book) setImportResult({ type: 'book', title: book.title, id: book.id });
                return;
            }
            const subLibrary = await importArchivesAsSubLibrary(archives, t('多选导入'), importOpts);
            if (subLibrary) {
                setImportResult({ type: 'sublibrary', title: subLibrary.name, id: subLibrary.id, count: subLibrary.bookIds.length });
            }
            return;
        }

        // 混合或纯书类：逐本入藏（onCollision: skip 撞书静默跳过，弹窗会打断批次）
        let imported = 0;
        const skipped: string[] = [];
        const failed: string[] = [];
        for (const file of files) {
            const book = await importFile(file, { ...(importOpts ?? {}), onCollision: 'skip' });
            if (book) {
                imported++;
                setImportResult({ type: 'book', title: book.title, id: book.id });
            } else {
                const storeError = useLibraryStore.getState().error ?? '';
                if (storeError.includes('已存在')) skipped.push(file.name);
                else failed.push(file.name);
            }
        }
        toast(t('已入藏 {{imported}} 本，跳过已有 {{skipped}} 本，失败 {{failed}} 本', {
            imported,
            skipped: skipped.length,
            failed: failed.length,
        }));
    }, [importFile, importArchivesAsBook, importArchivesAsSubLibrary, importOpts]);
    const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files || files.length === 0)
            return;
        setImportResult(null);
        if (files.length === 1) {
            const file = files[0];
            if (file.size > APP_CONFIG.maxFileSize) {
                toast(COPY.importRejected.oversize(file.name, MAX_FILE_SIZE_MB));
                return;
            }
            const ext = getFileExtension(file.name);
            if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) {
                toast(COPY.importRejected.unsupported(file.name));
                return;
            }
            const book = await importFile(file, importOpts);
            if (book)
                setImportResult({ type: 'book', title: book.title, id: book.id });
        }
        else {
            const imageFiles = Array.from(files).filter((f) => isImageFile(f.name));
            if (imageFiles.length === 0) {
                // 散文件多选（书/压缩包混合）：逐本/整批入藏
                await importLooseFiles(Array.from(files));
            } else {
                const folderName = imageFiles[0].webkitRelativePath?.split('/')[0] || t('未命名文件夹');
                const book = await importFolder(imageFiles, folderName, importOpts);
                if (book)
                    setImportResult({ type: 'book', title: book.title, id: book.id });
            }
        }
        if (fileInputRef.current)
            fileInputRef.current.value = '';
    };
    const handleFolderSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files || files.length === 0)
            return;
        setImportResult(null);
        const allFiles = Array.from(files);
        const bookFiles = allFiles.filter((f) => isSupportedFile(f.name));
        const imageFiles = allFiles.filter((f) => isImageFile(f.name));
        const folderName = allFiles[0]?.webkitRelativePath?.split('/')[0] || t('未命名文件夹');
        if (bookFiles.length > 0 && bookFiles.length >= imageFiles.length) {
            const validArchives = bookFiles.filter((f) => f.size <= APP_CONFIG.maxFileSize);
            if (validArchives.length === 0) {
                const oversize = bookFiles[0];
                toast(COPY.importRejected.oversize(oversize.name, MAX_FILE_SIZE_MB));
                return;
            }
            // 文件名全部命中章节模式（第01话.cbz…）→ 合并为一本书多章
            const mergeable = validArchives.length >= 2 &&
                validArchives.every((f) => extractArchiveChapterInfo(f.name) !== null);
            if (mergeable) {
                const book = await importArchivesAsBook(validArchives, folderName, importOpts);
                if (book)
                    setImportResult({ type: 'book', title: book.title, id: book.id });
                return;
            }
            const subLibrary = await importArchivesAsSubLibrary(validArchives, folderName, importOpts);
            if (subLibrary) {
                setImportResult({
                    type: 'sublibrary',
                    title: subLibrary.name,
                    id: subLibrary.id,
                    count: subLibrary.bookIds.length,
                });
            }
        }
        else {
            if (imageFiles.length === 0) {
                toast(COPY.importRejected.folderNoValidFiles);
                return;
            }
            const book = await importFolder(imageFiles, folderName, importOpts);
            if (book)
                setImportResult({ type: 'book', title: book.title, id: book.id });
        }
        if (folderInputRef.current)
            folderInputRef.current.value = '';
    };
    const handleNativeFilePick = useCallback(async () => {
        if (!isNativePlatform()) {
            fileInputRef.current?.click();
            return;
        }
        try {
            setImportResult(null);
            const result = await FilePicker.pickFiles({
                // 多选已放开（原生插件 EXTRA_ALLOW_MULTIPLE 一直支持）：一次圈定多本书/多话漫画
                multiple: true,
                mimeTypes: [
                    'application/zip',
                    'application/x-zip-compressed',
                    // 现代 Android 为漫画包分配的标准 MIME，缺失会导致文件在选择器中被禁用
                    'application/vnd.comicbook+zip',
                    'application/x-cbz',
                    'application/x-rar-compressed',
                    'application/vnd.rar',
                    'application/vnd.comicbook-rar',
                    'application/x-cbr',
                    'application/pdf',
                    'text/plain',
                    'text/markdown',
                    'text/x-markdown',
                    'application/epub+zip',
                    // FB2/fbz 标准 MIME：缺失会在选择器中被禁用（.fb2 的真机映射待验证，octet-stream 兜底按 accept 判例故意不写）
                    'application/x-fictionbook+xml',
                    'application/x-zip-compressed-fb2',
                    // DOCX 标准 MIME：缺失会在选择器中被禁用（octet-stream 兜底按 accept 判例故意不写）
                    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                    // mobi 家族标准 MIME：缺失会在选择器中被禁用（azw/azw3/prc 的真机映射待验证，octet-stream 兜底按 accept 判例故意不写）
                    'application/x-mobipocket-ebook',
                ],
            });
            if (result.files.length === 0)
                return;
            if (result.files.length > 1) {
                const fileResults = await Promise.allSettled(result.files.map((f) => pathToFile(f.path, f.name, f.mimeType)));
                const allFiles = fileResults
                    .filter((r): r is PromiseFulfilledResult<File> => r.status === 'fulfilled')
                    .map((r) => r.value);
                if (allFiles.length === 0) {
                    toast(t('读取所选文件失败，请重试或换个位置'));
                    return;
                }
                if (fileResults.some((r) => r.status === 'rejected')) {
                    toast(t('有 {{arg1}} 个文件读取失败，已跳过', { arg1: fileResults.length - allFiles.length }));
                }
                await importLooseFiles(allFiles);
                return;
            }
            const pickedFile = result.files[0];
            let file: File;
            try {
                file = await pathToFile(pickedFile.path, pickedFile.name, pickedFile.mimeType);
            }
            catch {
                // 与用户取消分开：选完文件却读不出来（权限/过期 URI）是断点，必须让用户知道
                toast(t('读取所选文件失败：{{pickedFile}}', { pickedFile: pickedFile.name }));
                return;
            }
            if (file.size > APP_CONFIG.maxFileSize) {
                toast(COPY.importRejected.oversize(file.name, MAX_FILE_SIZE_MB));
                return;
            }
            const book = await importFile(file, importOpts);
            if (book)
                setImportResult({ type: 'book', title: book.title, id: book.id });
        }
        catch {
            // 选择器取消/不可用：无事发生
        }
    }, [importFile, importOpts, importLooseFiles]);
    const handleNativeFolderPick = useCallback(async () => {
        if (!isNativePlatform()) {
            folderInputRef.current?.click();
            return;
        }
        try {
            setImportResult(null);
            const result = await FilePicker.pickFolder();
            if (result.files.length === 0) {
                return;
            }
            const fileResults = await Promise.allSettled(result.files.map((f) => pathToFile(f.path, f.name, f.mimeType)));
            const allFiles = fileResults
                .filter((r): r is PromiseFulfilledResult<File> => r.status === 'fulfilled')
                .map((r) => r.value);
            if (allFiles.length === 0) {
                // 文件夹选到了条目但一条都读不出来：不是取消，是整包读取失败
                toast(t('读取所选文件夹失败，请重试或换个位置'));
                return;
            }
            if (fileResults.some((r) => r.status === 'rejected')) {
                toast(t('有 {{arg1}} 个文件读取失败，已跳过', { arg1: fileResults.length - allFiles.length }));
            }
            const bookFiles = allFiles.filter((f) => isSupportedFile(f.name));
            const imageFiles = allFiles.filter((f) => isImageFile(f.name));
            const validArchives = bookFiles.filter((f) => f.size <= APP_CONFIG.maxFileSize);
            if (validArchives.length === 0 && imageFiles.length === 0) {
                toast(COPY.importRejected.folderNoValidFiles);
                return;
            }
            if (validArchives.length > 0) {
                const subLibrary = await importArchivesAsSubLibrary(validArchives, result.name, importOpts);
                if (subLibrary) {
                    setImportResult({
                        type: 'sublibrary',
                        title: subLibrary.name,
                        id: subLibrary.id,
                        count: subLibrary.bookIds.length,
                    });
                }
            }
            if (imageFiles.length > 0) {
                const book = await importFolder(imageFiles, validArchives.length > 0 ? t('{{result}} - 图片', { result: result.name }) : result.name, importOpts);
                if (book && !importResult) {
                    setImportResult({ type: 'book', title: book.title, id: book.id });
                }
            }
        }
        catch {
            // User cancelled or error
        }
    }, [importFolder, importArchivesAsSubLibrary, importResult, importOpts]);
    const formatList = APP_CONFIG.supportedFormats.join(', ').toUpperCase();
    return (<div className="w-full max-w-max-width-content px-margin-mobile md:px-margin-desktop pt-12 md:pt-24 flex flex-col gap-12">
      {/* accept 过滤故意不用：WebView 会把扩展名转 MIME，Android 无 mobi/azw3 映射的格式在选择器里被禁用不可选；
            支持范围由 SUPPORTED_EXTENSIONS 在选中后校验（不支持的报「不支持的文件格式」） */}
      {/* multiple 放开散文件多选（多图仍走文件夹合并流；书籍/压缩包走批量导入 */}
      <input ref={fileInputRef} type="file" multiple onChange={handleFileSelect} className="hidden"/>
      <input ref={folderInputRef} type="file" onChange={handleFolderSelect} {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} className="hidden"/>

      <section className="flex flex-col gap-2">
        <h2 className="font-display text-display-lg-mobile md:text-display-lg text-primary tracking-tight">{t('导入中心')}</h2>
        <p className="font-body text-body-md text-on-surface-variant">{t('从本地或 NAS 添加您的书籍资源。')}</p>
      </section>

      {targetSubLibraryId && (<section className="flex items-center justify-between gap-3 border border-primary/40 bg-primary/5 rounded-lg px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="material-symbols-outlined text-primary">bookmarks</span>
            <p className="font-label text-label-md text-primary truncate">{t('导入至特藏室「{{targetSubLibraryName}}」，新书将直接归入', { targetSubLibraryName: targetSubLibraryName })}</p>
          </div>
          <button aria-label={t('退出特藏室导入')} data-ui-control className="w-8 h-8 flex-shrink-0 flex items-center justify-center text-on-surface-variant hover:text-primary transition-colors" onClick={() => navigate(ROUTES.IMPORT, { replace: true, state: {} })}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </section>)}

      {isImporting && (<section className="border border-outline-variant rounded-card-lg p-6 bg-surface-bright shadow-paper">
          <div className="flex items-center gap-3 mb-4">
            <span className="material-symbols-outlined text-primary animate-spin">progress_activity</span>
            <h3 className="font-display text-headline-md text-primary">
              {batchImportTotal > 0 ? t('正在导入 ({{batchImportCurrent}}/{{batchImportTotal}})', { batchImportCurrent: batchImportCurrent, batchImportTotal: batchImportTotal }) : t('正在导入...')}
            </h3>
          </div>
          {batchImportTotal > 0 && batchImportCurrentFile && (<p className="font-label text-label-sm text-on-surface-variant mb-3 truncate">
              {batchImportCurrentFile}
            </p>)}
          <div className="w-full h-2 bg-surface-variant rounded-full overflow-hidden">
            <div className="h-full bg-primary rounded-full transition-all duration-300" style={{ width: `${importProgress}%` }}/>
          </div>
          <p className="font-label text-label-sm text-on-surface-variant mt-2">{importProgress}%</p>
        </section>)}

      {error && (<section className="border border-error rounded-card-lg p-6 bg-surface-bright shadow-paper">
          <div className="flex items-center gap-3">
            <span className="material-symbols-outlined text-error">error</span>
            <p className="font-body text-body-md text-error">{error}</p>
          </div>
        </section>)}

      {importResult && !isImporting && (<section className="border border-primary rounded-card-lg p-6 bg-surface-bright shadow-paper">
          <div className="flex items-center gap-3 mb-4">
            <span className="material-symbols-outlined text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>check_circle</span>
            <h3 className="font-display text-headline-md text-primary">{t('导入成功')}</h3>
          </div>
          {targetSubLibraryId ? (<>
              <p className="font-body text-body-md text-on-surface-variant mb-4">{t('已导入至特藏室「{{targetSubLibraryName}}', { targetSubLibraryName: targetSubLibraryName })}」
              </p>
              <div className="flex gap-4">
                <button className="btn-seal px-6 py-2" onClick={() => navigate(subLibraryPath(targetSubLibraryId))}>{t('返回特藏室')}</button>
                <button className="border border-outline-variant text-primary font-label text-label-md px-6 py-2 rounded hover:bg-surface-variant transition-colors" onClick={() => setImportResult(null)}>{t('继续导入')}</button>
              </div>
            </>) : importResult.type === 'sublibrary' ? (<>
              <p className="font-body text-body-md text-on-surface-variant mb-1">{t('子书库「{{importResult}}', { importResult: importResult.title })}」
              </p>
              <p className="font-label text-label-sm text-on-surface-variant mb-4">{t('共导入 {{importResult}}本书籍', { importResult: importResult.count })}</p>
              <div className="flex gap-4">
                <button className="btn-seal px-6 py-2" onClick={() => navigate(subLibraryPath(importResult.id))}>{t('查看子书库')}</button>
                <button className="border border-outline-variant text-primary font-label text-label-md px-6 py-2 rounded hover:bg-surface-variant transition-colors" onClick={() => navigate(ROUTES.LIBRARY)}>{t('去书架')}</button>
              </div>
            </>) : (<>
              <p className="font-body text-body-md text-on-surface-variant mb-4">{importResult.title}</p>
              <div className="flex gap-4">
                {(() => {
                    // 单书导入成功即给「立即开读」直开阅读器（对齐云端导入成功卡），
                    // 书已被移走时按钮退场、只留详情/书架
                    const importedBook = books.find((b) => b.id === importResult.id);
                    return importedBook ? (<button className="btn-seal px-6 py-2" onClick={() => navigate(readerPathForBook(importedBook))}>{t('立即开读')}</button>) : null;
                })()}
                <button className="border border-outline-variant text-primary font-label text-label-md px-6 py-2 rounded hover:bg-surface-variant transition-colors" onClick={() => navigate(bookDetailPath(importResult.id))}>{t('查看详情')}</button>
                <button className="border border-outline-variant text-primary font-label text-label-md px-6 py-2 rounded hover:bg-surface-variant transition-colors" onClick={() => navigate(ROUTES.LIBRARY)}>{t('去书架')}</button>
              </div>
            </>)}
        </section>)}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className="col-span-1 md:col-span-2 border border-outline-variant rounded-lg p-6 flex flex-col gap-6 bg-surface-bright">
          <div className="flex items-center gap-3 border-b border-outline-variant pb-4">
            <span className="material-symbols-outlined text-primary">folder</span>
            <h3 className="font-display text-headline-md text-primary">{t('本地导入')}</h3>
          </div>
          <div className="flex flex-col gap-3">
            <p id="import-book-type-label" className="font-label text-label-sm text-on-surface-variant block">{t('书籍类型')}</p>
            <div role="group" aria-labelledby="import-book-type-label" className="grid grid-cols-3 gap-2">
              {([
                { value: 'auto' as const, label: t('自动识别') },
                { value: 'comic' as const, label: t('漫画') },
                { value: 'text' as const, label: t('文本书籍') },
              ]).map((option) => (<button
                  key={option.value}
                  type="button"
                  aria-pressed={importBookType === option.value}
                  onClick={() => setImportBookType(option.value)}
                  disabled={isImporting}
                  className={`py-2 px-3 rounded-card border font-label text-label-md transition-colors disabled:opacity-50 ${importBookType === option.value ? 'option-active' : 'option'}`}
                >{option.label}</button>))}
            </div>
            <p className="font-label text-label-sm text-on-surface-variant normal-case tracking-normal">
              {t('PDF、EPUB 等格式仅凭扩展名难分漫画与文本：可在此声明本次导入的类型，「自动识别」按内容判断')}
            </p>
          </div>
          <div className="flex flex-col gap-4">
            <button className="btn-seal w-full py-3 px-4" onClick={handleNativeFilePick} disabled={isImporting}>
              <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>document_scanner</span>{t('选择文件')}</button>
            <button className="w-full bg-transparent text-primary py-3 px-4 rounded border border-primary font-label text-label-md flex items-center justify-center gap-2 hover:bg-surface-variant transition-colors" onClick={handleNativeFolderPick} disabled={isImporting}>
              <span className="material-symbols-outlined">snippet_folder</span>{t('从文件夹导入')}</button>
          <p className="font-label text-label-sm text-on-surface-variant mt-2 text-center normal-case tracking-normal">
              {targetSubLibraryId
            ? t('支持 {{formatList}} 格式，最大 {{arg1}}MB；本次导入的书籍将归入特藏室「{{targetSubLibraryName}}」', { formatList: formatList, arg1: Math.round(APP_CONFIG.maxFileSize / (1024 * 1024)), targetSubLibraryName: targetSubLibraryName }) : t('支持 {{formatList}} 格式，最大 {{arg1}}MB；文件夹导入将自动识别支持的文件并创建子书库', { formatList: formatList, arg1: Math.round(APP_CONFIG.maxFileSize / (1024 * 1024)) })}
          </p>
          </div>
        </section>

        {/* 剪报台：粘贴文章按文本书入藏（划线/批注/知识库/复习全套服务） */}
        <section className="col-span-1 md:col-span-2 border border-outline-variant rounded-lg p-6 flex flex-col gap-4 bg-surface-bright">
          <div className="flex items-center gap-3 border-b border-outline-variant pb-4">
            <span className="material-symbols-outlined text-primary">content_cut</span>
            <h3 className="font-display text-headline-md text-primary">{COPY.clip.sectionTitle}</h3>
          </div>
          <p className="font-label text-label-sm text-on-surface-variant">{COPY.clip.hint}</p>
          <div className="flex flex-col gap-3">
            <div>
              <label className="font-label text-label-sm text-on-surface-variant mb-1 block">{COPY.clip.titleLabel}</label>
              <input type="text" value={clipTitle} onChange={(e) => setClipTitle(e.target.value)} placeholder={COPY.clip.titlePlaceholder} className="w-full border border-outline-variant rounded px-3 py-2 font-body text-body-md text-on-surface bg-surface focus:outline-none focus:border-primary"/>
            </div>
            <div>
              <label className="font-label text-label-sm text-on-surface-variant mb-1 block">{COPY.clip.contentLabel}</label>
              <textarea value={clipContent} onChange={(e) => setClipContent(e.target.value)} placeholder={COPY.clip.contentPlaceholder} rows={6} className="input-field resize-y"/>
            </div>
            <button className="self-start bg-transparent text-primary py-2 px-5 rounded border border-primary font-label text-label-md hover:bg-surface-variant transition-colors disabled:opacity-40" onClick={() => void handleClipImport()} disabled={isImporting || isClipping}>
              {COPY.clip.submit}
            </button>
          </div>
        </section>

        <section className="col-span-1 md:col-span-2 border border-outline-variant rounded-lg p-6 flex flex-col gap-6 bg-surface-bright">
          <div className="flex items-center gap-3 border-b border-outline-variant pb-4">
            <span className="material-symbols-outlined text-primary" style={{ fontVariationSettings: "'FILL' 1" }}>cloud</span>
            <h3 className="font-display text-headline-md text-primary">{t('云端来源')}</h3>
          </div>
          <div className="flex flex-col sm:flex-row gap-4">
            <button className="flex-1 flex items-center gap-4 p-4 border border-dashed border-primary rounded-lg hover:bg-surface-variant transition-colors cursor-pointer" onClick={() => navigate(customCloudPath())}>
              <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                <span className="material-symbols-outlined text-primary text-2xl">storage</span>
              </div>
              <div className="text-left">
                <span className="font-label text-label-md text-on-surface block">{t('连接 NAS / WebDAV')}</span>
                <span className="font-body text-body-sm text-on-surface-variant">{t('群晖、QNAP、威联通等')}</span>
              </div>
            </button>
          </div>
          <p className="font-label text-label-sm text-on-surface-variant text-center">{t('通过 WebDAV 协议连接您的 NAS 或私有云存储，直接浏览并导入书籍文件')}</p>
        </section>
      </div>

      <ReplaceConfirmDialog pending={pendingReplace} onResolve={handleResolveReplace}/>
    </div>);
};
