/**
 * MOBI6 快速读取器：绕开 foliate-js `MOBI6.init()` 的全书预解压慢路径。
 *
 * 背景（实测，20MB / 6502 条文本记录的 MOBI6 网文）：
 * foliate 打开容器时把全部文本记录逐条读出并解压，且每条都把已累积的整块
 * 重新分配拷贝一次（`concatTypedArray` 循环 = O(n²) 字节搬运），解压本身又是
 * 逐字节 `Array.push`；随后再把整本书逐字节 `String.fromCharCode` 拼成字符串、
 * 按 pagebreak 切节后又逐字符转回 `Uint8Array`。同一本书实测开书 54 秒。
 *
 * 本模块对「普通 MOBI6（PalmDOC/无压缩、非 KF8、非 combo）」走快路径：
 * 1. 文本记录在文件里连续，一次 slice 读入（不再逐条 slice + 反复拼接）；
 * 2. PalmDOC 解压写进可增长的 `Uint8Array`（无逐字节数组 push、无二次拷贝）；
 * 3. 整书一次性 `TextDecoder` 解码，再按 pagebreak 切节（不再逐字节转字符串）。
 *
 * 产物与 foliate 的 `MOBI6` 同构（sections[].createDocument / loadRecindex /
 * metadata / getCover），因此 mobiContent 与导入期 mobiParser 无需区分来源。
 * KF8/AZW3、combo（EXTH 带 boundary）、HUFF/CDIC 压缩一律返回 null，由调用方回落 foliate。
 */

/** PDB 头长度：78 字节固定头 + 记录偏移表 */
const PDB_HEADER_SIZE = 78;
const PDB_NUM_RECORDS_OFFSET = 76;
const RECORD_OFFSET_ENTRY_SIZE = 8;
const MOBI_MAGIC = 'MOBI';
const EXTH_MAGIC = 'EXTH';
const MAGIC_BYTE_LENGTH = 4;
/** MOBI 头 version ≥ 8 即 KF8/AZW3（另有分节索引体系，快路径不覆盖） */
const KF8_VERSION = 8;
/** MOBI 头（记录 0）至少要能读到 trailingFlags/indx 字段 */
const MOBI_MIN_HEADER_LENGTH = 248;
const COMPRESSION_NONE = 1;
const COMPRESSION_PALMDOC = 2;
/** EXTH 记录类型：只需要元数据与封面相关的几项 */
const EXTH_CREATOR_TYPE = 100;
const EXTH_BOUNDARY_TYPE = 121;
const EXTH_COVER_OFFSET_TYPE = 201;
const EXTH_THUMBNAIL_OFFSET_TYPE = 202;
const EXTH_TITLE_TYPE = 503;
const EXTH_LANGUAGE_TYPE = 524;
const EXTH_HEADER_SIZE = 12;
const EXTH_COUNT_OFFSET = 8;
const EXTH_RECORD_HEADER_SIZE = 8;
const EXTH_FLAG_BIT = 0b0100_0000;
/** EXTH 紧跟在 MOBI 头之后：mobi.length + 16 */
const EXTH_OFFSET_FROM_MOBI_LENGTH = 16;
const UINT32_BYTE_LENGTH = 4;
/** MOBI 头字段偏移（大端） */
const MOBI_HEADER = {
  compression: 0,
  numTextRecords: 8,
  magic: 16,
  length: 20,
  encoding: 28,
  version: 36,
  titleOffset: 84,
  titleLength: 88,
  resourceStart: 108,
  exthFlag: 128,
  trailingFlags: 240,
} as const;
/** 资源记录魔数：字体需要解压/去混淆（阅读期不需要），音视频跳过头部 */
const RESOURCE_MAGIC_FONT = 'FONT';
const RESOURCE_MAGIC_MEDIA = ['VIDE', 'AUDI'];
const MEDIA_HEADER_SKIP = 12;
const UINT32_MAX = 0xffffffff;

