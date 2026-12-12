// Bulk export helpers: an HTML document → A4 PDF (via html2canvas), and many files → one ZIP.
// No server work and no extra libraries beyond html2canvas, which loads only when first needed.

// ---------- html2canvas (lazy) ----------
let h2cLoading = null;
export function loadHtml2canvas() {
  if (window.html2canvas) return Promise.resolve(window.html2canvas);
  h2cLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/html2canvas.min.js";
    s.onload = () => (window.html2canvas ? resolve(window.html2canvas) : reject(new Error("html2canvas")));
    s.onerror = () => { h2cLoading = null; reject(new Error("html2canvas")); };
    document.head.appendChild(s);
  });
  return h2cLoading;
}

// ---------- CRC-32 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------- ZIP (stored, UTF-8 names) ----------
// files: [{ name: "folder/sub/file.pdf", data: Uint8Array }]. Returns a Blob (application/zip).
// Names are flagged UTF-8 (bit 11) and also carry the Info-ZIP Unicode Path field, so Arabic
// folder and file names open correctly in Windows, macOS, phones and 7-Zip.
export function zipStore(files, when = new Date()) {
  const enc = new TextEncoder();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    // Info-ZIP Unicode Path extra field (0x7075): version 1, CRC of the header name, UTF-8 name.
    const extra = new Uint8Array(4 + 5 + name.length);
    const xv = new DataView(extra.buffer);
    xv.setUint16(0, 0x7075, true); xv.setUint16(2, 5 + name.length, true);
    extra[4] = 1; xv.setUint32(5, crc32(name), true); extra.set(name, 9);

    const lh = new Uint8Array(30 + name.length + extra.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);            // version needed
    lv.setUint16(6, 0x0800, true);        // flags: UTF-8 names
    lv.setUint16(8, 0, true);             // method: stored
    lv.setUint16(10, time, true); lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true); lv.setUint16(28, extra.length, true);
    lh.set(name, 30); lh.set(extra, 30 + name.length);

    const ch = new Uint8Array(46 + name.length + extra.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 0x0314, true);        // made by: UNIX, 2.0
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true); cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true); cv.setUint16(30, extra.length, true);
    cv.setUint16(32, 0, true); cv.setUint16(34, 0, true); cv.setUint16(36, 0, true);
    cv.setUint32(38, (0o100644 << 16) >>> 0, true); // -rw-r--r--
    cv.setUint32(42, offset, true);
    ch.set(name, 46); ch.set(extra, 46 + name.length);

    parts.push(lh, data);
    central.push(ch);
    offset += lh.length + data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

// ---------- PDF (A4, one JPEG per page) ----------
// pages: [{ jpeg: Uint8Array, w, h (pixels), drawH (points) }]; each image is drawn full content width
// from the top margin. footer: ASCII text at the bottom of every page (page numbers are added).
const A4 = { w: 595.28, h: 841.89 };
export const PDF_MARGIN = 28; // points (~10 mm)
const utf16Hex = (s) => "FEFF" + [...String(s)].map((ch) => {
  const c = ch.codePointAt(0);
  if (c <= 0xffff) return c.toString(16).padStart(4, "0");
  const v = c - 0x10000;
  return ((0xd800 + (v >> 10)).toString(16) + (0xdc00 + (v & 0x3ff)).toString(16)).padStart(8, "0");
}).join("").toUpperCase();
const pdfAscii = (s) => String(s).replace(/[^\x20-\x7e]/g, "").replace(/[()\\]/g, "\\$&");

