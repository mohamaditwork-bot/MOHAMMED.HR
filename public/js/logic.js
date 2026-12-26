// Business rules shared by the browser and the server (document status,
// Saudization maths, alert lists). Plain ES module, no dependencies.

export const DOC_TYPES = {
  iqama: { ar: "الإقامة", en: "Iqama", thr: "iqama" },
  passport: { ar: "الجواز", en: "Passport", thr: "docs" },
  work_permit: { ar: "رخصة العمل", en: "Work permit", thr: "docs" },
  health: { ar: "الشهادة الصحية", en: "Health certificate", thr: "docs" },
  contract: { ar: "العقد", en: "Contract", thr: "contracts" },
  ajeer: { ar: "أجير", en: "Ajeer permit", thr: "ajeer" },
  // Kept only in the employee's file — never in the documents centre, alerts or counts.
  final_exit: { ar: "خروج نهائي", en: "Final exit visa", thr: "docs", profileOnly: true },
  other: { ar: "وثيقة أخرى", en: "Other document", thr: "docs" },
};

export const DEFAULT_SETTINGS = {
  iqama: 35,
  contracts: 75,
  docs: 35,
  ajeer: 45,
  contract_autorenew: true,
  contract_renew_days: 75,
  saudization_target: null,
  owner_email: null,
  alert_days: [30, 14, 7, 1],
  hotel_name_ar: "نوفوتيل المدينة المنورة",
  hotel_name_en: "Novotel Al Madinah",
};

