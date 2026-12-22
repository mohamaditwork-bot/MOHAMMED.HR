// Update files exported from the government platforms (Qiwa, Muqeem, Ajeer list...).
// Each file type is recognised by its column names; the matching handler applies
// the changes and returns a short report of what changed.
import * as XLSXns from "xlsx";
import { sheetRows } from "./parse.js";
import { toTrash, restoreFromTrash } from "./trash.js";
import { renewContractDoc } from "./renewals.js";
import { createAppraisal, TOKEN_RE } from "./appraisals.js";
import { CRITERIA_SETS, defaultSetFor } from "../public/js/appraisal-criteria.js";
import { docApplies, docStatus, deptAr, leaveSpells, spellState, ATT_CODES, DEFAULT_SETTINGS, platformVerdict } from "../public/js/logic.js";

const XLSX = XLSXns.SSF ? XLSXns : XLSXns.default;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, "0");
const txt = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
const idOf = (v) => {
  const s = txt(v);
  return s && /^\d{10}$/.test(s.replace(/\s+/g, "")) ? s.replace(/\s+/g, "") : null;
};

// ---------- dates (ISO, "Jan 8, 2026 4:46 PM", d/m/yyyy, Hijri d/m/14xx) ----------
const hijriFmt = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", { day: "numeric", month: "numeric", year: "numeric", timeZone: "UTC" });
function hijriParts(ms) {
  const p = Object.fromEntries(hijriFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { d: +p.day, m: +p.month, y: parseInt(p.year, 10) };
}
export function hijriToISO(hd, hm, hy) {
  // Approximate, then walk to the exact Umm al-Qura day.
  let ms = Date.UTC(Math.round(hy * 0.970229 + 621.5643), 0, 1) + ((hm - 1) * 29.53 + (hd - 1)) * 864e5;
  for (let i = 0; i < 120; i++) {
    const h = hijriParts(ms);
    const diff = (hy - h.y) * 354 + (hm - h.m) * 29.5 + (hd - h.d);
    if (h.y === hy && h.m === hm && h.d === hd) return new Date(ms).toISOString().slice(0, 10);
    ms += Math.sign(diff) * Math.max(1, Math.round(Math.abs(diff))) * 864e5;
  }
  return null;
}
export function anyDate(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  const s = String(v).trim();
  if (ISO.test(s.slice(0, 10))) return s.slice(0, 10);
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    const [d, mo, y] = [+m[1], +m[2], +m[3]];
    if (y < 1600) return hijriToISO(d, mo, y);
    return `${y}-${pad(mo)}-${pad(d)}`;
  }
  m = s.match(/^([A-Za-z]{3}) (\d{1,2}), (\d{4})/);
  if (m) {
    const mon = "JanFebMarAprMayJunJulAugSepOctNovDec".indexOf(m[1]) / 3 + 1;
    if (mon > 0) return `${m[3]}-${pad(mon)}-${pad(+m[2])}`;
  }
  return null;
}

// Table of objects from a sheet whose header row contains `must`.
function table(ws, must) {
  const rows = sheetRows(ws);
  const h = rows.findIndex((r) => r.some((c) => typeof c === "string" && c.trim() === must));
  if (h < 0) return { header: [], rows: [] };
  const header = rows[h].map((c) => (c === null ? "" : String(c).trim()));
  return { header, raw: rows.slice(h + 1), rows: rows.slice(h + 1).filter((r) => r.some((c) => c !== null)).map((r) => Object.fromEntries(header.map((k, i) => [k, r[i]]))) };
}

const TYPES = [
  { key: "main", label: "ملف الموظفين والعمالة الرئيسي", test: (names) => names.includes("بيانات الموظفين") },
  // Casual workers now come in their own file, so a Master may hold only Active / Third Parti / Permenant Leavers.
  { key: "master", label: "ملف البيانات الرئيسي (Master Data)", test: (names) => names.some((n) => /^active$/i.test(n.trim())) && names.some((n) => /^casual$|perm[ae]n[ae]nt leavers|^third/i.test(n.trim())) },
  { key: "gosi_left", label: "التأمينات — المشتركين غير النشطين", test: (names, hdr) => names.some((n) => /المشتركين غير النشطين/.test(n)) || (hdr.includes("الاجر الخاضع للاشتراك") && hdr.includes("تاريخ المغادرة")) },
  { key: "gosi", label: "التأمينات — المشتركين النشطين", test: (names, hdr) => names.some((n) => /المشتركين النشطين/.test(n) && !/غير/.test(n)) || hdr.includes("الاجر الخاضع للاشتراك") },
  { key: "fixes", label: "تصحيحات يدوية", test: (names, hdr) => names.some((n) => n.trim() === "تصحيحات") || (hdr.includes("الإجراء") && hdr.includes("رقم الهوية")) },
  { key: "contracts", label: "العقود (قوى)", test: (_, hdr) => hdr.includes("Contract status") },
  { key: "attendance", label: "الحضور الشهري (OASYS)", test: (_, hdr, first) => /OASYS|Monthly Attendance/i.test(first) },
  { key: "casual", label: "العمالة المؤقتة (Casual)", test: (_, hdr, first) => /CASUAL (STAFF )?LIST/i.test(first) }, // «… CASUAL STAFF LIST» since 15/12
  { key: "housing", label: "سكن الموظفين والعمالة", test: (_, hdr, first) => /HOUSING DETAIL/i.test(first) || (hdr.includes("ROOM NO") && hdr.includes("TYPE OF ROOM")) },
  { key: "dependents", label: "مقيم — التابعين", test: (_, hdr) => hdr.includes("صلة القرابة") && hdr.includes("رقم إقامة رب الأسرة") },
  { key: "residents", label: "مقيم — المقيمين النشطين", test: (_, hdr) => hdr.includes("تاريخ انتهاء الجواز") && hdr.includes("تاريخ انتهاء الاقامة") },
  { key: "exitreentry", label: "تأشيرات الخروج والعودة", test: (_, hdr) => hdr.some((h) => h.startsWith("مدة التأشيرة")) && hdr.includes("نوع التأشيرة") }, // issued and extended
  { key: "renewals", label: "الإقامات المجددة", test: (_, hdr) => hdr.includes("مدة التجديد") },
  { key: "professions", label: "تغيير المهن", test: (_, hdr) => hdr.includes("المهنة الجديدة") },
  { key: "finalexit", label: "تأشيرات الخروج النهائي", test: (_, hdr) => hdr.includes("السفر قبل تاريخ بالميلادي") },
  { key: "transfers", label: "نقل الخدمات (الإقامات المنقولة)", test: (_, hdr) => hdr.includes("اسم صاحب العمل القديم") },
  { key: "services", label: "سجل الخدمات التفاعلية", test: (_, hdr) => hdr.includes("نوع الخدمة") },
  { key: "tasks", label: "تصدير المتابعات", test: (_, hdr) => hdr.includes("التصنيف") && hdr.includes("العنوان") },
];

export function detectWorkbook(buf) {
  const wb = XLSX.read(buf, { type: "array", cellNF: true, cellDates: false });
  const names = wb.SheetNames;
  const first = sheetRows(wb.Sheets[names[0]]);
  const hdr = (first.find((r) => r.filter((c) => c !== null).length >= 3) || []).map((c) => (c === null ? "" : String(c).trim()));
  const firstText = String((first[0] || []).find((c) => c !== null) || "");
  const type = TYPES.find((t) => t.test(names, hdr, firstText)) || null;
  return { wb, type };
}

// ---------- database helpers ----------
async function people(db) {
  const rows = await db.query("SELECT id, kind, status, name_ar, name_en, id_no, iqama_job, platform FROM employees");
  return new Map(rows.filter((r) => r.id_no).map((r) => [r.id_no, r]));
}
async function upsertDoc(db, employeeId, type, { number, issue, expiry, details } = {}) {
  await db.query(
    `INSERT INTO documents (employee_id, doc_type, number, issue_date, expiry_date, details) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (employee_id, doc_type) DO UPDATE SET number = COALESCE(EXCLUDED.number, documents.number),
       issue_date = COALESCE(EXCLUDED.issue_date, documents.issue_date), expiry_date = COALESCE(EXCLUDED.expiry_date, documents.expiry_date),
       details = COALESCE(EXCLUDED.details, documents.details), updated_at = now()`,
    [employeeId, type, number ?? null, issue ?? null, expiry ?? null, details ? JSON.stringify(details) : null]
  );
}
async function docExpiry(db, employeeId, type) {
  const r = await db.query("SELECT expiry_date FROM documents WHERE employee_id = $1 AND doc_type = $2", [employeeId, type]);
  const v = r[0]?.expiry_date;
  return v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null;
}
// Result + note of a staff member's platform row, recomputed from the marks (labour rows carry no result).
function withVerdict(p, emp) {
  if (emp?.kind && emp.kind !== "staff") return p;
  const v = platformVerdict(p, emp);
  p.result = v.result;
  if (v.note) p.note = v.note; else delete p.note;
  return p;
}
async function setPlatform(db, emp, patch) {
  const p = withVerdict({ ...(emp.platform || {}), ...patch }, emp);
  emp.platform = p;
  await db.query("UPDATE employees SET platform = $1, updated_at = now() WHERE id = $2", [JSON.stringify(p), emp.id]);
}
async function addTask(db, category, title, person, idNo, details) {
  const ex = await db.query("SELECT id FROM tasks WHERE status = 'open' AND title = $1 AND COALESCE(id_no,'') = COALESCE($2,'')", [title, idNo]);
  if (ex.length) return;
  await db.query("INSERT INTO tasks (category, title, person, id_no, details, status, source) VALUES ($1,$2,$3,$4,$5,'open','update')", [category, title, person, idNo, details]);
}
const nm = (e) => e.name_ar || e.name_en || e.id_no;

// ---------- handlers ----------
const H = {};

H.contracts = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "Contract status");
  const map = await people(db);
  const by = new Map();
  for (const r of rows) {
    const id = idOf(r["Employee ID"]);
    if (!id) continue;
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(r);
  }
  const out = [];
  let ok = 0;
  for (const [id, list] of by) {
    let gone = null;
    const active = list.find((x) => txt(x["Contract status"]) === "ساري");
    const e = map.get(id);
    if (e && e.kind === "staff" && e.status !== "left") {
      await setPlatform(db, e, { qiwa_contract: active ? "✔" : "✖", qiwa_contract_status: txt((active || list[list.length - 1])["Contract status"]) });
      if (active) ok++;
      else {
        out.push(`⚠️ ${nm(e)} (${id}) ما عنده عقد ساري في قوى — الحالة: ${txt(list[list.length - 1]["Contract status"])}`);
        await addTask(db, "platform", "بدون عقد ساري في قوى", nm(e), id, txt(list[list.length - 1]["Contract status"]));
      }
    } else if (active && !e && (await removedByHand(db, id))) {
      out.push(`⏭ ${txt(active["Employee name"])} (${id}) عقده ساري في قوى بس سبق وانشال يدويًا (غادر) — تأكد من إنهاء عقده في قوى`);
    } else if (active && !e && (gone = await leftBefore(db, id, anyDate(active["Created at"])))) {
      // In the leavers record (Master «Permenant Leavers») and this contract is older than the last working day:
      // the contract was never ended in Qiwa — not a new hire. A contract made after leaving is a real rehire.
      out.push(`⏭ ${txt(active["Employee name"])} (${id}) غادر (آخر يوم ${gone}) وعقده لسا ساري في قوى — أنهِ عقده في قوى، ما انضاف`);
    } else if (active && !e) {
      // New hire: an active Qiwa contract but not in the system yet → add as staff right away.
      const name = txt(active["Employee name"]) || id;
      const joined = anyDate(active["Created at"]);
      const r = await db.query(
        "INSERT INTO employees (kind, status, id_no, name_ar, nationality, join_date, platform) VALUES ('staff','active',$1,$2,$3,$4,$5) RETURNING id, kind, status, name_ar, name_en, id_no, platform",
        [id, name, id.startsWith("1") ? "سعودي" : null, joined, JSON.stringify({ qiwa_contract: "✔", qiwa_contract_status: "ساري" })]
      );
      map.set(id, r[0]);
      ok++;
      out.push(`➕ موظف جديد من قوى: ${name} (${id}) — انضاف للموظفين، كمّل بياناته (المسمى الوظيفي والمهنة والقسم والراتب)`);
      await addTask(db, "platform", "موظف جديد من قوى — كمّل بياناته", name, id, "المسمى الوظيفي ومهنة قوى والقسم والراتب");
    }
  }
  return { summary: `${ok} موظف عقدهم ساري`, changes: out };
};