export function pdfFromJpegs(pages, { title = "", footer = "" } = {}) {
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = (x) => { const b = typeof x === "string" ? enc.encode(x) : x; chunks.push(b); pos += b.length; };
  const obj = (n, body) => { offsets[n] = pos; push(`${n} 0 obj\n`); for (const b of [].concat(body)) push(b); push("\nendobj\n"); };

  push("%PDF-1.4\n"); push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // header + binary marker
  const n = pages.length;
  const pageIds = pages.map((_, i) => 5 + i * 3);
  obj(1, `<< /Type /Catalog /Pages 2 0 R >>`);
  obj(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${n} >>`);
  obj(3, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`);
  obj(4, `<< /Producer (HR Platform) /Title <${utf16Hex(title)}> /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}) >>`);
  const cw = A4.w - PDF_MARGIN * 2;
  pages.forEach((p, i) => {
    const pid = pageIds[i], cid = pid + 1, iid = pid + 2;
    const h = Math.min(p.drawH, A4.h - PDF_MARGIN * 2);
    const y = A4.h - PDF_MARGIN - h;
    const foot = pdfAscii(`${footer ? footer + "   |   " : ""}${i + 1} / ${n}`);
    const content = `q\n${cw.toFixed(2)} 0 0 ${h.toFixed(2)} ${PDF_MARGIN} ${y.toFixed(2)} cm\n/Im0 Do\nQ\nBT /F1 7.5 Tf 0.45 g ${PDF_MARGIN} 14 Td (${foot}) Tj ET\n`;
    obj(pid, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im0 ${iid} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${cid} 0 R >>`);
    obj(cid, [`<< /Length ${enc.encode(content).length} >>\nstream\n`, content, `endstream`]);
    obj(iid, [`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`, p.jpeg, `\nendstream`]);
  });
  const total = 5 + n * 3;
  const xref = pos;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += `${String(offsets[i] || 0).padStart(10, "0")} 00000 n \n`;
  push(x);
  push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(pos);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// ---------- page breaks ----------
// blocks: [{ top, bottom }] that must not be split; forced: y positions that start a new page.
// Returns cut positions [0, y1, y2, …, total]. A cut is placed at the top of a block (or a forced
// break), never inside a block; a block taller than a page is cut at the page height.
export function paginate(blocks, total, pageH, forced = []) {
  const inside = (y) => blocks.some((b) => b.top < y - 0.5 && b.bottom > y + 0.5);
  const cands = [...new Set([...blocks.map((b) => Math.round(b.top)), ...forced.map(Math.round)])]
    .filter((y) => y > 0 && y < total && !inside(y)).sort((a, b) => a - b);
  const force = forced.map(Math.round).filter((y) => y > 0 && y < total).sort((a, b) => a - b);
  const cuts = [0];
  let y0 = 0;
  while (total - y0 > pageH + 0.5 || force.some((f) => f > y0 + 1)) {
    const lim = y0 + pageH;
    const f = force.find((v) => v > y0 + 1 && v <= lim);
    let next = f;
    if (next == null) {
      const ok = cands.filter((y) => y > y0 + pageH * 0.25 && y <= lim);
      next = ok.length ? ok[ok.length - 1] : Math.min(total, Math.floor(lim));
    }
    if (next >= total) break;
    cuts.push(next);
    y0 = next;
  }
  cuts.push(total);
  return cuts;
}

// ---------- one document → PDF ----------
// host: a mounted element (fixed width) holding the document. Blocks that must stay whole are
// found by the selectors; elements matching `breakBefore` start a new page.
const KEEP = "tr, .report-head, .ac-reflect, .ac-legend, .rsum, .ad-sigs, .rn-head, .report-doc > p, .rn-page > p, h2, h3";
const canvasToJpeg = (c, q) => new Promise((res, rej) => c.toBlob((b) => (b ? b.arrayBuffer().then((a) => res(new Uint8Array(a)), rej) : rej(new Error("jpeg"))), "image/jpeg", q));

export async function elementToPdf(host, { title = "", footer = "", breakBefore = ".rn-page", quality = 0.82 } = {}) {
  const h2c = await loadHtml2canvas();
  const W = host.offsetWidth;
  // Crisp text, but stay within mobile canvas limits (~16M pixels).
  const scale = Math.max(1, Math.min(2, Math.sqrt(15e6 / Math.max(1, W * host.offsetHeight))));
  let layout = null;
  const canvas = await h2c(host, {
    scale, backgroundColor: "#ffffff", logging: false, windowWidth: 1280,
    onclone: (doc, el) => {
      doc.documentElement.setAttribute("data-theme", "light");
      const r0 = el.getBoundingClientRect();
      const rel = (n) => { const r = n.getBoundingClientRect(); return { top: r.top - r0.top, bottom: r.bottom - r0.top }; };
      layout = {
        h: r0.height,
        blocks: [...el.querySelectorAll(KEEP)].map(rel).filter((b) => b.bottom > b.top),
        forced: breakBefore ? [...el.querySelectorAll(breakBefore)].map((n) => rel(n).top) : [],
      };
    },
  });
  const k = canvas.width / W; // canvas px per CSS px
  const cssH = canvas.height / k;
  const pageH = (W * (A4.h - PDF_MARGIN * 2)) / (A4.w - PDF_MARGIN * 2); // CSS px per page
  const cuts = paginate(layout?.blocks || [], cssH, pageH, layout?.forced || []);
  const pages = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const y0 = Math.round(cuts[i] * k), y1 = Math.min(canvas.height, Math.round(cuts[i + 1] * k));
    const h = Math.max(1, y1 - y0);
    const pc = document.createElement("canvas");
    pc.width = canvas.width; pc.height = h;
    const g = pc.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, pc.width, h);
    g.drawImage(canvas, 0, y0, canvas.width, h, 0, 0, canvas.width, h);
    const jpeg = await canvasToJpeg(pc, quality);
    pages.push({ jpeg, w: pc.width, h, drawH: (h / canvas.width) * (A4.w - PDF_MARGIN * 2) });
    pc.width = pc.height = 0;
  }
  canvas.width = canvas.height = 0; // free memory early
  return pdfFromJpegs(pages, { title, footer });
}

// ---------- file names ----------
// Safe in Windows/macOS/zip: no path separators or reserved characters, no trailing dots/spaces.
export const safeName = (s, fallback = "-") => {
  const v = String(s ?? "").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 90);
  return v || fallback;
};

// CSV text (UTF-8 with BOM so Excel shows Arabic).
export function csv(rows) {
  const cell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return new TextEncoder().encode("﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n");
}

export function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