/** 变长整数（尾部/正向通用）：最多 4 字节，最高位为续位标志，低 7 位为载荷 */
const VARLEN_MAX_BYTES = 4;
const VARLEN_CONTINUATION_BIT = 0b1000_0000;
const SEVEN_BIT_MASK = 0b0111_1111;
const SEVEN_BIT_SHIFT = 7;

/** PalmDOC（LZ77 变体）编码常量 */
const PALMDOC_SHORT_COPY_MAX = 8;
const PALMDOC_LITERAL_MAX = SEVEN_BIT_MASK;
const PALMDOC_LZ_MIN = 0b1011_1111;
const PALMDOC_LZ_SHIFT = 8;
const PALMDOC_DISTANCE_MASK = 0b0011_1111_1111_1111;
const PALMDOC_DISTANCE_SHIFT = 3;
const PALMDOC_LENGTH_MASK = 0b111;
const PALMDOC_LENGTH_BASE = 3;
const PALMDOC_SPACE_BYTE = 32;
const PALMDOC_SPACE_CHAR_FLAG = 0b1000_0000;

/** 记录尾部多字节条目长度掩码（trailingFlags & 1 置位时用） */
const TRAILING_MULTIBYTE_MASK = 0b11;

const MOBI_ENCODING: Record<number, string> = {
  1252: 'windows-1252',
  65001: 'utf-8',
};

const PAGEBREAK_PATTERN = /<\s*(?:mbp:)?pagebreak[^>]*>/gi;

export interface Mobi6FastSection {
  id: number;
  /** 节文本长度（字符数；foliate 用字节数，仅作信息用途） */
  size: number;
  createDocument: () => Promise<Document>;
}

export interface Mobi6FastBook {
  /** 各节 createDocument() 产出的文档按 text/html 解析（转换器可直接消费，免序列化往返） */
  sectionsParsedAsHtml: boolean;
  sections: Mobi6FastSection[];
  metadata: { title?: string; author?: string[]; language?: string };
  loadRecindex: (recindex: string) => Promise<string>;
  getCover: () => Promise<Blob | undefined>;
}

interface ExthRecords {
  title?: string;
  creator?: string[];
  language?: string;
  boundary?: number;
  coverOffset?: number;
  thumbnailOffset?: number;
}

const readAscii = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + length));

const readUint32 = (bytes: Uint8Array, offset: number): number =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);

/** EXTH 里的 HTML 实体（书名/作者常见 &amp; 等）解码，与 foliate 同款 textarea 通道 */
const unescapeHtml = (value: string): string => {
  if (!value || typeof document === 'undefined') return value;
  const textarea = document.createElement('textarea');
  textarea.innerHTML = value;
  return textarea.value;
};

/** 变长整数（从尾部读）：与 foliate getVarLenFromEnd 同语义 */
const getVarLenFromEnd = (bytes: Uint8Array): number => {
  let value = 0;
  const start = Math.max(0, bytes.length - VARLEN_MAX_BYTES);
  for (let index = start; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte & VARLEN_CONTINUATION_BIT) value = 0;
    value = (value << SEVEN_BIT_SHIFT) | (byte & SEVEN_BIT_MASK);
  }
  return value;
};

const countBitsSet = (value: number): number => {
  let count = 0;
  for (let rest = value; rest > 0; rest >>= 1) if ((rest & 1) === 1) count += 1;
  return count;
};

/** 剥除记录尾部的多字节/尾随条目（与 foliate #removeTrailingEntries 同语义） */
const stripTrailingEntries = (record: Uint8Array, numTrailingEntries: number, multibyte: boolean): Uint8Array => {
  let array = record;
  for (let index = 0; index < numTrailingEntries; index += 1) {
    const length = getVarLenFromEnd(array);
    array = array.subarray(0, -length);
  }
  if (multibyte && array.length > 0) {
    const length = (array[array.length - 1] & TRAILING_MULTIBYTE_MASK) + 1;
    array = array.subarray(0, -length);
  }
  return array;
};

interface ByteSink {
  buf: Uint8Array;
  pos: number;
}