// Housing sheet (rooms → occupants). People are matched by mobile, then by name; the room goes on the
// employee / labourer record and the whole sheet is kept as the latest housing snapshot.
const roomKey = (n) => String(n || "").toLowerCase().replace(/[^a-z\u0600-\u06ff ]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !["md", "mohd", "mohammad", "mohammed", "muhammad", "mohamed", "mohamad"].includes(w));
const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? d[i - 2][j - 2] + 1 : Infinity);
  return d[a.length][b.length];
};
// How well one written name token fits a token of the record (spelling varies: Yous/Youssef, Jamal/Gamal, Suboj/Sobuj).
const tokSim = (a, b) => {
  if (a === b) return 1;
  if (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))) return 0.9;
  if (Math.min(a.length, b.length) < 4) return 0;
  const r = 1 - lev(a, b) / Math.max(a.length, b.length);
  if (r >= 0.7) return r;
  // vowels written another way (Suboj/Sobuj): the same consonants in the same order
  const ca = a.replace(/[aeiouy]/g, ""), cb = b.replace(/[aeiouy]/g, "");
  return ca.length >= 3 && ca === cb ? 0.8 : 0;
};
// Score of a written name against a record's name tokens (also tries two record tokens written as one: Abdustaar = Abdus Sattar).
const nameScore = (k, ek) => {
  const pool = [...ek, ...ek.slice(1).map((w, i) => ek[i] + w)];
  const parts = k.map((w) => Math.max(0, ...pool.map((x) => tokSim(w, x))));
  // a single written name (Ikram, Ammar) must be the person's first name, not a middle one
  const first = k.length === 1 ? tokSim(k[0], ek[0] || "") >= 0.7 : true;
  return { s: first ? parts.reduce((a, b) => a + b, 0) / k.length : 0, strong: parts.some((x) => x >= 0.8) };
};
const mob9 = (v) => { const d = String(v || "").replace(/\D/g, "").slice(-9); return /^5\d{8}$/.test(d) ? d : null; };
// Drivers living in the hotel's housing are outside the system — nothing to link.
const isDriver = (...v) => /driver|سائق/i.test(v.filter(Boolean).join(" "));
const platformOf = (e) => (typeof e?.platform === "string" ? JSON.parse(e.platform || "{}") : e?.platform) || {};
const housingNames = (e) => { const a = platformOf(e).housing_names; return Array.isArray(a) ? a : []; };
H.housing = async (db, wb) => {
  const rows = sheetRows(wb.Sheets[wb.SheetNames[0]]);
  const hi = rows.findIndex((r) => r.some((c) => /^room\s*no$/i.test(String(c || "").trim())));
  if (hi < 0) return { summary: "ما لقيت عمود ROOM NO", changes: [] };
  const H0 = rows[hi].map((c) => String(c || "").trim().toLowerCase());
  const col = (re) => H0.findIndex((h) => re.test(h));
  const cRoom = col(/^room\s*no$/), cType = col(/type of room/), cName = col(/^name$/), cDept = col(/d[e]?partment/), cPos = col(/^position$/), cMob = col(/^(number|mobile)$/), cNat = col(/^nationality$/);
  const list = [];
  let room = null, type = null;
  for (const r of rows.slice(hi + 1)) {
    const name = txt(r[cName]);
    if (/^room\s*no$/i.test(String(r[cRoom] || "").trim()) || /^name$/i.test(name || "")) { room = null; continue; } // a repeated header (second floor)
    if (txt(r[cRoom])) { room = txt(r[cRoom]); type = txt(r[cType]) || null; }
    if (!name || !room) continue;
    const empty = /^emp(t|ty|aty)$/i.test(name.replace(/\s+/g, ""));
    const note = /gaming\s*room/i.test(name) ? "Gaming Room" : null; // a room used for something else, not beds
    list.push({ room, type, name: note ? null : name, dept: txt(r[cDept]), pos: txt(r[cPos]), mobile: mob9(r[cMob]), nat: txt(r[cNat]), empty, note });
  }
  const emps = await db.query("SELECT id, kind, company, name_ar, name_en, mobile, room, platform FROM employees WHERE status <> 'left'");
  const byMob = new Map();
  for (const e of emps) { const m = mob9(e.mobile); if (m) byMob.set(m, e); }
  // Names linked by hand (corrections «سكن»: TARIQ = Tarek …) come first; a name given to two people links neither.
  const byAlias = new Map();
  for (const e of emps) for (const a of housingNames(e)) byAlias.set(a, byAlias.has(a) ? null : e);
  // Best record for a written name: must cover the name well, have one strong token, and clearly beat the next one.
  // The «department» column of the casual rooms holds the company — it breaks ties between same-name people.
  const nameHit = (name, dept, taken) => {
    const k = roomKey(name);
    if (!k.length) return null;
    const dk = String(dept || "").toLowerCase().replace(/[^a-z]/g, "");
    const scored = emps.filter((e) => !taken.has(e.id)).map((e) => {
      const { s, strong } = nameScore(k, roomKey(e.name_en).concat(roomKey(e.name_ar)));
      const co = String(e.company || "").toLowerCase().replace(/[^a-z]/g, "");
      return { e, s: s + (dk.length > 2 && co.includes(dk) ? 0.15 : 0), strong };
    }).filter((x) => x.strong && x.s >= 0.75).sort((a, b) => b.s - a.s);
    if (!scored.length) return null;
    // two people fit about as well — leave it to a person (unless only the first is a full match)
    if (scored[1] && scored[0].s - scored[1].s < 0.12 && !(scored[0].s >= 0.99 && scored[1].s < 0.99)) return null;
    return scored[0].e;
  };
  const out = [];
  let matched = 0, filled = 0;
  const seen = new Map(); // employee id → housing row
  await db.query("DELETE FROM housing");
  for (const h of list) {
    let e = null;
    if (!h.empty) {
      if (!h.note) {
        // A mobile counts only when the name agrees too — old numbers in the records can belong to someone else now.
        const m = h.mobile && byMob.get(h.mobile);
        const k = roomKey(h.name);
        const mk = roomKey(m?.name_en).concat(roomKey(m?.name_ar));
        const agrees = m && (!k.length || k.some((w) => mk.some((x) => w === x || (Math.min(w.length, x.length) >= 3 && (w.startsWith(x) || x.startsWith(w))) || 1 - lev(w, x) / Math.max(w.length, x.length) >= 0.65)));
        const a = byAlias.get(k.join(" "));
        e = a && !seen.has(a.id) ? a : m && !seen.has(m.id) && agrees ? m : nameHit(h.name, h.dept, seen);
      }
      if (e) {
        seen.set(e.id, h); matched++;
        if (!mob9(e.mobile) && h.mobile) {
          await db.query("UPDATE employees SET mobile = $1, updated_at = now() WHERE id = $2", ["0" + h.mobile, e.id]);
          filled++; out.push(`📱 ${e.name_ar || e.name_en}: الجوال ← 0${h.mobile}`);
        } else if (h.mobile && mob9(e.mobile) !== h.mobile) out.push(`ℹ️ ${e.name_ar || e.name_en}: جوال السكن 0${h.mobile} يختلف عن النظام ${e.mobile} — ما تغيّر`);
      } else if (!h.note && isDriver(h.pos, h.dept)) out.push(`ℹ️ ${h.name} (غرفة ${h.room}) سائق — من خارج النظام`);
      else if (!h.note) out.push(`❔ ${h.name} (غرفة ${h.room}${h.dept ? " — " + h.dept : ""}) ما لقيته في النظام`);
    }
    await db.query("INSERT INTO housing (room, room_type, name, department, position, mobile, nationality, employee_id, empty, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [h.room, h.type, h.empty ? null : h.name, h.dept, h.pos, h.mobile ? "0" + h.mobile : null, h.nat, e?.id ?? null, h.empty, h.note]);
  }
  // Room on the person's record: set for everyone in the sheet, cleared for whoever is no longer in it.
  let roomed = 0;
  for (const e of emps) {
    const h = seen.get(e.id), want = h?.room ?? null;
    if ((e.room || null) !== want) { await db.query("UPDATE employees SET room = $1, room_type = $2, updated_at = now() WHERE id = $3", [want, h?.type ?? null, e.id]); roomed++; }
  }
  const people = list.filter((h) => !h.empty && !h.note).length, empty = list.filter((h) => h.empty).length;
  const rooms = new Set(list.filter((h) => !h.note).map((h) => h.room)).size;
  return { summary: `${rooms} غرفة • ${people} ساكن • ${empty} سرير فاضي • ${matched} انربطوا بملفاتهم • ${filled} جوال انضاف • ${roomed} غرفة تحدّثت`, changes: out };
};

H.casual = async (db, wb) => {
  const map = await people(db);
  const NAT = /(i|ese|ian|ani|ino)$/i;
  const today = new Date().toISOString().slice(0, 10);
  // "4/23/2026" (month first), "21/11/2026", "21/11/Trail" (on trial since that day) or an ISO date.
  const cdate = (v, join = false) => {
    const s = txt(v);
    if (!s) return { d: null };
    let d = null, trial = /trai?l/i.test(s);
    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (ISO.test(s.slice(0, 10))) d = s.slice(0, 10);
    else if (m) { let [a, b] = [+m[1], +m[2]]; if (b > 12) [a, b] = [b, a]; d = `${m[3]}-${pad(b)}-${pad(a)}`; }
    else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\//))) d = `${today.slice(0, 4)}-${pad(+m[2])}-${pad(+m[1])}`;
    // A joining date far in the future is a typo in the year (an Ajeer expiry is meant to be in the future).
    if (join && d && d > today && (Date.parse(d) - Date.parse(today)) / 864e5 > 60) d = `${+d.slice(0, 4) - 1}${d.slice(4)}`;
    return { d, trial };
  };
  const parse = (ws, left) => {
    const all = sheetRows(ws);
    // Columns by header (newer lists put a staff «ID No» before «Name»); the old fixed places when there is none.
    const hi = all.findIndex((r) => r.some((c) => /^(name|joining date)$/i.test(String(c ?? "").trim())));
    const hdr = hi >= 0 ? all[hi].map((c) => String(c ?? "").trim().toLowerCase()) : null;
    const col = (re) => (hdr ? hdr.findIndex((h) => re.test(h)) : -1);
    const cJoin = col(/^joining date$/), cAjeer = col(/^ajeer (last |expiry )?date$/), cReason = col(/^reason$/);
    const cNat = col(/^nationality$/), cComp = col(/^company$/);
    const cName = col(/^name$/) >= 0 ? col(/^name$/) : 1;
    const cDept = col(/^department$/) >= 0 ? col(/^department$/) : cName + 1;
    const cPos = col(/^position$/) >= 0 ? col(/^position$/) : cName + 2;
    const rows = hi >= 0 ? all.slice(hi + 1) : all.slice(2);
    const out = [];
    for (const r of rows) {
      const name = txt(r[cName]);
      if (!name || /^name$/i.test(name)) continue;
      const cells = r.slice(cPos + 1).map(txt);
      const iqama = r.map(idOf).find((x) => x && x.startsWith("2"));
      const dates = r.filter((c) => typeof c === "string" && ISO.test(c));
      const ni = cells.findIndex((c) => c && NAT.test(c) && !/\d/.test(c));
      // By header when the list has one (a misspelt nationality must not lose the company); else guessed by position.
      const nationality = cNat >= 0 ? txt(r[cNat]) || null : ni >= 0 ? cells[ni] : null;
      const company = cComp >= 0 ? txt(r[cComp]) || null : ni >= 0 ? cells.slice(ni + 1).find((c) => c && !/\d/.test(c) && !/^(yes|no)$/i.test(c)) : null;
      const mobile = r.map(txt).find((c) => c && /^5\d{8}/.test(c.replace(/\D/g, "")) && c.replace(/\D/g, "").length === 9);
      const jd = cJoin >= 0 ? cdate(r[cJoin], true) : { d: dates[0] || null };
      const ad = cAjeer >= 0 ? cdate(r[cAjeer]).d : dates[1] || null;
      out.push({ name, dept: txt(r[cDept]), pos: txt(r[cPos]), iqama, nationality, company, mobile: mobile ? mobile.replace(/\D/g, "") : null, join: jd.d, trial: jd.trial, ajeer: left ? null : ad, reason: left ? txt(cReason >= 0 ? r[cReason] : r[r.length - 1]) : null });
    }
    return out;
  };
  // Sheets by name: the leavers sheet («Levers» / «Leavers» / «Left»; the second sheet in the old two-sheet file),
  // the first sheet plus any «Third Party Staff» sheet are people on the job.
  const names = wb.SheetNames;
  const leftSheet = names.find((n) => /lea?vers?|left/i.test(n)) ?? (names.length === 2 ? names[1] : null);
  const workSheets = names.filter((n, i) => n !== leftSheet && (i === 0 || /third\s*part/i.test(n)));
  const active = workSheets.flatMap((n) => parse(wb.Sheets[n], false));
  const left = leftSheet ? parse(wb.Sheets[leftSheet], true) : [];
  const out = [];
  let added = 0, updated = 0, gone = 0;
  for (const w of active) {
    if (!w.iqama) { out.push(`⚠️ ${w.name}: بدون رقم إقامة في الملف`); continue; }
    let e = map.get(w.iqama);
    if (!e && (await removedByHand(db, w.iqama))) { out.push(`⏭ ${w.name} (${w.iqama}) سبق وانشال يدويًا — ما انضاف`); continue; }
    if (!e) {
      const r = await db.query(
        `INSERT INTO employees (kind, status, name_ar, name_en, id_no, nationality, company, department, job_title, mobile, join_date, notes)
         VALUES ('labor','active',$1,$1,$2,$3,$4,$5,$6,$7,$8,'أضيف من ملف Casual') RETURNING id, kind, status, name_ar, name_en, id_no, platform`,
        [w.name, w.iqama, w.nationality, w.company, w.dept, w.pos, w.mobile, w.join]
      );
      e = r[0];
      map.set(w.iqama, e);
      added++;
      out.push(`➕ عامل جديد: ${w.name} (${w.iqama}) — ${w.company || "بدون شركة"}`);
    } else {
      // a missing mobile is taken from the list (an existing one is never overwritten)
      await db.query("UPDATE employees SET status = 'active', company = COALESCE($1, company), mobile = COALESCE(NULLIF(mobile, ''), $3), updated_at = now() WHERE id = $2",
        [w.company, e.id, w.mobile ? "0" + w.mobile.slice(-9) : null]);
      updated++;
    }
    if (w.ajeer) await upsertDoc(db, e.id, "ajeer", { expiry: w.ajeer });
    if (w.trial) {
      // On the 7-day trial: iqama/Ajeer not registered yet — shown as «قيد الإصدار», not as missing.
      const note = `فترة تجربة 7 أيام${w.join ? ` — من ${w.join.slice(8, 10)}/${w.join.slice(5, 7)}` : ""}`;
      for (const t of w.ajeer ? ["iqama"] : ["iqama", "ajeer"]) {
        if (await docExpiry(db, e.id, t)) continue;
        await upsertDoc(db, e.id, t, { details: { pending: true, pending_note: note } });
      }
      out.push(`🕒 ${w.name} (${w.iqama}) — ${note}`);
    } else if (!w.ajeer) out.push(`⚠️ ${w.name} (${w.iqama}) بدون تاريخ أجير`);
  }
  const stillActive = new Set(active.map((w) => w.iqama).filter(Boolean));
  const nameKey = (n) => String(n || "").toLowerCase().replace(/[^a-z\u0600-\u06ff]/g, "");
  const activeNames = new Set(active.map((w) => nameKey(w.name)));
  for (const w of left) {
    const e = w.iqama && !stillActive.has(w.iqama) && map.get(w.iqama);
    // Left the casual list because they became permanent staff (Master Data «Active»): not a leaver.
    if (e && e.kind === "staff" && e.status !== "left") { out.push(`↪ ${nm(e)} (${w.iqama}) في ورقة مغادري Casual بس صار موظف دائم — ما انشال`); continue; }
    if (e && e.status !== "left") {
      // Same name still on the current list (often with a mistyped iqama), or a document confirmed by hand
      // (e.g. a renewed Ajeer): the leavers sheet is older than that — keep them and say so.
      if (activeNames.has(nameKey(w.name))) { out.push(`⚠️ ${nm(e)} (${w.iqama}) في ورقة المغادرين بس اسمه في الكشف الحالي — ما انشال، تأكد من رقم إقامته`); continue; }
      if ((await db.query("SELECT 1 FROM documents WHERE employee_id = $1 AND details->>'manual' = 'true' LIMIT 1", [e.id])).length) {
        out.push(`⚠️ ${nm(e)} (${w.iqama}) في ورقة المغادرين بس عنده وثيقة مؤكدة حديثًا — ما انشال`);
        continue;
      }
      await noteLeaver(db, e.id, w.reason);
      await toTrash(db, "employees", e.id, { name: "استيراد Casual — غادر" });
      await db.query("DELETE FROM employees WHERE id = $1", [e.id]);
      gone++;
      out.push(`➖ غادر وانشال من النظام (محفوظ في السلة): ${nm(e)} (${w.iqama})${w.reason ? " — " + w.reason : ""}`);
    }
  }
  // The list is the whole contractor labour: workers here who are not on it are taken off, so the count matches
  // the file. Transferred staff (منقولين / طرف ثالث — Master «Third Parti») are not on this list and stay.
  const laborNow = (await db.query("SELECT id, id_no, kind, status, company, name_ar, name_en FROM employees WHERE kind = 'labor' AND status <> 'left'"))
    .filter((e) => !/^(منقولين|طرف ثالث)/.test(String(e.company || "")));
  const sync = await syncToList(db, map, laborNow, (id) => stillActive.has(id), active.length, "Casual", "مو موجود في كشف Casual", async (e) => {
    if (activeNames.has(nameKey(e.name_en)) || activeNames.has(nameKey(e.name_ar))) return `⚠️ ${nm(e)} (${e.id_no}) مو في كشف Casual برقم إقامته بس اسمه موجود — ما انشال، تأكد من رقم إقامته`;
    if ((await db.query("SELECT 1 FROM documents WHERE employee_id = $1 AND details->>'manual' = 'true' LIMIT 1", [e.id])).length) return `⚠️ ${nm(e)} (${e.id_no}) مو في كشف Casual بس عنده وثيقة مؤكدة حديثًا — ما انشال`;
    return null;
  });
  out.push(...sync.out);
  gone += sync.removed;
  return { summary: `${active.length} على رأس العمل • ${added} جديد • ${updated} محدّث • ${gone} غادروا`, changes: out };
};

H.residents = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "رقم الاقامة");
  const map = await people(db);
  const out = [];
  let n = 0;
  const outside = [];
  for (const r of rows) {
    const id = idOf(r["رقم الاقامة"]);
    const e = id && map.get(id);
    if (!e) { if (id) out.push(`❔ ${txt(r["الاسم"])} (${id}) في مقيم وغير موجود بالموقع`); continue; }
    const iq = anyDate(r["تاريخ انتهاء الاقامة"]);
    const pp = anyDate(r["تاريخ انتهاء الجواز"]);
    const before = await docExpiry(db, e.id, "iqama");
    if (iq) await upsertDoc(db, e.id, "iqama", { expiry: iq, issue: anyDate(r["تاريخ اصدار الاقامة"]) });
    if (pp) await upsertDoc(db, e.id, "passport", { expiry: pp, number: txt(r["رقم الجواز"]) });
    if (iq && before && iq !== before) out.push(`🔄 ${nm(e)}: انتهاء الإقامة ${before} ← ${iq}`);
    const isOut = txt(r["خارج المملكه"]) === "نعم";
    await setPlatform(db, e, { muqeem: "✔", outside_ksa: isOut ? "نعم" : "لا" });
    if (isOut) outside.push(nm(e));
    await db.query(
      "UPDATE documents SET details = COALESCE(details, '{}'::jsonb) || $1::jsonb WHERE employee_id = $2 AND doc_type = 'exit_reentry'",
      [JSON.stringify({ outside: isOut ? "نعم" : "لا" }), e.id]
    );
    if (txt(r["المهنة"]) && txt(r["المهنة"]) !== e.iqama_job) await db.query("UPDATE employees SET iqama_job = $1 WHERE id = $2", [txt(r["المهنة"]), e.id]);
    n++;
  }
  if (outside.length) out.unshift(`✈️ خارج المملكة الآن (${outside.length}): ${outside.join("، ")}`);
  return { summary: `${n} مقيم تم تحديث إقاماتهم وجوازاتهم`, changes: out };
};

