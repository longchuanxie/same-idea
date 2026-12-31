import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

import { parseArchiveFileStreaming } from '@/services/archiveParser'

const FIXTURES = join(process.cwd(), 'test-fixtures')
const fileAt = (rel: string) =>
  new File([readFileSync(join(FIXTURES, rel))], rel.split('/').pop()!, { type: 'application/octet-stream' })

describe('parseArchiveFileStreaming', () => {
  it('逐页回调时已带上总页数（排序后按序解压）', async () => {
    const seen: { index: number; total?: number }[] = []
    const result = await parseArchiveFileStreaming(fileAt('comics/comic-basic-3pages.cbz'), (index, _blob, total) => {
      seen.push({ index, total })
    })

    expect(seen).toEqual([
      { index: 0, total: 3 },
      { index: 1, total: 3 },
      { index: 2, total: 3 },
    ])
    expect(result.totalPages).toBe(3)
    expect(result.pageNames).toEqual(['001.jpg', '002.jpg', '003.jpg'])
    expect(result.coverBlob).not.toBeNull()
  })
})
