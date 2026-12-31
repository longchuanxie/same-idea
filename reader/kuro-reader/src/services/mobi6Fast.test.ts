import { MOBI } from 'foliate-js/mobi.js'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { openMobi6Fast } from '@/services/mobi6Fast'

const FIXTURE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../test-fixtures/mobi/fixture.mobi')
)

const unzlib = async (bytes: Uint8Array): Promise<Uint8Array> => {
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  } catch {
    return bytes
  }
}

const plainText = (doc: Document): string => (doc.body?.textContent ?? '').replace(/\s+/g, ' ').trim()

/** foliate-js 无类型声明：只取本用例用到的节结构面 */
interface FoliateBook {
  sections: { createDocument: () => Promise<Document> }[]
}

describe('openMobi6Fast 快路径', () => {
  it('普通 MOBI6 命中快路径，节数与逐节正文与 foliate 一致', async () => {
    const blob = new Blob([FIXTURE])
    const fast = await openMobi6Fast(blob)
    expect(fast).not.toBeNull()
    if (!fast) return

    const foliate = await (new MOBI({ unzlib }).open(blob) as Promise<FoliateBook>)
    expect(fast.sections).toHaveLength(foliate.sections.length)

    for (let index = 0; index < fast.sections.length; index += 1) {
      const fastDoc = await fast.sections[index].createDocument()
      const foliateDoc = await foliate.sections[index].createDocument()
      expect(plainText(fastDoc)).toBe(plainText(foliateDoc))
      expect(fastDoc.querySelectorAll('img').length).toBe(foliateDoc.querySelectorAll('img').length)
    }
  })

  it('元数据取自 EXTH（书名/作者），节文档按 HTML 解析', async () => {
    const fast = await openMobi6Fast(new Blob([FIXTURE]))
    expect(fast?.metadata.title).toBe('MOBI 夹具书')
    expect(fast?.metadata.author).toEqual(['夹具作者'])
    expect(fast?.sectionsParsedAsHtml).toBe(true)
  })

  it('recindex 资源可取（图片走 object URL）', async () => {
    const fast = await openMobi6Fast(new Blob([FIXTURE]))
    const doc = await fast!.sections[0].createDocument()
    const img = doc.querySelector('img[recindex]')
    expect(img).not.toBeNull()
    const url = await fast!.loadRecindex(img!.getAttribute('recindex')!)
    expect(url.startsWith('blob:')).toBe(true)
  })

  it('非 MOBI / 头部损坏的字节回落 foliate（返回 null，不抛错）', async () => {
    expect(await openMobi6Fast(new Blob([new Uint8Array([1, 2, 3])]))).toBeNull()
    expect(await openMobi6Fast(new Blob([]))).toBeNull()
    // BOOKMOBI 魔数在但记录表/头不完整
    const broken = new Uint8Array(200)
    broken.set([0x42, 0x4f, 0x4f, 0x4b, 0x4d, 0x4f, 0x42, 0x49], 60)
    expect(await openMobi6Fast(new Blob([broken]))).toBeNull()
  })
})