H.dependents = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "رقم الاقامة");
  const map = await people(db);
  let n = 0;
  const out = [];
  for (const r of rows) {
    const id = idOf(r["رقم الاقامة"]);
    const rel = txt(r["صلة القرابة"]);
    if (!id || !rel) continue;
    const head = map.get(idOf(r["رقم إقامة رب الأسرة"]));
    const pp = anyDate(r["تاريخ انتهاء الجواز"]);
    await db.query(
      `INSERT INTO dependents (employee_id, name, iqama_no, relation, passport_expiry) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (iqama_no) DO UPDATE SET employee_id = COALESCE(EXCLUDED.employee_id, dependents.employee_id), name = EXCLUDED.name,
         relation = EXCLUDED.relation, passport_expiry = COALESCE(EXCLUDED.passport_expiry, dependents.passport_expiry)`,
      [head?.id ?? null, txt(r["الاسم"]), id, rel, pp]
    );
    n++;
  }
  return { summary: `${n} تابع تم تحديثهم`, changes: out };
};

H.exitreentry = async () => ({ summary: "تأشيرات الخروج والعودة ما تنحفظ في النظام (حسب طلبك) — ما تغيّر شي", changes: [] });

H.renewals = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "رقم الإقامة");
  const map = await people(db);
  const latest = new Map();
  for (const r of rows) {
    const id = idOf(r["رقم الإقامة"]);
    const exp = anyDate(r["تاريخ انتهاء الاقامة"]);
    if (id && exp && (!latest.get(id) || exp > latest.get(id))) latest.set(id, exp);
  }
  let n = 0;
  const out = [];
  for (const [id, exp] of latest) {
    const e = map.get(id);
    if (!e) continue;
    const cur = await docExpiry(db, e.id, "iqama");
    if (!cur || exp > cur) {
      await upsertDoc(db, e.id, "iqama", { expiry: exp });
      out.push(`🔄 ${nm(e)}: الإقامة مجددة حتى ${exp}`);
      n++;
    }
  }
  return { summary: `${n} إقامة تحدّث تاريخها من سجل التجديد`, changes: out };
};

H.professions = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "رقم الإقامة");
  const map = await people(db);
  const out = [];
  const norm = (s) => String(s || "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
  // One person can change twice (e.g. cook → a step in between → kitchen worker): only their latest change counts.
  const at = (r) => { const v = r["تاريخ العملية"], t = Date.parse(String(v ?? "")); return Number.isFinite(t) ? t : Date.parse(anyDate(v) || "") || 0; };
  const latest = new Map();
  for (const r of rows) { const k = idOf(r["رقم الإقامة"]); if (k && (!latest.has(k) || at(r) >= at(latest.get(k)))) latest.set(k, r); }
  for (const r of latest.values()) {
    const e = map.get(idOf(r["رقم الإقامة"]));
    const nw = txt(r["المهنة الجديدة"]);
    if (!e || !nw || norm(nw) === norm(e.iqama_job)) continue;
    await db.query("UPDATE employees SET iqama_job = $1, updated_at = now() WHERE id = $2", [nw, e.id]);
    await db.query("INSERT INTO movements (employee_id, move_type, move_date, from_value, to_value, notes) VALUES ($1,'title',$2,$3,$4,'تغيير المهنة في مقيم')",
      [e.id, anyDate(r["تاريخ العملية"]) || new Date().toISOString().slice(0, 10), e.iqama_job, nw]);
    out.push(`🔄 ${nm(e)}: المهنة ${e.iqama_job || "—"} ← ${nw}`);
  }
  return { summary: `${out.length} مهنة تحدّثت`, changes: out };
};

H.finalexit = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "رقم الإقامة");
  const map = await people(db);
  const out = [];
  for (const r of rows) {
    const e = map.get(idOf(r["رقم الإقامة"]));
    if (!e || e.status === "left") continue;
    const travel = anyDate(r["السفر قبل تاريخ بالميلادي"]);
    await upsertDoc(db, e.id, "final_exit", {
      number: txt(r["رقم التأشيرة"]), issue: anyDate(r["تاريخ إصدار التأشيرة بالميلادي"]) || anyDate(r["تاريخ الإصدار"]), expiry: travel,
      details: { visa_type: "خروج نهائي" },
    });
    out.push(`✈️ ${nm(e)}: تأشيرة خروج نهائي${travel ? ` — السفر قبل ${travel}` : ""} (انحفظت في ملفه)`);
  }
  return { summary: out.length ? `${out.length} تأشيرة خروج نهائي انحفظت في ملفات أصحابها` : "أصحاب الخروج النهائي غير موجودين بالقوائم (غادروا) ✔", changes: out };
};

H.transfers = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "رقم الإقامة");
  const map = await people(db);
  const missing = rows.filter((r) => !map.get(idOf(r["رقم الإقامة"])));
  return { summary: `${rows.length} نقل خدمات • ${rows.length - missing.length} موجودين بالموقع`, changes: missing.map((r) => `ℹ️ ${txt(r["الاسم"])} (${idOf(r["رقم الإقامة"])}) غير موجود بالقوائم (غادر غالبًا)`) };
};

H.services = async (db, wb) => {
  const { rows } = table(wb.Sheets[wb.SheetNames[0]], "نوع الخدمة");
  return { summary: `${rows.length} عملية — سجل فقط، ما يحتاج تحديث`, changes: [] };
};
// ---------- Master Data workbook (Active / Third Parti / Permenant Leavers / Casual / Casual Leavers) ----------
// Excel serial numbers, ISO, d/m/yyyy or d-m-yyyy → ISO date.
function xdate(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return v <= 10000 || v >= 80000 ? null : new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10);
  const s = String(v).trim().replace(/-/g, "/");
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return +m[1] >= 1 && +m[1] <= 31 && +m[2] >= 1 && +m[2] <= 12 ? `${m[3]}-${pad(+m[2])}-${pad(+m[1])}` : null;
  const d = anyDate(v);
  return d && /^(19[3-9]\d|20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d) ? d : null;
}
const num = (v) => { const n = Number(String(v ?? "").replace(/[^\d.]/g, "")); return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n; };
const nid = (v) => { const s = String(v ?? "").replace(/\D/g, ""); return /^[12]\d{9}$/.test(s) ? s : null; };
const GENDER = { male: "ذكر", female: "أنثى", "ذكر": "ذكر", "أنثى": "أنثى" };

// Rows of a sheet as objects, with a getter that finds a column by a pattern on its header.
function sheetTable(ws, headerTest) {
  const rows = sheetRows(ws);
  const h = rows.findIndex((r) => r.some((c) => typeof c === "string" && headerTest.test(c.trim())));
  if (h < 0) return [];
  const header = rows[h].map((c) => String(c ?? "").replace(/\s+/g, " ").trim().toLowerCase());
  return rows.slice(h + 1).filter((r) => r.some((c) => c !== null && c !== "")).map((r) => (re) => {
    const i = header.findIndex((k) => re.test(k));
    return i < 0 ? null : r[i];
  });
}
const sheetBy = (wb, re) => wb.Sheets[wb.SheetNames.find((n) => re.test(n.trim()))];