const DAY = 864e5;
export function todayUTC(d = new Date()) {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}
export function toISO(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
export function daysUntil(iso, today = todayUTC()) {
  if (!iso) return null;
  return Math.round((Date.parse(iso + "T00:00:00Z") - today) / DAY);
}
function addYears(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCFullYear(d.getUTCFullYear() + n);
  return d.toISOString().slice(0, 10);
}

export function isSaudi(nationality) {
  const s = String(nationality || "").trim().toLowerCase();
  return s === "سعودي" || s === "سعودية" || s === "saudi" || s === "saudi arabia";
}

export const profileOnly = (docType) => !!DOC_TYPES[docType]?.profileOnly;
const detailsOf = (doc) => { try { return (typeof doc.details === "string" ? JSON.parse(doc.details || "{}") : doc.details) || {}; } catch { return {}; } };

// Status of one document: expired | near | ok | none (no date) | pending (no date, request in progress)
export function docStatus(doc, settings = DEFAULT_SETTINGS, today = todayUTC()) {
  let expiry = toISO(doc.expiry_date);
  if (!expiry) return { status: detailsOf(doc).pending ? "pending" : "none", days: null, expiry: null };
  const days = daysUntil(expiry, today);
  // Expired but already being renewed (e.g. examined, waiting for the new health card): not an alert.
  if (days < 0 && detailsOf(doc).pending) return { status: "pending", days, expiry };
  const key = (DOC_TYPES[doc.doc_type] || DOC_TYPES.other).thr;
  const thr = Number(settings?.[key]) || DEFAULT_SETTINGS[key] || 30;
  return { status: days < 0 ? "expired" : days <= thr ? "near" : "ok", days, expiry, thr };
}

// All documents that are expired or close to expiry, most urgent first.
export function buildAlerts(employees, documents, settings = DEFAULT_SETTINGS, today = todayUTC(), extra = {}) {
  const byId = new Map(employees.map((e) => [e.id, e]));
  const out = [];
  for (const d of documents) {
    const e = byId.get(d.employee_id);
    if (!e || e.status === "left" || !docApplies(e, d.doc_type) || !laborTracks(e, d.doc_type) || profileOnly(d.doc_type) || d.doc_type === "exit_reentry") continue;
    const s = docStatus(d, settings, today);
    // A contract with a signed renewal ready is handled (renewed automatically) — no alert.
    if (d.doc_type === "contract" && s.status === "near" && renewalReady(d, (extra.appraisals || []).filter((a) => a.employee_id === d.employee_id), extra.attachments || [])) continue;
    if (s.status === "expired" || s.status === "near") out.push({ ...s, doc: d, employee: e });
  }
  // Most urgent first; for contractor labor Ajeer leads when equally urgent.
  const rank = (a) => (a.days < 0 ? 0 : 1);
  const ajeer = (a) => (a.employee.kind === "labor" && a.doc.doc_type === "ajeer" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || ajeer(a) - ajeer(b) || a.days - b.days);
}

// ---------- Residence (iqama) + work-permit renewal plan ----------
// HR rule: renew the iqama and the work permit together, only for the time left on the employee's
// contract (3/6/9/12 months, the fewest that reach the contract end), so both end with the contract.
// Example: 90 days left → 3 months of each. 3 months when there is no contract date. When the contract
// ends before the iqama and its renewal is not signed yet, the months shown are for the next contract
// year and apply only if the contract is renewed (otherwise nothing: the iqama already covers it).
// Nothing for a leaver whose contract ends before the iqama.
export const PLAN_STEPS = [3, 6, 9, 12];
// Estimated fees: work permit per 3 months (latest Qiwa invoices), iqama per year (Jawazat).
export const FEES = { wp_q: 2125, iq_y: 650 };
const PLAN_TYPES = new Set(["iqama", "work_permit", "health", "contract"]);
function addDaysIso(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// Same day n months later (end of month when that day does not exist).
export function addMonths(iso, n) {
  const d = new Date(iso + "T00:00:00Z"), day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d.toISOString().slice(0, 10);
}
const dayDiff = (a, b) => Math.round((Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / DAY);

// Estimated contract end when no contract date is on file: yearly terms from the joining date.
export function estContractEnd(joinDate, todayIso) {
  const j = toISO(joinDate);
  if (!j || !todayIso) return null;
  let end = addDaysIso(addYears(j, 1), -1);
  while (end < todayIso) end = addDaysIso(addYears(addDaysIso(end, 1), 1), -1);
  return end;
}

// Who needs an iqama / work-permit renewal within `days` (default 45) and for how long, with estimated
// fees; plus health certificates in the same window. Returns { rows, health, days, today, total, totalCond, fees }.
// total = fees of the rows that are due anyway; totalCond = fees that apply only if the contract is renewed.
export function residencyPlan(employees, documents, { settings = DEFAULT_SETTINGS, today = todayUTC(), appraisals = [], attachments = [], days } = {}) {
  const win = Number(days ?? settings?.plan_days) || 45;
  const fees = { wp_q: Number(settings?.fee_wp_q) || FEES.wp_q, iq_y: Number(settings?.fee_iq_y) || FEES.iq_y };
  const todayIso = new Date(today).toISOString().slice(0, 10);
  const latest = new Map();
  for (const d of documents) {
    if (!PLAN_TYPES.has(d.doc_type)) continue;
    const k = d.employee_id + "|" + d.doc_type, cur = latest.get(k);
    if (!cur || (toISO(d.expiry_date) || "") > (toISO(cur.expiry_date) || "")) latest.set(k, d);
  }
  const rows = [], health = [];
  for (const e of employees) {
    if (!e || e.status === "left") continue;
    const get = (t) => latest.get(e.id + "|" + t);
    const h = get("health");
    if (h && docApplies(e, "health") && laborTracks(e, "health")) {
      const s = docStatus(h, settings, today);
      if (s.expiry && s.days <= win) health.push({ employee: e, doc: h, ...s });
    }
    if (!docApplies(e, "iqama") || !laborTracks(e, "iqama")) continue;
    const iq = get("iqama"), wp = docApplies(e, "work_permit") ? get("work_permit") : null;
    const iqEnd = toISO(iq?.expiry_date), wpEnd = toISO(wp?.expiry_date);
    const iqDays = daysUntil(iqEnd, today), wpDays = daysUntil(wpEnd, today);
    if (!((iqDays != null && iqDays <= win) || (wpDays != null && wpDays <= win))) continue;

    const c = get("contract"), myApr = appraisals.filter((a) => a.employee_id === e.id);
    let cEnd = toISO(c?.expiry_date), cSrc = cEnd ? "system" : null;
    if (!cEnd && (cEnd = estContractEnd(e.join_date, todayIso))) cSrc = "estimate";
    const leaving = leavingReason(c || null, myApr);
    const base = iqEnd || wpEnd;
    let target = cEnd, months, code, cond = false;
    // Contract ends first but its renewal is already signed: it will run one more year.
    const signed = c && cEnd && cEnd <= base && !leaving ? renewalReady(c, myApr, attachments) : null;
    if (signed) target = addYears(cEnd, 1);
    if (!cEnd) { months = 3; code = "no_contract"; }
    else if (target <= base && leaving) { months = 0; code = "leaving"; }
    else if (target <= base) {
      // Contract ends first, renewal not signed: plan for the next contract year, only if it is renewed.
      let next = addYears(cEnd, 1);
      while (next <= base) next = addYears(next, 1);
      months = PLAN_STEPS.find((m) => addMonths(base, m) >= next) ?? PLAN_STEPS[PLAN_STEPS.length - 1];
      code = "contract_first"; cond = true;
    } else {
      months = PLAN_STEPS.find((m) => addMonths(base, m) >= target) ?? PLAN_STEPS[PLAN_STEPS.length - 1];
      code = leaving ? "leaving_cover" : addMonths(base, 12) < target ? "max" : signed ? "after_renewal" : "ok";
    }
    const newIq = months ? addMonths(base, months) : null;
    // Work permit: the months that bring it to the new iqama end (never more than 15 days short).
    let wpMonths = months, newWp = null, wpCode = null;
    if (!docApplies(e, "work_permit")) { wpMonths = null; wpCode = "not_needed"; }
    else if (!wpEnd) wpCode = "no_permit";
    else if (!months) wpMonths = 0;
    else {
      wpMonths = [0, ...PLAN_STEPS].find((m) => addMonths(wpEnd, m) >= addDaysIso(newIq, -15)) ?? PLAN_STEPS[PLAN_STEPS.length - 1];
      newWp = wpMonths ? addMonths(wpEnd, wpMonths) : wpEnd;
    }
    const gapNow = iqEnd && wpEnd ? dayDiff(wpEnd, iqEnd) : null;
    const gapNew = newIq && newWp ? dayDiff(newWp, newIq) : null;
    if (!wpCode && gapNew != null && Math.abs(gapNew) > 15) wpCode = "gap";
    const iqFee = months ? Math.round((fees.iq_y * months / 12) * 100) / 100 : 0;
    const wpFee = wpMonths ? Math.round((fees.wp_q * wpMonths / 3) * 100) / 100 : 0;
    rows.push({
      employee: e, iqama: iq || null, iqEnd, iqDays, wp: wp || null, wpEnd, wpDays, gapNow,
      contract: c || null, cEnd, cSrc, cDays: daysUntil(cEnd, today), leaving, signed,
      months, newIq, wpMonths, newWp, gapNew, code, wpCode, cond, iqFee, wpFee, fee: iqFee + wpFee,
    });
  }
  const first = (r) => Math.min(r.iqDays ?? 1e9, r.wpDays ?? 1e9);
  rows.sort((a, b) => first(a) - first(b));
  health.sort((a, b) => a.days - b.days);
  const sum = (l) => Math.round(l.reduce((t, r) => t + r.fee, 0) * 100) / 100;
  return { rows, health, days: win, today: todayIso, total: sum(rows.filter((r) => !r.cond)), totalCond: sum(rows.filter((r) => r.cond)), fees };
}

// Saudization for a list of staff employees.
export function ratio(list) {
  const total = list.length;
  const saudi = list.filter((e) => isSaudi(e.nationality)).length;
  return { total, saudi, non_saudi: total - saudi, pct: total ? (saudi / total) * 100 : 0 };
}

export function groupRatio(list, key) {
  const g = new Map();
  for (const e of list) {
    const k = (e[key] && String(e[key]).trim()) || "—";
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(e);
  }
  return [...g.entries()].map(([k, l]) => ({ key: k, ...ratio(l) })).sort((a, b) => b.total - a.total);
}

// Saudis to hire so that (saudi + x) / (total + x) >= target.
export function saudisNeeded(r, targetPct) {
  if (targetPct === null || targetPct === undefined || targetPct === "") return null;
  const p = Number(targetPct) / 100;
  if (!(p > 0) || p >= 1) return p >= 1 ? Math.max(0, r.non_saudi) : 0;
  if (r.pct / 100 >= p) return 0;
  return Math.max(0, Math.ceil((p * r.total - r.saudi) / (1 - p)));
}

// Employees covered by a localization rule (job title contains one of the occupations).
// Arabic-insensitive text: أ/إ/آ→ا, ة→ه, ى→ي, no tatweel/diacritics, single spaces.
export const normAr = (s) =>
  String(s || "").toLowerCase().replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, " ").trim();

// Employees covered by a localization rule.
export function ruleCoverage(rule, staff) {
  const occ = String(rule.occupations || "").split(/[,،\n]/).map(normAr).filter(Boolean);
  if (!occ.length) return { ...ratio([]), members: [], required: 0, missing: 0 };
  // Exact official profession (Qiwa, else iqama), or the job title contains the text.
  const members = staff.filter((e) => {
    const prof = normAr(e.qiwa_job || e.iqama_job);
    const title = normAr(e.job_title);
    return occ.some((o) => prof === o || (title && title.includes(o)));
  });
  const r = ratio(members);
  // MHRSD method: required Saudis = workers in the profession × rate, rounded to the nearest whole (0.5 up).
  const required = rule.required_pct === null || rule.required_pct === undefined || rule.required_pct === "" ? null : Math.round((r.total * Number(rule.required_pct)) / 100);
  return { ...r, members, required, missing: required === null ? 0 : Math.max(0, required - r.saudi) };
}

// Why an employee's contract should NOT be renewed (null = renew normally).
export function leavingReason(contractDoc, appraisals = []) {
  const det = (typeof contractDoc?.details === "string" ? JSON.parse(contractDoc.details || "{}") : contractDoc?.details) || {};
  if (det.no_renew) return det.no_renew_reason ? `مغادر — ${det.no_renew_reason}` : "مغادر (محدد يدويًا)";
  if (det.renewal?.recommendation === "N") return "المدير لا يوصي بالتجديد" + (det.renewal.comment ? ` — ${det.renewal.comment}` : "");
  if (det.renewal?.employee_wish === "N") return "الموظف لا يرغب بالتجديد";
  const last = appraisals.find((a) => a.decision);
  if (last?.decision === "not_renew") return "قرار التقييم: عدم التجديد";
  if (last?.employee_wish === "not_renew") return "الموظف لا يرغب بالتجديد (التقييم)";
  return null;
}

// Is there a signed renewal (form or appraisal decision) for the CURRENT contract term?
// Returns a short label or null. Forms used by an earlier renewal do not count again.
export function renewalReady(doc, appraisals = [], attachments = []) {
  const det = (typeof doc?.details === "string" ? JSON.parse(doc.details || "{}") : doc?.details) || {};
  const issue = doc?.issue_date ? String(doc.issue_date).slice(0, 10) : "";
  const hist = Array.isArray(det.renewals) ? det.renewals : [];
  const lastRenewal = hist.length ? String(hist[hist.length - 1].at || "") : "";
  const r = det.renewal;
  if (r && r.recommendation === "R" && r.employee_wish !== "N" && !(lastRenewal && (!r.at || String(r.at) <= lastRenewal))) return "form";
  // The latest signed decision counts (appraisals come newest first): a redone appraisal replaces the earlier one.
  const apr = appraisals.find((a) => a.status === "completed" && a.decision);
  if (apr && (apr.decision === "renew" || apr.decision === "renew_conditional") && apr.employee_wish !== "not_renew" && String(apr.created_at || "").slice(0, 10) > issue) return "appraisal";
  const file = attachments.find((a) => a.employee_id === doc.employee_id && /تجديد|renewal|new contract/i.test(a.file_name || "") && String(a.created_at || "").slice(0, 10) > issue);
  if (file) return "file";
  return null;
}

// Contractor labor: the hotel follows only their Ajeer permit — the iqama and the rest belong to their company.
// Those stay in the worker's file but never in lists, alerts or counts. Transferred staff (منقولين) are not labor here.
export function laborTracks(emp, docType) {
  if (emp?.kind !== "labor" || /^(منقولين|طرف ثالث)/.test(String(emp.company || ""))) return true;
  return docType === "ajeer";
}

// Saudi nationals do not need a passport, residence permit (iqama) or work permit on file.
const SAUDI_NOT_NEEDED = new Set(["passport", "iqama", "work_permit"]);
export function docApplies(emp, docType) {
  if (!emp) return true;
  // Per-person exemption (e.g. a Saudi woman's son/daughter or husband needs no work permit).
  const p = typeof emp.platform === "string" ? (() => { try { return JSON.parse(emp.platform); } catch { return {}; } })() : emp.platform || {};
  if (Array.isArray(p.exempt) && p.exempt.includes(docType)) return false;
  if (!SAUDI_NOT_NEEDED.has(docType)) return true;
  const saudi = isSaudi(emp.nationality) || /^1\d{9}$/.test(String(emp.id_no || ""));
  return !saudi;
}

// Platform matching result, always taken from the marks so it never goes stale after an update file:
// any ✖ (or an unconfirmed work permit) needs review and the note says what is wrong; Qiwa (establishment +
// contract) and GOSI must be checked for everyone; Muqeem and the work permit count only for those who need them.
const PLAT_CORE = [["qiwa_staff", "قوى - موظفي المنشأة"], ["qiwa_contract", "قوى - عقد ساري"], ["gosi", "التأمينات"]];
export function platformVerdict(p, emp) {
  p = p || {};
  const who = { ...(emp || {}), platform: p };
  const issues = [];
  if (p.qiwa_staff === "✖") issues.push("غير ظاهر في موظفي المنشأة بقوى");
  if (p.qiwa_contract === "✖") issues.push(`لا يوجد عقد ساري في قوى${p.qiwa_contract_status ? ` (${p.qiwa_contract_status})` : ""}`);
  if (p.gosi === "✖") issues.push("غير مسجل في التأمينات");
  if (p.muqeem === "✖" && docApplies(who, "iqama") && docApplies(who, "muqeem")) issues.push("غير موجود في مقيم على المنشأة");
  if ((p.work_permit === "✖" || p.work_permit === "؟") && docApplies(who, "work_permit")) issues.push(p.work_permit === "✖" ? "لا توجد رخصة عمل سارية" : "رخصة العمل غير مؤكدة");
  const unchecked = PLAT_CORE.filter(([k]) => !p[k] || p[k] === "؟").map(([, l]) => l);
  if (unchecked.length) issues.push(`ما انفحص بعد: ${unchecked.join("، ")}`);
  return issues.length ? { result: "يحتاج مراجعة", note: issues.join("، ") } : { result: "مطابق", note: null };
}

// ---------- departments, leaving reasons and attendance codes (dashboard statistics) ----------
// Departments are stored in Arabic; the Master leaver sheets, OASYS and the casual list use English names or short codes.
const DEPT_MAP = [
  [/^(fo|front office)$/, "المكتب الأمامي"],
  [/^(kit|kitchen|main kitchen|f&b management - kitchen)$/, "المطبخ الرئيسي"],
  [/^(eng|engineering|property maintenance|property operation and maintenance|maintenance)$/, "الصيانة"],
  [/^(hk|housekeeping)$/, "التدبير الفندقي"],
  [/^(f&b|f & b|food (and|&) bev[a-z]*|in room dining|ird|outlets?|f&b management - service|f&b service)$/, "الأغذية والمشروبات"],
  [/^(finance)$/, "المالية"],
  [/^(finance & procurement|finance and procurement)$/, "المالية والمشتريات"],
  [/^(reservation|reservations)$/, "الحجوزات"],
  [/^(sales|sales & marketing|sales and marketing|sales & marketing & revenue)$/, "المبيعات والتسويق"],
  [/^(hr|human resources|talent & culture|talent and culture)$/, "الموارد البشرية"],
  [/^(it|its|its - information technology|information technology)$/, "تقنية المعلومات"],
  [/^(security|security & safety)$/, "الأمن والسلامة"],
  [/^(laundry|house laundry|guest laundry)$/, "مغسلة النزلاء"],
  [/^(a&g|a&g management|general|general management|executive office)$/, "الإدارة العليا"],
  [/^(stewarding|steward)$/, "الستيوارد"],
  [/^(staff dining)$/, "مطعم الموظفين"],
  [/^(staff housing)$/, "سكن الموظفين"],
];
export function deptAr(d) {
  const s = String(d ?? "").trim();
  if (!s) return "";
  const k = s.toLowerCase().replace(/\s+/g, " ");
  return DEPT_MAP.find(([re]) => re.test(k))?.[1] || s;
}
const REASON_MAP = [
  [/not under .*spons/, "ليس على كفالة الشركة"],
  [/work perm/, "رخصة العمل"],
  [/better offer|got (a )?better/, "عرض أفضل"],
  [/poor performance|performance|bad work/, "ضعف الأداء"],
  [/family/, "أسباب عائلية"],
  [/personal/, "أسباب شخصية"],
  [/kafala|sponsor/, "مشكلة كفالة"],
  [/misc\w*duct|disciplin/, "سوء سلوك"],
  [/study/, "دراسة"],
  [/absent/, "غياب"],
  [/hr decision/, "قرار الموارد البشرية"],
  [/resign/, "استقالة"],
  [/terminat/, "إنهاء خدمة"],
  [/end of contract|contract end/, "انتهاء العقد"],
];
// Short Arabic reason; unknown text is kept, without dates and bracketed notes.
export function reasonAr(r) {
  const s = String(r ?? "").trim();
  if (!s) return "";
  const k = s.toLowerCase();
  return REASON_MAP.find(([re]) => re.test(k))?.[1]
    || s.replace(/\(.*?\)/g, "").replace(/\d{1,2}\/\d{1,2}\/\d{4}/g, "").replace(/\s+/g, " ").replace(/[\s—-]+$/, "").trim() || s;
}
// OASYS monthly attendance codes.
export const ATT_CODES = {
  X: { ar: "غياب", en: "Absent" },
  SL: { ar: "إجازة مرضية", en: "Sick leave" },
  UL: { ar: "بدون راتب", en: "Unpaid leave" },
  AL: { ar: "إجازة سنوية", en: "Annual leave" },
  BT: { ar: "مهمة عمل", en: "Business trip" },
  EL: { ar: "إجازة اختبارات", en: "Exam leave" },
  DL: { ar: "إجازة وفاة", en: "Death leave" },
  P: { ar: "حاضر", en: "Present" },
  DO: { ar: "راحة أسبوعية", en: "Weekly off" },
  OW: { ar: "عمل يوم الراحة", en: "Day off working" },
  OC: { ar: "تعويض راحة", en: "Day off clearing" },
  PC: { ar: "تعويض عطلة رسمية", en: "Public holiday cleared" },
};

// Leave in the attendance report: annual, sick, unpaid, exam, bereavement, and business trips.
export const LEAVE_CODES = ["AL", "SL", "UL", "EL", "DL", "BT"];
const nextDay = (d) => new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10);

// Days { "2026-11-21": "AL", … } → spells of the same leave, one after the other. A weekly day off inside
// a spell does not break it; a working day or another code does. `days` counts only the leave days.
export function leaveSpells(days) {
  const dates = Object.keys(days || {}).sort();
  const out = [];
  let cur = null, gap = [];
  for (const d of dates) {
    const c = String(days[d] || "").toUpperCase();
    if (cur && c === "DO") { gap.push(d); continue; }
    if (cur && c === cur.code && (!gap.length || gap[0] === nextDay(cur.to)) && (gap.length ? nextDay(gap[gap.length - 1]) : nextDay(cur.to)) === d) {
      cur.to = d; cur.days++; gap = []; continue;
    }
    cur = LEAVE_CODES.includes(c) ? { code: c, from: d, to: d, days: 1 } : null;
    if (cur) out.push(cur);
    gap = [];
  }
  return out;
}

// Where a spell stands on a given day, and the day the person is due back.
export function spellState(s, today = new Date().toISOString().slice(0, 10)) {
  return { state: s.to < today ? "ended" : s.from > today ? "upcoming" : "current", back: nextDay(s.to) };
}