const ensureCapacity = (sink: ByteSink, extra: number): void => {
  if (sink.pos + extra <= sink.buf.length) return;
  let capacity = sink.buf.length * 2;
  while (capacity < sink.pos + extra) capacity *= 2;
  const grown = new Uint8Array(capacity);
  grown.set(sink.buf.subarray(0, sink.pos));
  sink.buf = grown;
};

/**
 * PalmDOC 解压：直接写入类型化数组，容量不足时翻倍扩容。
 * 语义与 foliate decompressPalmDOC 逐字节一致（含 `byte <= 8` 的短拷贝与
 * `byte >= 0xC0` 的「空格 + 字符」编码）。
 */
const inflatePalmDoc = (input: Uint8Array, sink: ByteSink): void => {
  const length = input.length;
  let index = 0;
  while (index < length) {
    const byte = input[index];
    if (byte === 0) {
      ensureCapacity(sink, 1);
      sink.buf[sink.pos] = 0;
      sink.pos += 1;
      index += 1;
    } else if (byte <= PALMDOC_SHORT_COPY_MAX) {
      // 紧随其后的 1-8 字节原样拷贝
      index += 1;
      ensureCapacity(sink, byte);
      for (let offset = 0; offset < byte; offset += 1) {
        sink.buf[sink.pos + offset] = input[index + offset] ?? 0;
      }
      sink.pos += byte;
      index += byte;
    } else if (byte <= PALMDOC_LITERAL_MAX) {
      ensureCapacity(sink, 1);
      sink.buf[sink.pos] = byte;
      sink.pos += 1;
      index += 1;
    } else if (byte <= PALMDOC_LZ_MIN) {
      // 长度-距离对：高 2 位为 10，低 11 位为距离，末 3 位 +3 为长度
      const pair = (byte << PALMDOC_LZ_SHIFT) | (input[index + 1] ?? 0);
      index += 2;
      const distance = (pair & PALMDOC_DISTANCE_MASK) >>> PALMDOC_DISTANCE_SHIFT;
      const copyLength = (pair & PALMDOC_LENGTH_MASK) + PALMDOC_LENGTH_BASE;
      ensureCapacity(sink, copyLength);
      let source = sink.pos - distance;
      for (let offset = 0; offset < copyLength; offset += 1) {
        sink.buf[sink.pos + offset] = source >= 0 ? sink.buf[source] : 0;
        source += 1;
      }
      sink.pos += copyLength;
    } else {
      // 压缩自「空格 + 字符」
      ensureCapacity(sink, 2);
      sink.buf[sink.pos] = PALMDOC_SPACE_BYTE;
      sink.buf[sink.pos + 1] = byte ^ PALMDOC_SPACE_CHAR_FLAG;
      sink.pos += 2;
      index += 1;
    }
  }
};

const parseExth = (bytes: Uint8Array, start: number, encoding: number): ExthRecords | null => {
  if (start + EXTH_HEADER_SIZE > bytes.length) return null;
  if (readAscii(bytes, start, MAGIC_BYTE_LENGTH) !== EXTH_MAGIC) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.byteLength - start);
  const count = view.getUint32(EXTH_COUNT_OFFSET);
  const decoder = new TextDecoder(MOBI_ENCODING[encoding]);
  const records: ExthRecords = {};
  let offset = EXTH_HEADER_SIZE;
  for (let index = 0; index < count; index += 1) {
    if (offset + EXTH_RECORD_HEADER_SIZE > view.byteLength) break;
    const type = view.getUint32(offset);
    const recordLength = view.getUint32(offset + UINT32_BYTE_LENGTH);
    if (recordLength < EXTH_RECORD_HEADER_SIZE) break;
    const dataStart = start + offset + EXTH_RECORD_HEADER_SIZE;
    const dataEnd = Math.min(bytes.length, start + offset + recordLength);
    const data = bytes.subarray(dataStart, dataEnd);
    const asUint32 = (): number | undefined => (
      data.length >= UINT32_BYTE_LENGTH ? readUint32(data, 0) : undefined
    );
    switch (type) {
      case EXTH_TITLE_TYPE:
        records.title = decoder.decode(data);
        break;
      case EXTH_CREATOR_TYPE:
        records.creator = [...(records.creator ?? []), decoder.decode(data)];
        break;
      case EXTH_LANGUAGE_TYPE:
        records.language = decoder.decode(data);
        break;
      case EXTH_BOUNDARY_TYPE:
        records.boundary = asUint32();
        break;
      case EXTH_COVER_OFFSET_TYPE:
        records.coverOffset = asUint32();
        break;
      case EXTH_THUMBNAIL_OFFSET_TYPE:
        records.thumbnailOffset = asUint32();
        break;
      default:
        break;
    }
    offset += recordLength;
  }
  return records;
};