// Placeholder text that must never overwrite real data.
const EMPTY = /^(n\/?a|na|none|nil|null|-+|—|0+|pending|done|tbd|\?)$/i;
// English nationality codes in the Master file → the Arabic used across the site.
const NAT_AR = { bangladeshi: "بنغلاديشي", bangladesh: "بنغلاديشي", egyptian: "مصري", egyption: "مصري", egypt: "مصري", indian: "هندي", india: "هندي", pakistani: "باكستاني", pakistan: "باكستاني", saudi: "سعودي", "saudi arabian": "سعودي", sudanese: "سوداني", yemeni: "يمني", syrian: "سوري", jordanian: "أردني", filipino: "فلبيني", philippine: "فلبيني", nepali: "نيبالي", nepalese: "نيبالي", "sri lankan": "سريلانكي", indonesian: "إندونيسي", moroccan: "مغربي", tunisian: "تونسي", lebanese: "لبناني", palestinian: "فلسطيني", ethiopian: "إثيوبي", kenyan: "كيني", afghan: "أفغاني", nigerian: "نيجيري", ugandan: "أوغندي", myanmar: "ميانماري", burmese: "ميانماري", chadian: "تشادي", eritrean: "إريتري", somali: "صومالي", turkish: "تركي", iraqi: "عراقي", algerian: "جزائري", libyan: "ليبي" };
export const natAr = (v) => { const t = txt(v); return t ? NAT_AR[t.toLowerCase().replace(/\s+/g, " ")] || t : null; };
// Fields the Master file is the source of truth for; everything else is only filled when empty.
const MASTER_OWNS = new Set(["emp_no", "job_title", "grade", "leave_days", "basic_salary", "housing", "transport", "total_salary", "company", "work_hours", "iban", "bank", "qiwa_job", "iqama_job"]);
const sameVal = (a, b) => {
  const x = String(a ?? "").replace(/\s+/g, "").toLowerCase(), y = String(b ?? "").replace(/\s+/g, "").toLowerCase();
  return x === y || (x !== "" && Number(x) === Number(y));
};

