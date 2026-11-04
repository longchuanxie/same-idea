# -*- coding: utf-8 -*-
"""按 PDF 实际页码回写 docx 目录占位条目（LibreOffice 导出不更新域的补数方案）。

用法：python patch-toc-pages.py  （在 tools/ 目录下运行；需已生成 ../用户操作手册.pdf）
- 目录条目 = hyperlink 内 PAGEREF separate..end 之间的 <w:t>数字</w:t>
- 实际页码 = 该标题在正文（阿拉伯页码区）的 PDF 页，换算为正文相对页码
- 同时移除封面节空的 <w:pgNumType/>（WPS 兼容，见 docx 技能 common-rules）
"""
import re
import shutil
import zipfile
from pathlib import Path

import pymupdf

HERE = Path(__file__).resolve().parent
MATERIALS = HERE.parent
DOCX = MATERIALS / "用户操作手册.docx"
PDF = MATERIALS / "用户操作手册.pdf"

# ── 1. 从 PDF 建立标题 → 正文页码 ──
doc = pymupdf.open(PDF)
pages_norm = [re.sub(r"\s+", "", p.get_text()) for p in doc]


def last_page_containing(text):
    needle = re.sub(r"\s+", "", text)
    hit = [i for i, p in enumerate(pages_norm) if needle in p]
    return hit[-1] if hit else None


body_first = last_page_containing("1软件概述")
if body_first is None:
    raise SystemExit("body first page not found")
# 目录页也含全部标题文本，取“最后一次出现”即正文位置；正文第 1 章本身取最后出现需防误判：
# 「1 软件概述」还会出现在页眉吗？页眉是软件名+手册名，不含章节号，安全。
print(f"body starts at pdf page {body_first + 1}")

# ── 2. 解析 docx 目录条目并回写 ──
with zipfile.ZipFile(DOCX) as z:
    xml = z.read("word/document.xml").decode("utf-8")
    others = {n: z.read(n) for n in z.namelist() if n != "word/document.xml"}

entry_re = re.compile(
    r'(<w:hyperlink w:anchor="_Toc\d+"[^>]*>.*?<w:t>(.*?)</w:t>.*?'
    r'<w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>)(\d+)(</w:t>)',
    re.S,
)

patched = 0
misses = []


def repl(m):
    global patched
    heading = m.group(2)
    page_idx = last_page_containing(heading)
    if page_idx is None or page_idx < body_first:
        misses.append(heading)
        return m.group(0)
    body_page = page_idx - body_first + 1
    patched += 1
    return f"{m.group(1)}{body_page}{m.group(4)}"


xml_new = entry_re.sub(repl, xml)
# 封面节空 pgNumType 清除（docx-js 产物，WPS 解析歧义）
xml_new = xml_new.replace("<w:pgNumType/>", "")

tmp = DOCX.with_suffix(".tmp.docx")
with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("word/document.xml", xml_new)
    for name, data in others.items():
        z.writestr(name, data)
shutil.move(tmp, DOCX)

print(f"patched {patched} toc entries; misses: {misses or 'none'}")
