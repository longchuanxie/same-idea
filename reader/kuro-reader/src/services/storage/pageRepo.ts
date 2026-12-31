import { getDB, STORE_NAMES } from './db'

/** 页面在 pages store 中的键格式：bookId/chapterId/pageIndex */
export function makePageKey(bookId: string, chapterId: string, pageIndex: number): string {
  return `${bookId}/${chapterId}/${pageIndex}`
}

/** deleteAllPages 键区间上界种子：'0' 是 id 字母表 [0-9a-z] 中最小的字符 */
const PAGE_KEY_UPPER_BOUND = '0'
/** 页面落库单事务批大小：控制并发转换的 blob 数量与事务内存峰值 */
export const PAGE_SAVE_BATCH_SIZE = 16

/**
 * 页面在 IndexedDB 中的存储形态。
 *
 * 不直接存 Blob：WebView 渲染进程的 Blob 有总内存配额，导入时页面数组已持有整本页 Blob
 * （大包可达数百 MB），再把这些 Blob 写入 IndexedDB 会耗尽配额，实测累计约 384MB 时事务以
 * `DataError: Failed to write blobs (InvalidBlob)` 中止。写入前转为 ArrayBuffer（结构化克隆
 * 直接落盘，不占 blob 配额），读取时按 MIME 还原 Blob，对外契约不变。
 */
interface StoredPage {
  data: ArrayBuffer
  type: string
}

/** 跨 realm 安全的类型判断（IndexedDB 反序列化对象与当前页面不一定同 realm，测试环境尤甚） */
function isBlobLike(value: unknown): value is Blob {
  if (!value || typeof value !== 'object') return false
  if (typeof Blob !== 'undefined' && value instanceof Blob) return true
  const tag = Object.prototype.toString.call(value)
  return tag === '[object Blob]' || tag === '[object File]'
}

function isArrayBufferLike(value: unknown): value is ArrayBuffer {
  if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return true
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]'
}

async function toStoredPage(blob: Blob): Promise<StoredPage> {
  return { data: await blob.arrayBuffer(), type: blob.type }
}

/** 记录值归一为 Blob：新记录 { data, type } 还原，旧记录（直接存 Blob）原样返回 */
function toPageBlob(value: unknown): Blob | undefined {
  if (isBlobLike(value)) return value
  if (!value || typeof value !== 'object') return undefined
  const record = value as Partial<StoredPage>
  if (!isArrayBufferLike(record.data)) return undefined
  // Uint8Array 视图零拷贝且能被各环境 Blob 构造器接受
  return new Blob([new Uint8Array(record.data)], {
    type: typeof record.type === 'string' ? record.type : '',
  })
}

async function savePageSlice(
  db: Awaited<ReturnType<typeof getDB>>,
  bookId: string,
  chapterId: string,
  startPageIndex: number,
  blobs: Blob[]
): Promise<void> {
  for (let start = 0; start < blobs.length; start += PAGE_SAVE_BATCH_SIZE) {
    const batch = blobs.slice(start, start + PAGE_SAVE_BATCH_SIZE)
    const records = await Promise.all(batch.map(toStoredPage))
    const tx = db.transaction(STORE_NAMES.pages, 'readwrite')
    await Promise.all(
      records.map((record, i) =>
        tx.store.put(record, makePageKey(bookId, chapterId, startPageIndex + start + i))
      )
    )
    await tx.done
  }
}

export const pageRepo = {
  async savePage(bookId: string, chapterId: string, pageIndex: number, blob: Blob): Promise<void> {
    const db = await getDB()
    const record = await toStoredPage(blob)
    await db.put(STORE_NAMES.pages, record, makePageKey(bookId, chapterId, pageIndex))
  },

  async getPage(bookId: string, chapterId: string, pageIndex: number): Promise<Blob | undefined> {
    const db = await getDB()
    const raw: unknown = await db.get(STORE_NAMES.pages, makePageKey(bookId, chapterId, pageIndex))
    return toPageBlob(raw)
  },

  /**
   * 分批写入页面：先按批把 Blob 转成 ArrayBuffer 再开事务 put，批内并发、批间串行。
   * 既避免单事务一次提交数百页的长事务/内存峰值，也绕开 Blob 累计配额触发的
   * `Failed to write blobs (InvalidBlob)`。
   */
  async saveAllPages(bookId: string, chapterId: string, blobs: Blob[]): Promise<void> {
    const db = await getDB()
    await savePageSlice(db, bookId, chapterId, 0, blobs)
  },

  /** 从指定页序号开始写一批页面（流式导入分批落库用，键不从头开始） */
  async savePagesFrom(
    bookId: string,
    chapterId: string,
    startPageIndex: number,
    blobs: Blob[]
  ): Promise<void> {
    const db = await getDB()
    await savePageSlice(db, bookId, chapterId, startPageIndex, blobs)
  },

  /**
   * 按页序号映射迁移页面：sourceIndices[j] 是源章节中的页索引，写入目标章节的第 j 页。
   * 每批读源记录 → 写目标键 → 删源键，内存占用受单批限制；用于流式暂存页归位与多章重排。
   */
  async movePagesByIndices(
    sourceBookId: string,
    sourceChapterId: string,
    targetBookId: string,
    targetChapterId: string,
    sourceIndices: number[]
  ): Promise<void> {
    const db = await getDB()
    for (let start = 0; start < sourceIndices.length; start += PAGE_SAVE_BATCH_SIZE) {
      const batch = sourceIndices.slice(start, start + PAGE_SAVE_BATCH_SIZE)
      const sourceKeys = batch.map((index) =>
        makePageKey(sourceBookId, sourceChapterId, index)
      )
      const records = await Promise.all(
        sourceKeys.map((key) => db.get(STORE_NAMES.pages, key) as Promise<unknown>)
      )
      const tx = db.transaction(STORE_NAMES.pages, 'readwrite')
      const ops: Promise<unknown>[] = []
      batch.forEach((_, i) => {
        const sourceKey = sourceKeys[i]
        const record = records[i]
        if (record === undefined) {
          throw new Error(`页面记录缺失: ${sourceKey}`)
        }
        const targetKey = makePageKey(targetBookId, targetChapterId, start + i)
        if (targetKey === sourceKey) return
        ops.push(tx.store.put(record, targetKey))
        ops.push(tx.store.delete(sourceKey))
      })
      await Promise.all(ops)
      await tx.done
    }
  },

  /**
   * 删除某 book 所有页面（键区间扫描，复杂度只与该书页数相关）。
   * 键形如 `bookId/chapterId/pageIndex`：区间 [`${bookId}/`, `${bookId}0`) 恰好覆盖该书全部键——
   * 其他书键要么以更小字符接在前缀后（< 下界），要么 ≥ '0'（> 上界）；bookId 本身不含 '/'。
   */
  async deleteAllPages(bookId: string): Promise<void> {
    const db = await getDB()
    const tx = db.transaction(STORE_NAMES.pages, 'readwrite')
    const range = IDBKeyRange.bound(`${bookId}/`, `${bookId}${PAGE_KEY_UPPER_BOUND}`, false, true)
    let cursor = await tx.store.openCursor(range)
    while (cursor) {
      await cursor.delete()
      cursor = await cursor.continue()
    }
    await tx.done
  },
}