// Someone removed from the system with a manual correction (left / resigned).
// The list survives emptying the recycle bin (kv "left_ids").
export async function leftIds(db) {
  const r = await db.query("SELECT value FROM kv WHERE key = 'left_ids'");
  try { return new Set(JSON.parse(r[0]?.value || "[]")); } catch { return new Set(); }
}
export async function addLeftIds(db, ids) {
  const all = await leftIds(db);
  for (const id of ids) if (id) all.add(String(id));
  await db.query("INSERT INTO kv(key, value) VALUES ('left_ids', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify([...all])]);
}
export async function removeLeftIds(db, ids) {
  const all = await leftIds(db);
  for (const id of ids) all.delete(String(id));
  await db.query("INSERT INTO kv(key, value) VALUES ('left_ids', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify([...all])]);
}
async function removedByHand(db, id) {
  if ((await leftIds(db)).has(String(id))) return true;
  const r = await db.query("SELECT 1 FROM trash WHERE entity = 'employees' AND deleted_by = 'تصحيحات' AND data->'row'->>'id_no' = $1 LIMIT 1", [id]);
  return r.length > 0;
}

// Last working day of a recorded leaver when the given contract date is on or before it (else null).
async function leftBefore(db, id, contractDate) {
  const r = (await db.query("SELECT last_day FROM leavers WHERE id_no = $1 AND last_day IS NOT NULL ORDER BY last_day DESC LIMIT 1", [id]))[0];
  const last = anyDate(r?.last_day);
  return last && (!contractDate || contractDate <= last) ? last : null;
}

// Bring the system in line with a full list (Master «Active», the Casual list): of `people` (the records the
// list covers), those not on it left without being written in a leavers sheet — taken off (bin + leavers record,
// not «left_ids», so a later file can add them again). `listed` is how many the file lists: when it is well short
// of what the system holds (a filtered or partial file) nobody is removed. `hold(e)` returns a note to keep someone.
async function syncToList(db, map, people, onList, listed, label, why, hold) {
  const out = [];
  const off = people.filter((e) => e.id_no && !onList(e.id_no));
  let removed = 0;
  if (off.length && listed < people.length * 0.8) {
    out.push(`⚠️ ملف ${label} فيه ${listed} بس والنظام فيه ${people.length} — ما شلت أحد، تأكد إن الملف كامل`);
    off.length = 0;
  }
  for (const e of off) {
    const note = hold ? await hold(e) : null;
    if (note) { out.push(note); continue; }
    await noteLeaver(db, e.id, why);
    await toTrash(db, "employees", e.id, { name: `ملف ${label} — مو موجود في الملف` });
    await db.query("DELETE FROM employees WHERE id = $1", [e.id]);
    map.delete(e.id_no);
    removed++;
    out.push(`➖ ${nm(e)} (${e.id_no}) مو موجود في ${label} — انشال (محفوظ في السلة)`);
  }
  for (const e of people.filter((x) => !x.id_no)) out.push(`⚠️ ${nm(e)} بدون رقم هوية — ما ينطابق مع ${label}، كمّل بياناته أو شيله`);
  return { out, removed };
}

async function upsertPerson(db, map, kind, f, out, stat) {
  const id = f.id_no;
  const e = map.get(id);
  for (const k of Object.keys(f)) if (typeof f[k] === "string" && EMPTY.test(f[k].trim())) f[k] = null;
  // A date typed into a text column (e.g. qualification) is a shifted cell, not data.
  for (const k of ["qualification", "specialty", "experience"]) if (f[k] && /^\d{4}-\d{2}-\d{2}$|^\d{5}$/.test(String(f[k]))) f[k] = null;
  if (f.nationality) f.nationality = natAr(f.nationality);
  if (f.mobile) { const m = String(f.mobile).replace(/\D/g, "").replace(/^(00966|966)/, ""); f.mobile = m.length >= 9 ? (m.startsWith("0") ? m : "0" + m) : null; }
  if (f.iban) f.iban = String(f.iban).replace(/\s+/g, "").toUpperCase();
  let cols = Object.keys(f).filter((k) => k !== "id_no" && f[k] !== null && f[k] !== undefined && f[k] !== "");
  if (!e && (await removedByHand(db, id))) { out.push(`⏭ ${f.name_ar || f.name_en} (${id}) سبق وانشال يدويًا (غادر) — ما انضاف`); return null; }
  if (!e) {
    const all = ["kind", "status", "id_no", ...cols];
    const vals = [kind, "active", id, ...cols.map((k) => f[k])];
    if (!f.name_ar) { all.push("name_ar"); vals.push(f.name_en || id); }
    const r = await db.query(`INSERT INTO employees (${all.join(",")}) VALUES (${all.map((_, i) => "$" + (i + 1)).join(",")}) RETURNING id, kind, status, name_ar, name_en, id_no, platform`, vals);
    map.set(id, r[0]);
    stat.added++;
    out.push(`➕ ${kind === "labor" ? "عامل" : "موظف"} جديد: ${f.name_ar || f.name_en} (${id})`);
    return r[0];
  }
  const cur = (await db.query("SELECT * FROM employees WHERE id = $1", [e.id]))[0] || {};
  cols = cols.filter((k) => {
    const old = cur[k] instanceof Date ? cur[k].toISOString().slice(0, 10) : cur[k];
    const empty = old === null || old === undefined || String(old).trim() === "" || EMPTY.test(String(old).trim());
    if (empty) return true;
    return MASTER_OWNS.has(k) && !sameVal(old, f[k]);
  });
  if (cols.length) {
    await db.query(`UPDATE employees SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(", ")}, status = 'active', updated_at = now() WHERE id = $${cols.length + 1}`, [...cols.map((k) => f[k]), e.id]);
    stat.updated++;
  }
  return e;
}

// Leaving at the end of the contract (or of a notice period): the contract is not renewed and a follow-up is opened.
async function markLeaving(db, e, id, why) {
  const c = (await db.query("SELECT id, details FROM documents WHERE employee_id = $1 AND doc_type = 'contract'", [e.id]))[0];
  const det = { ...(typeof c?.details === "string" ? JSON.parse(c.details || "{}") : c?.details || {}), no_renew: true, no_renew_reason: why || "مغادر" };
  if (c) await db.query("UPDATE documents SET details = $1, updated_at = now() WHERE id = $2", [JSON.stringify(det), c.id]);
  else await upsertDoc(db, e.id, "contract", { details: det });
  await addTask(db, "contract", "مغادر — لا يجدد عقده", nm(e), id, why || "");
}

async function removeLeaver(db, map, id, why, out, stat, keep) {
  if (!id || keep?.has(id)) return;
  const e = map.get(id);
  if (!e || e.status === "left") return;
  await toTrash(db, "employees", e.id, { name: `ملف Master Data — ${why}` });
  await db.query("DELETE FROM employees WHERE id = $1", [e.id]);
  map.delete(id);
  stat.removed++;
  out.push(`➖ غادر وانشال من النظام (محفوظ في السلة): ${nm(e)} (${id})`);
}

// ---------- leaving history (dashboard: who joined and left, by month and department) ----------
const LEAVER_COLS = ["id_no", "name", "kind", "department", "company", "position", "join_date", "last_day", "reason", "source"];
async function insertLeavers(db, list) {
  for (let i = 0; i < list.length; i += 200) {
    const part = list.slice(i, i + 200), vals = [];
    const rows = part.map((l) => `(${LEAVER_COLS.map((k) => { vals.push(l[k] ?? null); return "$" + vals.length; }).join(",")})`);
    await db.query(`INSERT INTO leavers (${LEAVER_COLS.join(",")}) VALUES ${rows.join(",")}`, vals);
  }
}
// Someone removed outside the Master file (corrections file, casual list): noted once per stay.
async function noteLeaver(db, empId, reason) {
  const e = (await db.query("SELECT id_no, name_ar, name_en, kind, department, company, job_title, join_date FROM employees WHERE id = $1", [empId]))[0];
  if (!e?.id_no) return;
  const join = anyDate(e.join_date);
  if ((await db.query("SELECT 1 FROM leavers WHERE id_no = $1 AND (last_day IS NULL OR last_day >= $2) LIMIT 1", [e.id_no, join || "1900-01-01"])).length) return;
  await insertLeavers(db, [{ id_no: e.id_no, name: e.name_ar || e.name_en, kind: e.kind, department: deptAr(e.department) || null, company: e.company,
    position: e.job_title, join_date: join, last_day: new Date().toISOString().slice(0, 10), reason: reason || null, source: "site" }]);
}
// The Master file's leaver sheets are the full history: rebuilt on every upload. People still working
// somewhere in the file (`keep`) are left out; rows typed out of place (a birth date under «Joining»,
// text under «Last working») have no reliable leaving day and are only counted in the summary.
async function masterLeavers(db, wb, keep, lastDay) {
  const today = new Date().toISOString().slice(0, 10);
  const until = new Date(Date.now() + 400 * 864e5).toISOString().slice(0, 10);
  const val = (v) => { const s = txt(v); return s && !EMPTY.test(s) ? s : null; };
  const ldate = (v) => { const d = xdate(typeof v === "string" ? v.replace(/\\/g, "/") : v); return d && d >= "2015-01-01" && d <= until ? d : null; };
  const joined = (j, last) => (j && j >= "2015-01-01" && (!last || j <= last) ? j : null);
  const list = [];
  let unsure = 0;
  const pl = sheetBy(wb, /permenant leavers|permanent leavers/i);
  if (pl) for (const g of sheetTable(pl, /^employee id$/i)) {
    const id = nid(g(/^national id/));
    const name = val(g(/^arabic name/)) || val(g(/^english name/));
    if ((!id && !name) || (id && keep.has(id))) continue;
    const last = ldate(g(/^last working/));
    if (!last) { unsure++; continue; }
    list.push({ id_no: id, name, kind: "staff", department: deptAr(val(g(/^department/))) || null, company: null, position: val(g(/^position/)),
      join_date: joined(xdate(g(/^joining/)), last), last_day: last, reason: val(g(/^notes?$/)) });
  }
  const cs = sheetBy(wb, /^casual$/i);
  if (cs) for (const g of sheetTable(cs, /^iqama id$/i)) {
    const id = nid(g(/^iqama id$/)), last = lastDay(g);
    if (!id || !last || keep.has(id)) continue;
    list.push({ id_no: id, name: val(g(/^name$/)), kind: "labor", department: deptAr(val(g(/^department/))) || null, company: val(g(/^company/)),
      position: val(g(/^position/)), join_date: joined(xdate(g(/^joining date/)), last), last_day: last, reason: val(g(/^remark/)) });
  }
  const cl = sheetBy(wb, /casual leavers/i);
  if (cl) {
    const rows = sheetRows(cl);
    const h = rows.findIndex((r) => r.some((c) => /^name$/i.test(String(c ?? "").trim())));
    const hdr = (rows[h] || []).map((c) => String(c ?? "").replace(/\s+/g, " ").trim().toLowerCase());
    const col = (re) => hdr.findIndex((k) => re.test(k));
    const c = { name: col(/^name$/), dept: col(/^department$/), pos: col(/^position$/), co: col(/^company$/), join: col(/^joining date$/), last: col(/^last working/), rem: col(/^remarks?$/) };
    for (const r of h < 0 ? [] : rows.slice(h + 1)) {
      const name = val(r[c.name]);
      if (!name) continue;
      const id = r.map(nid).find(Boolean) || null;
      if (id && keep.has(id)) continue;
      const rem = val(r[c.rem]), join = xdate(r[c.join]);
      let last = ldate(r[c.last]);
      if (!last && rem && /غادر/.test(rem)) last = ldate(rem.match(/\d{1,2}\/\d{1,2}\/\d{4}/)?.[0]);
      if (!last || (join && join < "2015-01-01")) { unsure++; continue; }
      list.push({ id_no: id, name, kind: "labor", department: deptAr(val(r[c.dept])) || null, company: val(r[c.co]), position: val(r[c.pos]),
        join_date: joined(join, last), last_day: last, reason: rem && !/^\d{4}-\d{2}-\d{2}$/.test(rem) ? rem : null });
    }
  }
  // The same leaving written twice (same person, same day) counts once.
  const seen = new Set();
  const uniq = list.filter((l) => { const k = `${l.id_no || String(l.name).toLowerCase()}|${l.last_day}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((l) => ({ ...l, source: "master" }));
  await db.query("DELETE FROM leavers WHERE source = 'master'");
  // A removal noted by the site is replaced by the file's row; anyone working again is no longer a leaver.
  const drop = [...new Set([...uniq.map((l) => l.id_no).filter(Boolean), ...keep])];
  for (let i = 0; i < drop.length; i += 500) {
    const part = drop.slice(i, i + 500);
    await db.query(`DELETE FROM leavers WHERE source = 'site' AND id_no IN (${part.map((_, j) => "$" + (j + 1)).join(",")})`, part);
  }
  await insertLeavers(db, uniq);
  const upcoming = uniq.filter((l) => l.last_day > today).length;
  return `📊 سجل المغادرين: ${uniq.length} (${uniq.filter((l) => l.kind === "staff").length} موظف • ${uniq.filter((l) => l.kind === "labor").length} عامل)${upcoming ? ` • ${upcoming} خروج قادم` : ""}${unsure ? ` • ${unsure} بدون تاريخ خروج واضح ما انحسبوا` : ""}`;
}

H.master = async (db, wb) => {
  const map = await people(db);
  const out = [], stat = { added: 0, updated: 0, removed: 0, docs: 0 };
  const staffRow = (g) => ({
    id_no: nid(g(/^national id/)), emp_no: g(/^employee id/) ? String(g(/^employee id/)).padStart(6, "0") : null,
    name_en: txt(g(/^english name/)), name_ar: txt(g(/^arabic name/)), iqama_job: txt(g(/^iqama profession/)),
    qiwa_job: txt(g(/^qiwa (occupation|titel|title)/)), sector: txt(g(/^division/)), department: txt(g(/^department/)),
    job_title: txt(g(/^position/)), nationality: txt(g(/^nationality/)), birth_date: xdate(g(/^date of birth/)),
    mobile: txt(g(/^mobile/)), join_date: xdate(g(/^joining/)), grade: txt(g(/^grade/)), leave_days: num(g(/^annual leave/)),
    basic_salary: num(g(/^basic salary/)), housing: txt(g(/^housing/)), transport: txt(g(/^transportation/)),
    total_salary: num(g(/^total salary/)), gender: GENDER[String(g(/^gender/) || "").trim().toLowerCase()] || null,
    national_address: txt(g(/^national address/)), iban: txt(g(/^iban/))?.replace(/\s+/g, "") || null, bank: txt(g(/^bank/)),
    email: txt(g(/^email/)), qualification: txt(g(/^qualifcation|^qualification/)), specialty: txt(g(/^major/)),
    experience: txt(g(/^years of exp/)),
  });

  const today = new Date().toISOString().slice(0, 10);
  const lastDay = (g) => { const d = xdate(g(/^last working/)); return d && d <= today ? d : null; };
  // Everyone still working somewhere in this file: the leaver sheets are history and can list people
  // who later came back or moved (casual → permanent), so those are never removed.
  const keep = new Set();
  for (const [re, h] of [[/^active$/i, /^employee id$/i], [/^third/i, /^employee id$/i]]) {
    const ws = sheetBy(wb, re);
    if (ws) for (const g of sheetTable(ws, h)) { const id = nid(g(/^national id/)); if (id) keep.add(id); }
  }
  const csWs = sheetBy(wb, /^casual$/i);
  if (csWs) for (const g of sheetTable(csWs, /^iqama id$/i)) { const id = nid(g(/^iqama id$/)); if (id && !lastDay(g)) keep.add(id); }

  // Active permanent staff
  const active = sheetBy(wb, /^active$/i);
  let nActive = 0;
  if (active) for (const g of sheetTable(active, /^employee id$/i)) {
    const f = staffRow(g);
    if (!f.id_no) continue;
    const e = await upsertPerson(db, map, "staff", f, out, stat);
    // A casual worker now on the permanent list moved to the hotel's sponsorship: staff from now on, and the
    // Ajeer permit (contractor labor only) goes. Someone marked «منقول» by hand keeps that label.
    if (e && e.kind === "labor") {
      const co = (await db.query("SELECT company FROM employees WHERE id = $1", [e.id]))[0]?.company || "";
      if (!/^(منقولين|طرف ثالث)/.test(co)) {
        // The hotel's joining date and department come from the Master row (the casual list had its own).
        await db.query("UPDATE employees SET kind = 'staff', company = NULL, join_date = COALESCE($2, join_date), department = COALESCE($3, department), sector = COALESCE($4, sector), updated_at = now() WHERE id = $1",
          [e.id, f.join_date || null, f.department || null, f.sector || null]);
        await db.query("DELETE FROM documents WHERE employee_id = $1 AND doc_type = 'ajeer'", [e.id]);
        e.kind = "staff";
        out.push(`↪ ${nm(e)} (${f.id_no}) انتقل من العمالة المؤقتة (${co || "Casual"}) إلى موظف دائم`);
      }
    }
    nActive++;
  }
  // Permanent leavers
  const pl = sheetBy(wb, /permenant leavers|permanent leavers/i);
  const notice = new Set();
  if (pl) for (const g of sheetTable(pl, /^employee id$/i)) {
    const id = nid(g(/^national id/));
    const last = xdate(g(/^last working/));
    // Still working out the notice period: stays until the last working day, flagged as not renewed.
    if (id && last && last > today && !keep.has(id)) {
      notice.add(id);
      const e = map.get(id);
      const note = txt(g(/^notes?$/));
      const why = `فترة إشعار — آخر يوم عمل ${last}${note ? ` — ${note}` : ""}`;
      if (e && e.status !== "left") {
        await markLeaving(db, e, id, why);
        out.push(`⏳ ${nm(e)} (${id}) في فترة إشعار — يبقى في النظام لين ${last}`);
      } else out.push(`⏳ ${txt(g(/^arabic name/)) || txt(g(/^english name/)) || id} (${id}) في فترة إشعار لين ${last} وهو مو في النظام — ارجعه بـ«إرجاع» في ملف التصحيحات`);
      continue;
    }
    await removeLeaver(db, map, id, "موظف غادر", out, stat, keep);
  }

  // Casual (contractor) workers with municipal health card, iqama and Ajeer
  const cs = sheetBy(wb, /^casual$/i);
  let nCasual = 0;
  if (cs) for (const g of sheetTable(cs, /^iqama id$/i)) {
    const id = nid(g(/^iqama id$/));
    if (!id) continue;
    if (lastDay(g)) { await removeLeaver(db, map, id, "عامل غادر", out, stat, keep); continue; }
    const name = txt(g(/^name$/));
    const e = await upsertPerson(db, map, "labor", {
      id_no: id, emp_no: txt(g(/^em\. ?id/)), name_en: name, department: txt(g(/^department/)), job_title: txt(g(/^position/)),
      iqama_job: txt(g(/^iqama profession/)), nationality: txt(g(/^nationality/)), work_hours: num(g(/^working hours/)),
      company: txt(g(/^company/)), mobile: txt(g(/^mobile/))?.replace(/\D/g, "") || null, birth_date: xdate(g(/^date of birth/)),
      join_date: xdate(g(/^joining date/)), start_date: xdate(g(/^actual joining/)), basic_salary: num(g(/^salary/)),
    }, out, stat);
    if (!e) continue;
    for (const [type, v] of [["health", g(/^baladya card/)], ["iqama", g(/^iqama expiry/)], ["ajeer", g(/^ajeer expiry/)]]) {
      const d = xdate(v);
      // Only fill a missing date or move it forward — Muqeem, Ajeer or a correction may already hold a newer one.
      if (d) {
        const cur = (await db.query("SELECT expiry_date, details FROM documents WHERE employee_id = $1 AND doc_type = $2", [e.id, type]))[0];
        const old = cur?.expiry_date instanceof Date ? cur.expiry_date.toISOString().slice(0, 10) : cur?.expiry_date ? String(cur.expiry_date).slice(0, 10) : null;
        const manual = (typeof cur?.details === "string" ? JSON.parse(cur.details || "{}") : cur?.details || {}).manual;
        if (!manual && (!old || d > old)) { await upsertDoc(db, e.id, type, { expiry: d }); stat.docs++; }
      }
    }
    nCasual++;
  }
  // "Transferred" (sheet "Third Parti"): were on the hotel's sponsorship, moved to an outside company.
  // Handled like contractor labor (not in the hotel's Saudization) but labelled منقولين.
  const third = sheetBy(wb, /^third/i);
  let nThird = 0;
  if (third) for (const g of sheetTable(third, /^employee id$/i)) {
    const f = staffRow(g);
    if (!f.id_no) continue;
    const prev = map.get(f.id_no) && (await db.query("SELECT company FROM employees WHERE id = $1", [map.get(f.id_no).id]))[0]?.company;
    const base = String(prev || "").replace(/^(منقولين|طرف ثالث \(Third Party\))( — )?/, "").trim();
    f.company = base ? `منقولين — ${base}` : "منقولين";
    const e = await upsertPerson(db, map, "labor", f, out, stat);
    if (!e) continue;
    if (e.kind !== "labor") { await db.query("UPDATE employees SET kind = 'labor' WHERE id = $1", [e.id]); e.kind = "labor"; }
    nThird++;
  }
  // Casual leavers
  const cl = sheetBy(wb, /casual leavers/i);
  if (cl) for (const r of sheetRows(cl)) {
    const id = r.map(nid).find(Boolean);
    if (id) await removeLeaver(db, map, id, "عامل مؤقت غادر", out, stat, keep);
  }
  // The Master file is the whole staff list: staff here who are nowhere in it (not Active, not Third Parti, not a
  // leaver in notice) are taken off, so the count matches the file.
  if (active) {
    const staffNow = await db.query("SELECT id, id_no, kind, status, company, name_ar, name_en FROM employees WHERE kind = 'staff' AND status <> 'left'");
    const r = await syncToList(db, map, staffNow, (id) => keep.has(id) || notice.has(id), nActive, "Master", "مو موجود في ملف Master");
    out.push(...r.out);
    stat.removed += r.removed;
  }
  out.push(await masterLeavers(db, wb, keep, lastDay));
  return {
    summary: `${nActive} موظف • ${nThird} منقولين • ${nCasual} عامل • ${stat.added} جديد • ${stat.updated} محدّث • ${stat.removed} غادروا • ${stat.docs} تاريخ وثيقة`,
    changes: out,
  };
};

// ---------- Manual corrections: one row per change ----------
// Columns: رقم الهوية | الاسم | الإجراء | الحقل | القيمة | السبب
//   حذف            → remove (kept in the recycle bin) — never re-added by later files
//   تعديل          → set a field (Arabic label or column name) to القيمة
//   وثيقة          → set a document's expiry (الحقل = الإقامة / الجواز / الشهادة الصحية / أجير / رخصة العمل / العقد)
//   عدم تجديد      → contract will not be renewed (السبب shown in alerts)
//   متابعة         → open a follow-up task
//   منقول          → moved to an outside company (kept with labor, labelled منقولين)
//   إلغاء النقل    → undo «منقول»: back with the permanent staff
//   إرجاع          → bring back someone removed by mistake (from the recycle bin) — later files may add them again
//   تأمين          → medical insurance class of the employee (القيمة = A / B / C …)
//   تجديد العقد    → renew the contract for a year now (only when it ends within 120 days — safe to upload twice)
//   تقييم وتجديد   → start an appraisal + renewal for the manager in «القيمة» (الحقل = manager's title); skipped if one is open
//   تقييم جديد     → a new appraisal in place of the earlier one (same kind and manager unless «الحقل» = تقييم أداء /
//                    تقييم وتجديد, «القيمة» = manager); the earlier ones of that kind are deleted for good (not kept in the bin)
//   إلغاء قيد الإصدار → undo «قيد الإصدار» for a document (الحقل = which document)
//   حذف من التأمين → deleted from the medical insurance policy: the member and the dependents under the same
//                    membership leave the insurance list (kept in the recycle bin) — works after «حذف» too
//   إنجاز          → the person's open follow-ups are done (only those whose title contains «الحقل», when given)
//   عاد            → back in the Kingdom (no longer counted as outside on an exit/re-entry visa)
//   سكن            → the name the person is written under in the housing sheet (القيمة), linked now and on later uploads
const FIX_FIELDS = { "الاسم عربي": "name_ar", "الاسم": "name_ar", "الاسم إنجليزي": "name_en", "الجوال": "mobile", "الإيميل": "email", "القسم": "department", "القطاع": "sector", "المسمى": "job_title", "المسمى الوظيفي": "job_title", "مهنة قوى": "qiwa_job", "مهنة الإقامة": "iqama_job", "الجنسية": "nationality", "الجنس": "gender", "الميلاد": "birth_date", "الانضمام": "join_date", "المباشرة": "start_date", "الدرجة": "grade", "الإجازة": "leave_days", "الأساسي": "basic_salary", "الراتب الأساسي": "basic_salary", "السكن": "housing", "النقل": "transport", "الإجمالي": "total_salary", "الراتب الإجمالي": "total_salary", "البنك": "bank", "الآيبان": "iban", "الشركة": "company", "الرقم الوظيفي": "emp_no", "ساعات العمل": "work_hours", "ملاحظات": "notes" };
const NEW_APR = "تصحيحات — تقييم جديد"; // created_by of appraisals made by «تقييم جديد»
const FIX_DOCS = { "الإقامة": "iqama", "الجواز": "passport", "الشهادة الصحية": "health", "أجير": "ajeer", "رخصة العمل": "work_permit", "العقد": "contract", "التأمين": "insurance" };

H.fixes = async (db, wb) => {
  const ws = wb.Sheets[wb.SheetNames.find((n) => n.trim() === "تصحيحات") || wb.SheetNames[0]];
  const { rows } = table(ws, "الإجراء");
  const map = await people(db);
  const cols = new Set((await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'employees'")).map((c) => c.column_name));
  const out = [];
  let done = 0;
  for (const r of rows) {
    const id = String(r["رقم الهوية"] ?? "").replace(/\D/g, "");
    const act = txt(r["الإجراء"]), field = txt(r["الحقل"]), why = txt(r["السبب"]);
    let val = r["القيمة"];
    const e = map.get(id);
    if (!act) continue;
    if (act === "إنجاز" || act === "منجز") {
      // Finished: close the person's open follow-ups (only those whose title contains «الحقل», when given).
      const open = await db.query("SELECT id, title FROM tasks WHERE status = 'open' AND id_no = $1 ORDER BY id", [id]);
      const hit = field ? open.filter((t) => String(t.title || "").includes(field)) : open;
      for (const t of hit) await db.query("UPDATE tasks SET status = 'done' WHERE id = $1", [t.id]);
      const who = e ? nm(e) : txt(r["الاسم"]) || id;
      out.push(hit.length ? `✅ ${who}: ${hit.map((t) => t.title).join(" • ")} — متابعة منجزة${why ? ` (${why})` : ""}` : `↩ ${who}: ما فيه متابعة مفتوحة${field ? ` «${field}»` : ""}`);
      done++;
      continue;
    }
    if (act === "إرجاع") {
      if (!/^[12]\d{9}$/.test(id)) { out.push(`❔ ${txt(r["الاسم"]) || id}: رقم الهوية غير صحيح`); continue; }
      await removeLeftIds(db, [id]);
      await db.query("DELETE FROM leavers WHERE id_no = $1", [id]);
      if (e) { out.push(`↩ ${nm(e)} (${id}) موجود في النظام`); done++; continue; }
      const row = await restoreFromTrash(db, id);
      if (row) {
        const back = (await db.query("SELECT id, kind, status, name_ar, name_en, id_no, platform FROM employees WHERE id_no = $1", [id]))[0];
        if (back) map.set(id, back);
        out.push(`↩ ${row.name_ar || row.name_en || id} (${id}) رجع للنظام من السلة${why ? ` — ${why}` : ""}`);
      } else out.push(`↩ ${txt(r["الاسم"]) || id} (${id}) انشال من قائمة المغادرين — ينضاف مع ملف العمالة أو Master Data`);
      done++;
      continue;
    }
    if (act === "حذف من التأمين") {
      if (!/^[12]\d{9}$/.test(id)) { out.push(`❔ ${txt(r["الاسم"]) || id}: رقم الهوية غير صحيح`); continue; }
      // The member's own row, the dependents on the same membership (member no. = 00 + ID + suffix), and anyone
      // still linked to the employee. Removing the employee only unlinks these rows, so it is done here.
      const members = await db.query(
        `SELECT id FROM insurance WHERE id_no = $1 OR member_no LIKE $2${e ? " OR employee_id = $3" : ""}`,
        e ? [id, `00${id}%`, e.id] : [id, `00${id}%`]);
      for (const m of members) {
        await toTrash(db, "insurance", m.id, { name: "تصحيحات" });
        await db.query("DELETE FROM insurance WHERE id = $1", [m.id]);
      }
      const who = e ? nm(e) : txt(r["الاسم"]) || id;
      out.push(members.length ? `🩺 ${who} (${id}) انشال من التأمين الطبي (${members.length} عضو)${why ? ` — ${why}` : ""}` : `↩ ${who} (${id}) مو مسجل في التأمين`);
      done++;
      continue;
    }
    if (!e && act === "حذف" && /^[12]\d{9}$/.test(id)) {
      // Not in the system (yet): remember the removal so later files never add them back.
      await addLeftIds(db, [id]);
      if (!(await removedByHand(db, id))) await db.query("INSERT INTO trash (entity, entity_id, label, data, extra_count, deleted_by) VALUES ('employees', $1, $2, $3, 0, 'تصحيحات')", [id, txt(r["الاسم"]) || id, JSON.stringify({ row: { id_no: id, name_ar: txt(r["الاسم"]) }, related: {}, marker: true })]);
      out.push(`➖ ${txt(r["الاسم"]) || id} (${id}) مسجل كمغادر — ما راح ينضاف من أي ملف — ${why || "غادر"}`);
      done++;
      continue;
    }
    if (!e) { out.push(`❔ ${txt(r["الاسم"]) || id} (${id}) غير موجود في النظام — «${act}» ما تنفّذ (ارفع ملف التصحيحات آخر شي)`); continue; }
    if (act === "حذف") {
      await addLeftIds(db, [id]);
      await noteLeaver(db, e.id, why);
      await toTrash(db, "employees", e.id, { name: "تصحيحات" });
      await db.query("DELETE FROM employees WHERE id = $1", [e.id]);
      map.delete(id);
      out.push(`➖ ${nm(e)} (${id}) انشال من النظام — ${why || "غادر"} (محفوظ في السلة)`);
    } else if (act === "تعديل") {
      const col = FIX_FIELDS[field] || (cols.has(field) ? field : null);
      if (!col || ["id", "id_no", "kind", "status", "platform"].includes(col)) { out.push(`❔ ${nm(e)}: الحقل «${field}» غير معروف`); continue; }
      if (/_date$/.test(col)) val = anyDate(val);
      else if (["basic_salary", "total_salary", "leave_days", "work_hours"].includes(col)) val = Number(String(val).replace(/[^\d.]/g, "")) || null;
      else val = txt(val);
      if (col === "mobile" && val) { const m = val.replace(/\D/g, "").replace(/^(00966|966)/, ""); val = m.startsWith("0") ? m : "0" + m; }
      if (col === "iban" && val) val = val.replace(/\s+/g, "").toUpperCase();
      if (col === "nationality") val = natAr(val);
      await db.query(`UPDATE employees SET ${col} = $1, updated_at = now() WHERE id = $2`, [val, e.id]);
      out.push(`✏️ ${nm(e)}: ${field} ← ${val ?? "فاضي"}`);
    } else if (act === "وثيقة") {
      const type = FIX_DOCS[field] || field;
      const d = anyDate(val);
      if (!d) { out.push(`❔ ${nm(e)}: تاريخ ${field} غير مفهوم («${val ?? ""}»)`); continue; }
      const number = txt(r["رقم الوثيقة"]), issue = anyDate(r["تاريخ الإصدار"]);
      // A date confirmed by hand (from the official document) is kept even if a later Master file says otherwise.
      const prev = (await db.query("SELECT details FROM documents WHERE employee_id = $1 AND doc_type = $2", [e.id, type]))[0]?.details;
      const det = { ...(typeof prev === "string" ? JSON.parse(prev || "{}") : prev || {}), manual: true, manual_note: why || null };
      delete det.pending;
      await upsertDoc(db, e.id, type, { expiry: d, number, issue, details: det });
      out.push(`📄 ${nm(e)}: انتهاء ${field} ← ${d}${number ? ` (${number})` : ""}`);
    } else if (act === "عدم تجديد") {
      await markLeaving(db, e, id, why);
      out.push(`🚪 ${nm(e)} (${id}) ما يتجدد عقده — ${why || "مغادر"}`);
    } else if (act === "لا ينطبق") {
      // This person doesn't need this document (e.g. son/daughter or husband of a Saudi woman: no work permit).
      const type = FIX_DOCS[field] || field;
      const np = { ...((await db.query("SELECT platform FROM employees WHERE id = $1", [e.id]))[0]?.platform || {}) };
      np.exempt = [...new Set([...(Array.isArray(np.exempt) ? np.exempt : []), type])];
      np.exempt_reason = { ...(np.exempt_reason || {}), [type]: why || "لا ينطبق" };
      withVerdict(np, e);
      await db.query("UPDATE employees SET platform = $1, updated_at = now() WHERE id = $2", [JSON.stringify(np), e.id]);
      out.push(`🚫 ${nm(e)}: ${field} — لا ينطبق${why ? ` (${why})` : ""}`);
    } else if (act === "عاد" || act === "رجع") {
      // Back in the Kingdom after an exit/re-entry trip (the next Muqeem file confirms or corrects it).
      const np = platformOf((await db.query("SELECT platform FROM employees WHERE id = $1", [e.id]))[0]);
      np.outside_ksa = "لا";
      await db.query("UPDATE employees SET platform = $1, updated_at = now() WHERE id = $2", [JSON.stringify(np), e.id]);
      await db.query("UPDATE documents SET details = COALESCE(details, '{}'::jsonb) || $1::jsonb WHERE employee_id = $2 AND doc_type = 'exit_reentry'", [JSON.stringify({ outside: "لا" }), e.id]);
      out.push(`🛬 ${nm(e)}: رجع المملكة${why ? ` (${why})` : ""}`);
    } else if (act === "سكن") {
      // The name this person is written under in the housing sheet (TARIQ = Tarek …): linked now and on every later upload.
      const alias = txt(val), key = roomKey(alias).join(" ");
      if (!key) { out.push(`❔ ${nm(e)}: اكتب اسمه كما هو في كشف السكن في «القيمة»`); continue; }
      const np = platformOf((await db.query("SELECT platform FROM employees WHERE id = $1", [e.id]))[0]);
      np.housing_names = [...new Set([...housingNames({ platform: np }), key])];
      await db.query("UPDATE employees SET platform = $1, updated_at = now() WHERE id = $2", [JSON.stringify(np), e.id]);
      const hs = (await db.query("SELECT id, room, room_type, name, employee_id FROM housing WHERE name IS NOT NULL")).filter((h) => roomKey(h.name).join(" ") === key);
      const free = hs.filter((h) => !h.employee_id || h.employee_id === e.id);
      if (free.length === 1) {
        await db.query("UPDATE housing SET employee_id = NULL WHERE employee_id = $1 AND id <> $2", [e.id, free[0].id]);
        await db.query("UPDATE housing SET employee_id = $1 WHERE id = $2", [e.id, free[0].id]);
        await db.query("UPDATE employees SET room = $1, room_type = $2, updated_at = now() WHERE id = $3", [free[0].room, free[0].room_type, e.id]);
        out.push(`🏠 ${nm(e)} ← غرفة ${free[0].room} («${alias}» في كشف السكن)`);
      } else out.push(`🏠 ${nm(e)}: انحفظ اسمه في السكن «${alias}» — ${free.length > 1 ? "الاسم مكرر في الكشف، " : ""}ينربط مع رفع كشف السكن`);
    } else if (act === "منقول") {
      // Moved from the hotel's sponsorship to an outside company.
      const cur = (await db.query("SELECT company FROM employees WHERE id = $1", [e.id]))[0]?.company || "";
      const base = String(txt(val) || cur).replace(/^(منقولين|طرف ثالث \(Third Party\))( — )?/, "").trim();
      await db.query("UPDATE employees SET kind = 'labor', company = $1, updated_at = now() WHERE id = $2", [base ? `منقولين — ${base}` : "منقولين", e.id]);
      out.push(`↪ ${nm(e)}: منقولة/منقول لشركة خارجية${base ? ` (${base})` : ""}`);
    } else if (act === "إلغاء النقل" || act === "غير منقول") {
      // Undo a wrong «منقول»: back with the hotel's permanent staff.
      const cur = (await db.query("SELECT company FROM employees WHERE id = $1", [e.id]))[0]?.company || "";
      const base = String(cur).replace(/^(منقولين|طرف ثالث \(Third Party\))( — )?/, "").trim();
      await db.query("UPDATE employees SET kind = 'staff', company = $1, updated_at = now() WHERE id = $2", [base || null, e.id]);
      out.push(`↩ ${nm(e)}: مو منقول — رجع مع الموظفين الدائمين`);
    } else if (act === "تأمين") {
      const cls = txt(val)?.toUpperCase();
      if (!cls) { out.push(`❔ ${nm(e)}: اكتب فئة التأمين في «القيمة»`); continue; }
      const p = (await db.query("SELECT name_en, name_ar, gender, nationality, birth_date, mobile FROM employees WHERE id = $1", [e.id]))[0] || {};
      await db.query(
        `INSERT INTO insurance (employee_id, member_name, id_no, relation, class, gender, nationality, birth_date, mobile)
         VALUES ($1,$2,$3,'الموظف',$4,$5,$6,$7,$8)
         ON CONFLICT (id_no) DO UPDATE SET class = EXCLUDED.class, employee_id = EXCLUDED.employee_id`,
        [e.id, p.name_en || p.name_ar || id, id, cls, p.gender, p.nationality, p.birth_date, p.mobile]);
      out.push(`🩺 ${nm(e)}: فئة التأمين ← ${cls}`);
    } else if (act === "تجديد العقد") {
      const c = (await db.query("SELECT * FROM documents WHERE employee_id = $1 AND doc_type = 'contract'", [e.id]))[0];
      const exp = c?.expiry_date instanceof Date ? c.expiry_date.toISOString().slice(0, 10) : c?.expiry_date ? String(c.expiry_date).slice(0, 10) : null;
      if (!exp) { out.push(`❔ ${nm(e)}: ما عنده عقد بتاريخ انتهاء`); continue; }
      const soon = new Date(Date.now() + 120 * 864e5).toISOString().slice(0, 10);
      if (exp > soon) { out.push(`↩ ${nm(e)}: العقد ساري لين ${exp} — مجدد من قبل`); done++; continue; }
      const r2 = await renewContractDoc(db, c, "manual");
      out.push(`🔁 ${nm(e)}: تجدد العقد سنة — من ${r2.start} إلى ${r2.end}`);
    } else if (act === "تقييم جديد") {
      // A fresh appraisal in place of the earlier one: same kind and manager unless «الحقل» / «القيمة» say
      // otherwise. The earlier appraisals of that kind go for good — with their copies in the bin and the
      // follow-ups they made. Uploading the same file again changes nothing.
      const kindOf = (a) => a.purpose || "renewal";
      const prev = await db.query("SELECT id, purpose, status, manager_name, manager_title, created_by, created_at FROM appraisals WHERE employee_id = $1 ORDER BY created_at DESC, id DESC", [e.id]);
      const purpose = /أداء/.test(field) ? "performance" : /تجديد/.test(field) ? "renewal" : prev[0] ? kindOf(prev[0]) : null;
      if (!purpose) { out.push(`❔ ${nm(e)}: ما عنده تقييم سابق — اكتب «تقييم أداء» أو «تقييم وتجديد» في «الحقل» واسم المدير في «القيمة»`); continue; }
      const same = prev.filter((a) => kindOf(a) === purpose), last = same[0];
      if (last && last.created_by === NEW_APR && last.status === "manager" && Date.now() - new Date(last.created_at).getTime() < 3 * 864e5) {
        out.push(`↩ ${nm(e)}: التقييم الجديد موجود من قبل (رقم ${last.id}) — ما تغير شي`); done++; continue;
      }
      const mname = txt(val) || last?.manager_name || prev[0]?.manager_name;
      if (!mname) { out.push(`❔ ${nm(e)}: اكتب اسم المدير في «القيمة»`); continue; }
      const mtitle = [last, prev[0]].find((a) => a && a.manager_name === mname)?.manager_title || null;
      for (const a of same) await db.query("DELETE FROM appraisals WHERE id = $1", [a.id]);
      const binned = await db.query(
        "DELETE FROM trash WHERE entity = 'appraisals' AND data->'row'->>'employee_id' = $1 AND COALESCE(data->'row'->>'purpose', 'renewal') = $2 RETURNING id",
        [String(e.id), purpose]);
      const tasks = await db.query(
        "DELETE FROM tasks WHERE source = 'appraisal' AND title LIKE $1 AND (id_no = $2 OR (id_no IS NULL AND person = $3)) RETURNING id",
        [purpose === "performance" ? "تقييم أداء مكتمل%" : "تقييم مكتمل%", id, nm(e)]);
      const a = await createAppraisal(db, { employee_id: e.id, manager_name: mname, manager_title: mtitle, period: String(new Date().getFullYear()), created_by: NEW_APR, purpose });
      const st = (s) => ({ manager: "بانتظار المدير", employee: "بانتظار الموظف", completed: "مكتمل" }[s] || s);
      const gone = [same.length && `رقم ${same.map((x) => `${x.id} (${st(x.status)})`).join("، ")}`, binned.length && `${binned.length} من السلة`, tasks.length && `${tasks.length} متابعة`].filter(Boolean);
      const other = prev.length - same.length;
      out.push(`🆕 ${nm(e)}: ${gone.length ? `انحذف السابق نهائيًا (${gone.join(" • ")})` : "ما كان له تقييم سابق من نفس النوع"} — وانعمل تقييم جديد رقم ${a?.id ?? "❔"} — ${purpose === "performance" ? "تقييم أداء" : "تقييم وتجديد عقد"} — المدير ${mname}${other ? ` • باقي له ${other} تقييم من النوع الثاني` : ""} (الرابط في صفحة «التقييم وتجديد العقود»)`);
    } else if (act === "تقييم وتجديد" || act === "تقييم أداء") {
      // «تقييم أداء» = regular performance appraisal (no contract decision); «تقييم وتجديد» = appraisal + renewal.
      const purpose = act === "تقييم أداء" ? "performance" : "renewal";
      const mname = txt(val);
      if (!mname) { out.push(`❔ ${nm(e)}: اكتب اسم المدير في «القيمة»`); continue; }
      // «رمز الرابط»: a link code prepared by HR, so the manager's message can be written before the upload.
      const tk = txt(r["رمز الرابط"]) || null;
      if (tk && !TOKEN_RE.test(tk)) { out.push(`❔ ${nm(e)}: رمز الرابط غير صحيح`); continue; }
      const ed = (await db.query("SELECT department, job_title FROM employees WHERE id = $1", [e.id]))[0] || {};
      const setKey = defaultSetFor(ed.department, ed.job_title), set = CRITERIA_SETS[setKey];
      if (tk) {
        const mine = (await db.query("SELECT id, employee_id, status, criteria_set FROM appraisals WHERE token_mgr = $1 OR token_emp = $1", [tk]))[0];
        if (mine && mine.employee_id === e.id && mine.status === "manager" && mine.criteria_set !== setKey) {
          // Same link, still unsigned: move it to the current form for the employee's department.
          await db.query("UPDATE appraisals SET criteria = $1, criteria_set = $2 WHERE id = $3 AND status = 'manager'", [JSON.stringify(set.criteria), setKey, mine.id]);
          out.push(`🔁 ${nm(e)}: تحدّث النموذج (رقم ${mine.id}) — نموذج ${set.ar} — نفس الرابط`);
          done++; continue;
        }
        if (mine && mine.employee_id === e.id) { out.push(`↩ ${nm(e)}: الرابط موجود من قبل (رقم ${mine.id})`); done++; continue; }
        if (mine) { out.push(`❔ ${nm(e)}: رمز الرابط مستخدم لموظف ثاني`); continue; }
      }
      // renewal: one at a time (and not twice within 60 days); performance: repeatable once the manager has signed
      const open = (await db.query(purpose === "performance"
        ? "SELECT id, status FROM appraisals WHERE employee_id = $1 AND purpose = $2 AND status = 'manager' ORDER BY created_at DESC LIMIT 1"
        : "SELECT id, status FROM appraisals WHERE employee_id = $1 AND COALESCE(purpose, 'renewal') = $2 AND (status <> 'completed' OR created_at > now() - interval '60 days') ORDER BY created_at DESC LIMIT 1", [e.id, purpose]))[0];
      if (open && tk && open.status === "manager") {
        // Not signed yet: move it to the current form and the prepared link (the old link stops working).
        await db.query(
          `UPDATE appraisals SET token_mgr = $1, manager_name = $2, manager_title = $3, criteria = $4, criteria_set = $5,
             expires_at = now() + interval '30 days' WHERE id = $6 AND status = 'manager'`,
          [tk, mname, field || null, JSON.stringify(set.criteria), setKey, open.id]);
        out.push(`🔁 ${nm(e)}: تحدّث رابط التقييم (رقم ${open.id}) — نموذج ${set.ar} — المدير ${mname}`);
        done++; continue;
      }
      if (open) { out.push(`↩ ${nm(e)}: عنده تقييم من قبل (رقم ${open.id}${open.status === "employee" ? " — المدير وقّع، بانتظار الموظف" : open.status === "completed" ? " — مكتمل" : ""})`); done++; continue; }
      const a = await createAppraisal(db, { employee_id: e.id, manager_name: mname, manager_title: field, period: String(new Date().getFullYear()), created_by: "تصحيحات", tok: tk, purpose });
      out.push(`📝 ${nm(e)}: انعمل ${purpose === "performance" ? "تقييم أداء" : "تقييم وتجديد عقد"} — المدير ${mname} (الرابط في صفحة «التقييم وتجديد العقود»)${a ? "" : " ❔"}`);
    } else if (act === "مطابقة صحيحة") {
      // Checked on every platform: everything is correct.
      const np = { ...((await db.query("SELECT platform FROM employees WHERE id = $1", [e.id]))[0]?.platform || {}) };
      for (const k of ["qiwa_staff", "qiwa_contract", "gosi"]) if (!np[k] || np[k] === "✖" || np[k] === "؟") np[k] = "✔";
      for (const k of ["muqeem", "work_permit"]) if (np[k] === "✖" || np[k] === "؟") np[k] = "✔";
      np.result = "مطابق";
      delete np.note; // a matched row carries no note
      await db.query("UPDATE employees SET platform = $1, updated_at = now() WHERE id = $2", [JSON.stringify(np), e.id]);
      out.push(`✅ ${nm(e)}: مطابقة المنصات — كل شي صحيح`);
    } else if (act === "قيد الإصدار") {
      // A request was made for a document that has no date yet (e.g. a health certificate being issued).
      const type = FIX_DOCS[field] || field || "health";
      const c = (await db.query("SELECT id, details FROM documents WHERE employee_id = $1 AND doc_type = $2", [e.id, type]))[0];
      const det = { ...(typeof c?.details === "string" ? JSON.parse(c.details || "{}") : c?.details || {}), pending: true, pending_note: why || null };
      if (c) await db.query("UPDATE documents SET details = $1, updated_at = now() WHERE id = $2", [JSON.stringify(det), c.id]);
      else await upsertDoc(db, e.id, type, { details: det });
      out.push(`📨 ${nm(e)}: ${field || "الشهادة الصحية"} — قيد الإصدار`);
    } else if (act === "إلغاء قيد الإصدار") {
      // The document is not being issued after all: back to plain «بدون تاريخ».
      const type = FIX_DOCS[field] || field || "health";
      const c = (await db.query("SELECT id, details FROM documents WHERE employee_id = $1 AND doc_type = $2", [e.id, type]))[0];
      if (c) {
        const det = { ...(typeof c.details === "string" ? JSON.parse(c.details || "{}") : c.details || {}) };
        delete det.pending; delete det.pending_note;
        await db.query("UPDATE documents SET details = $1, updated_at = now() WHERE id = $2", [JSON.stringify(det), c.id]);
      }
      out.push(`↩ ${nm(e)}: ${field || "الشهادة الصحية"} — مو قيد الإصدار`);
    } else if (act === "متابعة") {
      await addTask(db, "followup", field || "متابعة", nm(e), id, txt(val) || why || "");
      out.push(`📌 ${nm(e)}: متابعة — ${field || ""} ${txt(val) || why || ""}`.trim());
    } else { out.push(`❔ ${nm(e)}: إجراء غير معروف «${act}»`); continue; }
    done++;
  }
  return { summary: `${done} تصحيح تنفّذ`, changes: out };
};

H.tasks = async () => ({ summary: "هذا تصدير المتابعات من الموقع نفسه — ما يحتاج استيراد", changes: [] });

// ---------- GOSI (التأمينات الاجتماعية): the monthly subscriber lists ----------
// Only permanent staff are checked — contract labour is on other companies' GOSI.
const gosiRows = (wb) => table(wb.Sheets[wb.SheetNames[0]], "رقم الهوية").rows
  .map((r) => ({ ...r, id: String(r["رقم الهوية"] ?? "").replace(/\D/g, "") }))
  .filter((r) => /^[12]\d{9}$/.test(r.id));
const money = (v) => { const n = Number(String(v ?? "").replace(/[^\d.]/g, "")); return v === null || v === undefined || v === "" || !Number.isFinite(n) ? null : n; };

// Active subscribers: mark each employee registered / not registered, list anyone GOSI has that we don't,
// and point out contribution wages that differ from basic + housing in the system (report only).
H.gosi = async (db, wb) => {
  const list = gosiRows(wb);
  const byId = new Map(list.map((r) => [r.id, r]));
  const map = await people(db);
  const pay = new Map((await db.query("SELECT id_no, basic_salary, housing FROM employees WHERE kind = 'staff'")).map((r) => [String(r.id_no), r]));
  const out = [];
  let ok = 0, missing = 0, wages = 0;
  for (const e of [...map.values()].filter((x) => x.kind === "staff" && x.status !== "left")) {
    const g = byId.get(e.id_no);
    const mark = g ? "✔" : "✖";
    if ((e.platform || {}).gosi !== mark) await setPlatform(db, e, { gosi: mark });
    if (!g) {
      missing++;
      out.push(`⚠️ ${nm(e)} (${e.id_no}) غير مسجل في التأمينات`);
      await addTask(db, "platform", "غير مسجل في التأمينات", nm(e), e.id_no, "مو موجود في قائمة المشتركين النشطين");
      continue;
    }
    ok++;
    const p = pay.get(e.id_no), gw = money(g["الاجر الخاضع للاشتراك"]), basic = money(p?.basic_salary);
    if (gw !== null && basic !== null) {
      const sys = basic + (money(p.housing) ?? 0);
      if (Math.abs(sys - gw) >= 1) { wages++; out.push(`💰 ${nm(e)} (${e.id_no}): أجر التأمينات ${gw} — في النظام ${sys} (أساسي + سكن)`); }
    }
  }
  for (const r of list) {
    const e = map.get(r.id);
    if (e && e.kind === "staff" && e.status !== "left") continue;
    out.push(`❔ ${txt(r["اسم المشترك"]) || r.id} (${r.id}) مسجل في التأمينات وهو مو موظف دائم عندنا${e && e.kind !== "staff" ? " (مسجل عندنا مع العمالة)" : ""} — راجع`);
  }
  const saudi = list.filter((r) => /سعود/.test(String(r["الجنسية"] || ""))).length;
  return {
    summary: `${list.length} مشترك • ${saudi} سعودي • ${list.length - saudi} غير سعودي • ✔ ${ok} موظف مسجل${missing ? ` • ⚠️ ${missing} غير مسجلين` : ""}${wages ? ` • 💰 ${wages} أجر مختلف` : ""}`,
    changes: out,
  };
};

// Subscribers who left: flag anyone GOSI shows as gone who is still active here (never deletes — use «حذف»).
// Someone who left and was hired again (joined after the leaving date) is not flagged.
H.gosi_left = async (db, wb) => {
  const list = gosiRows(wb);
  const map = await people(db);
  const joined = new Map((await db.query("SELECT id_no, join_date FROM employees")).map((r) => [String(r.id_no), anyDate(r.join_date)]));
  const today = new Date().toISOString().slice(0, 10);
  const out = [];
  let still = 0;
  for (const r of list) {
    const e = map.get(r.id);
    const left = anyDate(r["تاريخ المغادرة"]);
    if (!e || e.kind !== "staff" || e.status === "left" || !left || left > today) continue;
    if (joined.get(r.id) && joined.get(r.id) > left) continue;
    still++;
    const why = txt(r["سبب الترك"]) || txt(r["ترك السبب"]) || "";
    out.push(`⚠️ ${nm(e)} (${r.id}) مغادر في التأمينات بتاريخ ${left}${why ? ` — ${why}` : ""} وهو للحين في النظام`);
    if ((e.platform || {}).gosi !== "✖") await setPlatform(db, e, { gosi: "✖" });
    await addTask(db, "platform", "مغادر في التأمينات — راجع حذفه", nm(e), r.id, `${left}${why ? ` — ${why}` : ""}`);
  }
  return { summary: `${list.length} مشترك غير نشط${still ? ` • ⚠️ ${still} للحين في النظام` : " • ✔ ما فيه أحد منهم للحين في النظام"}`, changes: out };
};

// Open follow-ups that the data now shows are finished are closed after every upload:
//   «وثيقة بدون تاريخ» → the document now has an expiry date, or no longer applies to the person
//   «بدون عقد ساري في قوى» → the Qiwa contracts file shows an active contract
//   transfer to the hotel («نقل») → in the hotel's Muqeem list AND an active Qiwa contract
// Anything else (appraisals, insurance, leavers, manual follow-ups) is left for a person to close.
// OASYS monthly attendance: one row per employee with a code per day (P, X, SL…), for the pay period
// (e.g. 21/11 → 20/12). Only days up to the report's date are counted — later days come pre-filled from
// the roster. A new upload of the same period replaces it, unless the stored one is more recent.
H.attendance = async (db, wb) => {
  const rows = sheetRows(wb.Sheets[wb.SheetNames[0]]);
  const head = rows.slice(0, 25).map((r) => r.filter((c) => c !== null).map(String).join(" ")).join("\n");
  const m = head.match(/From\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*To\s*:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
  const from = m && xdate(m[1]), to = m && xdate(m[2]);
  if (!from || !to) throw new Error("ما لقيت فترة الكشف (From … To …) في ملف الحضور");
  const printed = head.match(/(\d{4}-\d{2}-\d{2})\s+\d{1,2}:\d{2}/)?.[1];
  const asOf = printed && printed < to ? (printed > from ? printed : from) : to;
  // The day-number row (21, 22 … 30, 1, 2 … 20): each column gets its date, walking on from «From».
  const di = rows.findIndex((r) => r.filter((c) => typeof c === "number" && c >= 1 && c <= 31).length >= 20);
  if (di < 0) throw new Error("ما لقيت صف أيام الشهر في ملف الحضور");
  const days = [];
  let cur = Date.parse(from + "T00:00:00Z");
  rows[di].forEach((c, j) => {
    if (typeof c !== "number" || c < 1 || c > 31) return;
    for (let k = 0; k < 31 && new Date(cur).getUTCDate() !== c; k++) cur += 864e5;
    days.push({ j, date: new Date(cur).toISOString().slice(0, 10) });
    cur += 864e5;
  });
  const list = [];
  for (const r of rows.slice(di + 1)) {
    const lead = r.slice(0, days[0].j).filter((c) => c !== null && String(c).trim() !== "");
    if (lead.length < 2 || !/^\d{1,8}$/.test(String(lead[0]).trim())) continue;
    const counts = {}, codes = {};
    for (const d of days) {
      const code = String(r[d.j] ?? "").trim().toUpperCase();
      if (!/^[A-Z]{1,3}$/.test(code)) continue;
      codes[d.date] = code; // the whole period: leave after the as-of date is already booked
      if (d.date <= asOf) counts[code] = (counts[code] || 0) + 1;
    }
    list.push({ emp_no: String(lead[0]).trim().padStart(6, "0"), name: txt(lead[1]), department: deptAr(txt(lead[2])) || null, counts, days: codes });
  }
  if (!list.length) throw new Error("ما لقيت موظفين في ملف الحضور");
  const period = to.slice(0, 7);
  const prev = (await db.query("SELECT max(as_of) AS d FROM attendance WHERE period = $1", [period]))[0]?.d;
  const prevD = anyDate(prev);
  if (prevD && prevD > asOf) return { summary: `ما تغير شي — المسجل لهذي الفترة أحدث (لين ${prevD})`, changes: [] };
  const emps = await db.query("SELECT id, emp_no, name_ar, name_en FROM employees WHERE emp_no ~ '^[0-9]{6}$'");
  const byNo = new Map(emps.map((e) => [e.emp_no, e]));
  await db.query("DELETE FROM attendance WHERE period = $1", [period]);
  const cols = ["period", "period_from", "period_to", "as_of", "emp_no", "employee_id", "name", "department", "counts", "days"];
  for (let i = 0; i < list.length; i += 100) {
    const vals = [];
    const part = list.slice(i, i + 100).map((a) => {
      const e = byNo.get(a.emp_no);
      return `(${[period, from, to, asOf, a.emp_no, e?.id ?? null, e ? nm(e) : a.name, a.department, JSON.stringify(a.counts), JSON.stringify(a.days)].map((v) => { vals.push(v); return "$" + vals.length; }).join(",")})`;
    });
    await db.query(`INSERT INTO attendance (${cols.join(",")}) VALUES ${part.join(",")}`, vals);
  }
  const sum = (code) => list.reduce((n, a) => n + (a.counts[code] || 0), 0);
  const who = (code) => list.filter((a) => a.counts[code]).length;
  const out = [];
  const top = list.filter((a) => a.counts.X || a.counts.SL).sort((a, b) => (b.counts.X || 0) - (a.counts.X || 0) || (b.counts.SL || 0) - (a.counts.SL || 0));
  for (const a of top) {
    const e = byNo.get(a.emp_no);
    out.push(`${a.counts.X ? "🔴" : "🟠"} ${e ? nm(e) : a.name} (${a.department || "—"}): ${[a.counts.X && `${a.counts.X} غياب`, a.counts.SL && `${a.counts.SL} مرضي`].filter(Boolean).join(" • ")}`);
  }
  // Leave on the as-of date, and leave already booked after it.
  const lvName = (a) => { const e = byNo.get(a.emp_no); return e ? nm(e) : a.name; };
  const dm = (d) => `${d.slice(8)}/${d.slice(5, 7)}`;
  const lvText = (sp) => `${ATT_CODES[sp.code]?.ar || sp.code} ${sp.from === sp.to ? dm(sp.from) : `${dm(sp.from)}–${dm(sp.to)}`}`;
  const now = [], next = [];
  for (const a of list) {
    for (const sp of leaveSpells(a.days)) {
      const st = spellState(sp, asOf).state;
      if (st === "current") now.push(`${lvName(a)} (${lvText(sp)})`);
      else if (st === "upcoming") next.push(`${lvName(a)} (${lvText(sp)})`);
    }
  }
  if (now.length) out.push(`🌴 في إجازة يوم ${asOf} (${now.length}): ${now.join("، ")}`);
  if (next.length) out.push(`📅 إجازات جاية بعده (${next.length}): ${next.join("، ")}`);
  const lost = list.filter((a) => !byNo.has(a.emp_no));
  if (lost.length) out.push(`❔ مو مربوطين بالموقع (رقمهم الوظيفي مو مسجل أو غادروا): ${lost.map((a) => `${a.name} (${a.emp_no})`).join("، ")}`);
  return {
    summary: `الحضور ${from} → ${to} (محسوب لين ${asOf}) • ${list.length} موظف • غياب ${sum("X")} يوم (${who("X")} موظف) • مرضي ${sum("SL")} يوم (${who("SL")} موظف) • بدون راتب ${sum("UL")} يوم`,
    changes: out,
  };
};

// Follow-ups the data already shows as done are closed: after every upload, every day (cron) and on demand.
const nameKey = (v) => String(v || "").replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim().toLowerCase();
export async function closeDone(db) {
  const open = await db.query("SELECT id, category, title, person, id_no, created_at FROM tasks WHERE status = 'open'");
  if (!open.length) return [];
  const out = [];
  const label = Object.keys(FIX_DOCS).sort((a, b) => b.length - a.length);
  const today = new Date().toISOString().slice(0, 10);
  const emps = await db.query("SELECT id, kind, status, name_ar, name_en, id_no, nationality, platform, job_title, department, company, basic_salary FROM employees");
  const byId = new Map(emps.map((e) => [String(e.id_no), e]));
  const byName = new Map(); // a name that fits more than one person matches nobody
  for (const e of emps) for (const n of new Set([nameKey(e.name_ar), nameKey(e.name_en)])) if (n) byName.set(n, byName.has(n) ? null : e);
  // Gone: no longer on the site, and the leaving history, the left list or the recycle bin says so.
  const gone = new Set([
    ...(await leftIds(db)),
    ...(await db.query("SELECT id_no FROM leavers WHERE last_day <= $1", [today])).map((r) => String(r.id_no)),
    ...(await db.query("SELECT data->'row'->>'id_no' AS id_no FROM trash WHERE entity = 'employees'")).map((r) => String(r.id_no)),
  ]);
  for (const t of open) {
    const title = String(t.title || "");
    const id = t.id_no ? String(t.id_no).trim() : "";
    // follow-ups from signed appraisals used to carry only the name
    const e = id ? byId.get(id) : /^تقييم مكتمل — قرار العقد/.test(title) ? byName.get(nameKey(t.person)) || null : null;
    const who = e ? nm(e) : t.person || id;
    let why = null;
    if (/^تقييم أداء مكتمل/.test(title)) why = "تقييم أداء للعلم — ما يحتاج متابعة";
    else if (e ? e.status === "left" : id && gone.has(id)) why = "غادر";
    else if (!e && id && title === "مغادر في التأمينات — راجع حذفه") why = "انحذف من الموقع";
    else if (!e) continue;
    else {
      const p = platformOf(e);
      const doc = async (type) => (await db.query("SELECT doc_type, issue_date, expiry_date, details FROM documents WHERE employee_id = $1 AND doc_type = $2", [e.id, type]))[0];
      if (t.category === "missing_date") {
        const l = label.find((x) => title.startsWith(x));
        const type = l && FIX_DOCS[l];
        if (type) {
          const d = await doc(type);
          if (d && d.expiry_date) why = `${l} مسجل لين ${anyDate(d.expiry_date)}`;
          else if (!docApplies(e, type)) why = `${l} لا ينطبق`;
        }
      } else if (title === "بدون عقد ساري في قوى") {
        if (p.qiwa_contract === "✔") why = "عقده ساري في قوى";
      } else if (title === "عقد ساري في قوى وغير مسجل في الموقع") {
        why = "انضاف للموظفين";
      } else if (title === "موظف جديد من قوى — كمّل بياناته") {
        if (e.job_title && (e.department || e.company) && Number(e.basic_salary) > 0) why = "بياناته مكتملة (المسمى والقسم والراتب)";
      } else if (title === "غير مسجل في التأمينات") {
        if (p.gosi === "✔") why = "مسجل في التأمينات";
      } else if (/نقل/.test(title) && ["followup", "platform"].includes(t.category)) {
        if (p.muqeem === "✔" && p.qiwa_contract === "✔") why = "على كفالة الفندق في مقيم وعقده ساري في قوى";
      } else if (/^تجديد /.test(title)) {
        // «تجديد <document>»: done once that document is valid again (not expired, not close to expiry),
        // or once the person no longer needs it («لا ينطبق»).
        const l = label.find((x) => title.slice(6).startsWith(x));
        const type = l && FIX_DOCS[l];
        const d = type && (await doc(type));
        if (type && !docApplies(e, type)) why = `${l} لا ينطبق`;
        else if (d && docStatus(d, DEFAULT_SETTINGS).status === "ok") why = `${l} ساري لين ${anyDate(d.expiry_date)}`;
      } else if (/^تقييم مكتمل — قرار العقد: (تجديد|تجديد مشروط)$/.test(title)) {
        // renewal decided: done once the contract was renewed after the appraisal
        const d = await doc("contract");
        const since = anyDate(t.created_at) || today;
        const det = (typeof d?.details === "string" ? JSON.parse(d.details || "{}") : d?.details) || {};
        const renewed = (Array.isArray(det.renewals) ? det.renewals : []).some((r) => String(r.at || "") >= since) || (anyDate(d?.issue_date) || "") >= since;
        if (renewed) why = `العقد تجدد لين ${anyDate(d.expiry_date)}`;
      }
    }
    if (!why) continue;
    await db.query("UPDATE tasks SET status = 'done' WHERE id = $1 AND status = 'open'", [t.id]);
    out.push(`✅ ${who}: ${title} — انقفلت تلقائي (${why})`);
  }
  return out;
}

export async function applyUpdateFile(db, wb, type) {
  const res = await H[type.key](db, wb);
  const closed = await closeDone(db);
  return { type: type.key, label: type.label, ...res, changes: [...(res.changes || []), ...closed] };
}
