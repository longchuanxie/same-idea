/** 内容指纹与稳定 bookId：同内容的书（重导/换机恢复/跨端导入）派生同一 id，
 *  进度、批注、书签等资产天然配对，不再随重导漂移。
 *
 *  - 旧书（book-<ts>-<rand>）完全不受影响：bookId 在全部 IndexedDB store 里都是
 *    不透明字符串，无格式假设、无迁移。
 *  - 多文件路径（散图文件夹/多包合并/批量特藏室）无单一内容语义，继续用时间戳 id，
 *    不走本模块。
 */

/** bookId 取哈希前缀长度：16 hex（64 bit），撞库概率对个人书架（千本量级）可忽略 */
const BOOK_ID_HASH_CHARS = 16;
const HEX_RADIX = 16;

/** SHA-256 十六进制摘要（WebCrypto，需安全上下文；App 与 dev 环境均满足） */
export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(HEX_RADIX).padStart(2, '0'))
    .join('');
}

/**
 * 由内容哈希派生 bookId。nonce 用于「保留两本」：同一份文件第二次明确要另存时，
 * 派生 id 追加随机尾避免与已有书撞 id。
 */
export function deriveBookId(hashHex: string, nonce?: string): string {
  const suffix = nonce ? `-${nonce}` : '';
  return `book-${hashHex.slice(0, BOOK_ID_HASH_CHARS)}${suffix}`;
}