/**
 * 尝试以快路径打开 MOBI6；不满足快路径条件（KF8/combo/未知压缩/头损坏）时返回 null，
 * 调用方回落 foliate。实现上不抛错——任何结构异常都当作「不是快路径能处理的形态」。
 */
export async function openMobi6Fast(blob: Blob): Promise<Mobi6FastBook | null> {
  try {
    if (blob.size <= PDB_HEADER_SIZE) return null;
    const headerView = new DataView(await blob.slice(0, PDB_HEADER_SIZE).arrayBuffer());
    const numRecords = headerView.getUint16(PDB_NUM_RECORDS_OFFSET);
    if (numRecords < 2) return null;

    const tableBuffer = await blob
      .slice(PDB_HEADER_SIZE, PDB_HEADER_SIZE + numRecords * RECORD_OFFSET_ENTRY_SIZE)
      .arrayBuffer();
    const tableView = new DataView(tableBuffer);
    const offsets: number[] = [];
    for (let index = 0; index < numRecords; index += 1) {
      offsets.push(tableView.getUint32(index * RECORD_OFFSET_ENTRY_SIZE));
    }

    const recordEnd = (index: number): number => offsets[index + 1] ?? blob.size;
    const recordBytes = async (index: number): Promise<Uint8Array> =>
      new Uint8Array(await blob.slice(offsets[index], recordEnd(index)).arrayBuffer());

    const record0 = await recordBytes(0);
    if (record0.length < MOBI_MIN_HEADER_LENGTH) return null;
    const header = new DataView(record0.buffer, record0.byteOffset, record0.byteLength);
    if (readAscii(record0, MOBI_HEADER.magic, MAGIC_BYTE_LENGTH) !== MOBI_MAGIC) return null;

    const compression = header.getUint16(MOBI_HEADER.compression);
    const version = header.getUint32(MOBI_HEADER.version);
    const encoding = header.getUint32(MOBI_HEADER.encoding);
    const numTextRecords = header.getUint16(MOBI_HEADER.numTextRecords);
    const resourceStart = header.getUint32(MOBI_HEADER.resourceStart);
    const trailingFlags = header.getUint32(MOBI_HEADER.trailingFlags);
    const mobiLength = header.getUint32(MOBI_HEADER.length);
    const titleOffset = header.getUint32(MOBI_HEADER.titleOffset);
    const titleLength = header.getUint32(MOBI_HEADER.titleLength);

    // 快路径边界：只吃普通 MOBI6 + PalmDOC/无压缩
    if (version >= KF8_VERSION) return null;
    if (compression !== COMPRESSION_NONE && compression !== COMPRESSION_PALMDOC) return null;
    if (numTextRecords === 0 || numTextRecords + 1 >= offsets.length) return null;

    const exth = (header.getUint32(MOBI_HEADER.exthFlag) & EXTH_FLAG_BIT)
      ? parseExth(record0, mobiLength + EXTH_OFFSET_FROM_MOBI_LENGTH, encoding)
      : null;
    // combo（MOBI6 + KF8 双份）：foliate 会改走 KF8 部分，快路径不覆盖
    if (exth?.boundary != null && exth.boundary < UINT32_MAX) return null;

    // 文本记录在文件里连续（记录 1..numTextRecords），一次读入
    const textStart = offsets[1];
    const textEnd = recordEnd(numTextRecords);
    if (textEnd <= textStart) return null;
    const rawText = new Uint8Array(await blob.slice(textStart, textEnd).arrayBuffer());

    const numTrailingEntries = countBitsSet(trailingFlags >>> 1);
    const multibyte = (trailingFlags & 1) === 1;
    const sink: ByteSink = { buf: new Uint8Array(Math.max(rawText.length * 2, 1024)), pos: 0 };
    for (let index = 0; index < numTextRecords; index += 1) {
      const start = offsets[index + 1] - textStart;
      const end = recordEnd(index + 1) - textStart;
      if (end <= start) continue;
      const record = stripTrailingEntries(rawText.subarray(start, end), numTrailingEntries, multibyte);
      if (compression === COMPRESSION_PALMDOC) {
        inflatePalmDoc(record, sink);
      } else {
        ensureCapacity(sink, record.length);
        sink.buf.set(record, sink.pos);
        sink.pos += record.length;
      }
    }

    const decoder = new TextDecoder(MOBI_ENCODING[encoding]);
    const text = decoder.decode(sink.buf.subarray(0, sink.pos));

    // 按 pagebreak 切节（与 foliate 同款正则；节首的 pagebreak 标签随即剥除）
    const sectionStarts = [0];
    for (const match of text.matchAll(PAGEBREAK_PATTERN)) {
      if (match.index != null) sectionStarts.push(match.index);
    }
    const parser = new DOMParser();
    const sections: Mobi6FastSection[] = sectionStarts.map((start, index) => {
      const sectionText = text.slice(start, sectionStarts[index + 1]).replace(PAGEBREAK_PATTERN, '');
      return {
        id: index,
        size: sectionText.length,
        createDocument: () => Promise.resolve(parser.parseFromString(sectionText, 'text/html')),
      };
    });

    const resourceCache = new Map<number, string>();
    const loadResourceBytes = async (index: number): Promise<Uint8Array> => {
      const recordIndex = resourceStart + index;
      if (recordIndex >= offsets.length) throw new RangeError('资源记录越界');
      const bytes = await recordBytes(recordIndex);
      const magic = readAscii(bytes, 0, MAGIC_BYTE_LENGTH);
      // 字体记录需解压/去混淆，阅读期用不到；按「取不到」处理（调用方移除对应图片）
      if (magic === RESOURCE_MAGIC_FONT) throw new Error('快路径不提供字体资源');
      if (RESOURCE_MAGIC_MEDIA.includes(magic)) return bytes.subarray(MEDIA_HEADER_SKIP);
      return bytes;
    };
    const loadResource = async (index: number): Promise<string> => {
      const cached = resourceCache.get(index);
      if (cached) return cached;
      const bytes = await loadResourceBytes(index);
      const url = URL.createObjectURL(new Blob([bytes]));
      resourceCache.set(index, url);
      return url;
    };

    const title = exth?.title
      ? unescapeHtml(exth.title)
      : decoder.decode(record0.subarray(titleOffset, titleOffset + titleLength));

    return {
      sectionsParsedAsHtml: true,
      sections,
      metadata: {
        title,
        author: exth?.creator?.map(unescapeHtml),
        language: exth?.language,
      },
      loadRecindex: (recindex: string) => loadResource(Number(recindex) - 1),
      getCover: async () => {
        const offset = exth?.coverOffset != null && exth.coverOffset < UINT32_MAX
          ? exth.coverOffset
          : exth?.thumbnailOffset != null && exth.thumbnailOffset < UINT32_MAX
            ? exth.thumbnailOffset
            : null;
        if (offset == null) return undefined;
        return new Blob([await loadResourceBytes(offset)]);
      },
    };
  } catch {
    // 结构异常一律回落 foliate：快路径只是加速层，不能改变「能打开/不能打开」的判定
    return null;
  }
}
