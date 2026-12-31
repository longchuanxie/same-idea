import { Blob as NodeBlob } from 'node:buffer'
import { describe, it, expect, beforeEach } from 'vitest'

import { getDB, STORE_NAMES, _resetDBForTesting } from '@/services/storage/db'
import { pageRepo, makePageKey, PAGE_SAVE_BATCH_SIZE } from '@/services/storage/pageRepo'

beforeEach(async () => {
  try {
    const db = await getDB()
    db.close()
  } catch {
    // first run: no DB yet
  }
  _resetDBForTesting()
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase('kuro-reader-db')
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
    req.onblocked = () => resolve()
  })
})

describe('makePageKey', () => {
  it('produces stable key format', () => {
    expect(makePageKey('c1', 'ch1', 0)).toBe('c1/ch1/0')
  })

  it('handles larger page indexes', () => {
    expect(makePageKey('c1', 'ch1', 99)).toBe('c1/ch1/99')
  })
})

describe('pageRepo CRUD', () => {
  it('save and get single page 还原内容与 MIME', async () => {
    const blob = new Blob(['x'], { type: 'image/jpeg' })
    await pageRepo.savePage('c1', 'ch1', 0, blob)
    const got = await pageRepo.getPage('c1', 'ch1', 0)
    expect(got).toBeInstanceOf(Blob)
    expect(got!.type).toBe('image/jpeg')
    expect(await got!.text()).toBe('x')
  })

  it('落库记录为 ArrayBuffer 形态，不再是 Blob（避开 WebView blob 配额）', async () => {
    await pageRepo.savePage('c1', 'ch1', 0, new Blob(['abc'], { type: 'image/png' }))
    const db = await getDB()
    const raw = await db.get(STORE_NAMES.pages, makePageKey('c1', 'ch1', 0))
    expect(raw).not.toBeInstanceOf(Blob)
    expect(Object.prototype.toString.call(raw.data)).toBe('[object ArrayBuffer]')
    expect(new TextDecoder().decode(new Uint8Array(raw.data))).toBe('abc')
    expect(raw.type).toBe('image/png')
  })

  it('兼容读取旧版直接存 Blob 的记录', async () => {
    const db = await getDB()
    // jsdom 的 Blob 无法被 fake-indexeddb 结构化克隆（会存成 {}），用 Node 原生 Blob 模拟旧记录
    await db.put(STORE_NAMES.pages, new NodeBlob(['legacy'], { type: 'image/webp' }), makePageKey('c1', 'ch1', 0))
    const got = await pageRepo.getPage('c1', 'ch1', 0)
    expect(got).toBeDefined()
    expect(got!.type).toBe('image/webp')
    expect(await got!.text()).toBe('legacy')
  })

  it('getPage returns undefined for missing key', async () => {
    expect(await pageRepo.getPage('c1', 'ch1', 0)).toBeUndefined()
  })

  it('saveAllPages saves an array', async () => {
    const blobs = [new Blob(['a']), new Blob(['bb']), new Blob(['ccc'])]
    await pageRepo.saveAllPages('c1', 'ch1', blobs)
    for (let i = 0; i < 3; i++) {
      const got = await pageRepo.getPage('c1', 'ch1', i)
      expect(got).toBeDefined()
    }
  })

  it('saveAllPages 超过单批阈值时分批写入，页序、键位与内容不错乱', async () => {
    const count = PAGE_SAVE_BATCH_SIZE * 2 + 3
    const blobs = Array.from({ length: count }, (_, i) => new Blob([`p${i}`], { type: 'image/jpeg' }))
    await pageRepo.saveAllPages('c-big', 'ch1', blobs)
    for (let i = 0; i < count; i++) {
      const got = await pageRepo.getPage('c-big', 'ch1', i)
      expect(got).toBeDefined()
      expect(await got!.text()).toBe(`p${i}`)
      expect(got!.type).toBe('image/jpeg')
    }
    expect(await pageRepo.getPage('c-big', 'ch1', count)).toBeUndefined()
  })

  it('savePagesFrom 从指定页序号起写入，不覆盖前面的页', async () => {
    await pageRepo.saveAllPages('c1', 'ch1', [new Blob(['p0'])])
    await pageRepo.savePagesFrom('c1', 'ch1', 3, [new Blob(['p3']), new Blob(['p4'])])
    expect(await (await pageRepo.getPage('c1', 'ch1', 0))!.text()).toBe('p0')
    expect(await pageRepo.getPage('c1', 'ch1', 1)).toBeUndefined()
    expect(await (await pageRepo.getPage('c1', 'ch1', 3))!.text()).toBe('p3')
    expect(await (await pageRepo.getPage('c1', 'ch1', 4))!.text()).toBe('p4')
  })

  it('movePagesByIndices 跨章按序迁移并删除源页（超过单批阈值）', async () => {
    const count = PAGE_SAVE_BATCH_SIZE * 2 + 5
    await pageRepo.saveAllPages(
      'c1',
      'ch1',
      Array.from({ length: count }, (_, i) => new Blob([`p${i}`]))
    )
    const indices = Array.from({ length: count }, (_, i) => count - 1 - i)
    await pageRepo.movePagesByIndices('c1', 'ch1', 'c2', 'c2-ch2', indices)
    for (let i = 0; i < count; i++) {
      expect(await pageRepo.getPage('c1', 'ch1', i)).toBeUndefined()
      const got = await pageRepo.getPage('c2', 'c2-ch2', i)
      expect(await got!.text()).toBe(`p${count - 1 - i}`)
    }
  })

  it('deleteAllPages removes all pages for a comic (cursor scan, isolates other comics)', async () => {
    await pageRepo.saveAllPages('c1', 'ch1', [new Blob(['a']), new Blob(['b'])])
    await pageRepo.saveAllPages('c2', 'ch1', [new Blob(['c'])])
    await pageRepo.deleteAllPages('c1')
    expect(await pageRepo.getPage('c1', 'ch1', 0)).toBeUndefined()
    expect(await pageRepo.getPage('c1', 'ch1', 1)).toBeUndefined()
    const c2Page = await pageRepo.getPage('c2', 'ch1', 0)
    expect(c2Page).toBeDefined()
  })

  it('deleteAllPages does not touch sibling books whose id extends the target id', async () => {
    // 键区间删除的边界：`book-1` 与其前缀扩展 `book-1-x`、`book-10` 互不误伤
    await pageRepo.saveAllPages('book-1', 'ch1', [new Blob(['a']), new Blob(['b'])])
    await pageRepo.saveAllPages('book-1-x', 'ch1', [new Blob(['c'])])
    await pageRepo.saveAllPages('book-10', 'ch1', [new Blob(['d'])])
    await pageRepo.deleteAllPages('book-1')

    expect(await pageRepo.getPage('book-1', 'ch1', 0)).toBeUndefined()
    expect(await pageRepo.getPage('book-1', 'ch1', 1)).toBeUndefined()
    expect(await pageRepo.getPage('book-1-x', 'ch1', 0)).toBeDefined()
    expect(await pageRepo.getPage('book-10', 'ch1', 0)).toBeDefined()
  })
})
