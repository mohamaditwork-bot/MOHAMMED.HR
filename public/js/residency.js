// Excel workbook of the residence (iqama) + work-permit renewal plan from residencyPlan() in logic.js.
// Takes the SheetJS object as a parameter so the same sheet is built in the browser and in scripts.

const LBL = {
  ar: {
    s1: "الإقامة ورخصة العمل", s2: "الشهادات الصحية", s3: "القاعدة",
    h1: ["م", "الاسم", "رقم الإقامة", "الجنسية", "الجهة", "المهنة", "انتهاء الإقامة", "المتبقي للإقامة (يوم)", "انتهاء رخصة العمل", "المتبقي لرخصة العمل (يوم)", "الفرق الحالي (يوم)", "نهاية العقد", "مصدر تاريخ العقد", "المتبقي على العقد (يوم)", "تجديد الإقامة (شهر)", "الإقامة الجديدة", "تجديد رخصة العمل (شهر)", "رخصة العمل الجديدة", "الفرق بعد التجديد (يوم)", "ملاحظة"],
    h2: ["م", "الاسم", "رقم الهوية", "الجهة", "رقم الشهادة", "تاريخ الإصدار", "تاريخ الانتهاء", "المتبقي (يوم)", "الحالة", "الإجراء"],
    src: { system: "العقد في النظام", estimate: "تقديري من تاريخ المباشرة" },
    code: {
      ok: "مدة التجديد = المتبقي على العقد",
      after_renewal: "تجديد العقد معتمد — المدة حتى نهاية العقد الجديد",
      max: "العقد أطول من سنة — 12 شهر",
      no_contract: "لا يوجد تاريخ عقد ولا تاريخ مباشرة — 3 أشهر",
      contract_first: "العقد ينتهي قبل الإقامة — جدّد العقد أولاً (3 أشهر مؤقتاً)",
      leaving: "لا يجدد — مغادر والعقد ينتهي قبل الإقامة",
      leaving_cover: "مغادر — التجديد فقط حتى نهاية العقد",
    },
    wp: { no_permit: "رخصة العمل غير مسجلة — راجع قوى", not_needed: "لا يحتاج رخصة عمل", gap: "فرق كبير بين رخصة العمل والإقامة — راجع المدة" },
    st: { expired: "منتهية", near: "قريبة الانتهاء", ok: "سارية", pending: "قيد التجديد" },
    act: "تجديد الشهادة الصحية من بلدي",
    est: "⚠️ تاريخ العقد تقديري — تأكد من العقد",
    rule: [
      ["القاعدة"],
      ["تجديد الإقامة ورخصة العمل معاً بالمدة المتبقية على عقد الموظف (3 / 6 / 9 / 12 شهر) حتى تنتهي مع العقد."],
      ["مثال: باقي على العقد 90 يوم ← تجديد 3 أشهر إقامة و3 أشهر رخصة عمل."],
      ["إذا لا يوجد تاريخ عقد: 3 أشهر. إذا العقد ينتهي قبل الإقامة: جدّد العقد أولاً. المغادر لا يجدد."],
      ["رخصة العمل تجدد بالأشهر التي تجعلها تنتهي مع الإقامة الجديدة (لا تقل عنها بأكثر من 15 يوم)."],
      [],
    ],
    meta: (p) => [["التاريخ", p.today], ["الفترة (يوم)", p.days], ["عدد الإقامات/الرخص", p.rows.length], ["عدد الشهادات الصحية", p.health.length]],
  },
  en: {
    s1: "Iqama and work permit", s2: "Health certificates", s3: "Rule",
    h1: ["#", "Name", "Iqama no.", "Nationality", "Department", "Job", "Iqama expiry", "Iqama days left", "Work permit expiry", "Permit days left", "Gap now (days)", "Contract end", "Contract date source", "Contract days left", "Iqama renewal (months)", "New iqama end", "Permit renewal (months)", "New permit end", "Gap after (days)", "Note"],
    h2: ["#", "Name", "ID", "Department", "Certificate no.", "Issued", "Expiry", "Days left", "Status", "Action"],
    src: { system: "Contract on file", estimate: "Estimated from joining date" },
    code: {
      ok: "Renewal = time left on the contract",
      after_renewal: "Contract renewal signed — up to the new contract end",
      max: "Contract longer than a year — 12 months",
      no_contract: "No contract or joining date — 3 months",
      contract_first: "Contract ends before the iqama — renew the contract first (3 months for now)",
      leaving: "Do not renew — leaving, contract ends before the iqama",
      leaving_cover: "Leaving — renew only up to the contract end",
    },
    wp: { no_permit: "No work permit on file — check Qiwa", not_needed: "No work permit needed", gap: "Large gap between permit and iqama — check the period" },
    st: { expired: "Expired", near: "Expiring soon", ok: "Valid", pending: "Being renewed" },
    act: "Renew the health certificate (Baladi)",
    est: "⚠️ Contract date is estimated — check the contract",
    rule: [
      ["Rule"],
      ["Renew the iqama and the work permit together for the time left on the contract (3 / 6 / 9 / 12 months) so they end with it."],
      ["Example: 90 days left on the contract → 3 months of iqama and 3 months of work permit."],
      ["No contract date: 3 months. Contract ends before the iqama: renew the contract first. Leavers are not renewed."],
      ["The permit is renewed for the months that make it end with the new iqama (at most 15 days short)."],
      [],
    ],
    meta: (p) => [["Date", p.today], ["Window (days)", p.days], ["Iqamas / permits", p.rows.length], ["Health certificates", p.health.length]],
  },
};

const nameOf = (e, lang) => (lang === "en" ? e.name_en || e.name_ar : e.name_ar || e.name_en) || "";
const whereOf = (e) => (e.kind === "staff" ? e.department : e.company) || e.department || "";

export function residencyRows(plan, lang = "ar") {
  const T = LBL[lang] || LBL.ar;
  const r1 = [T.h1, ...plan.rows.map((r, i) => {
    const e = r.employee;
    const note = [T.code[r.code], r.wpCode && T.wp[r.wpCode], r.leaving, r.cSrc === "estimate" && T.est].filter(Boolean).join(" • ");
    return [i + 1, nameOf(e, lang), e.id_no || "", e.nationality || "", whereOf(e), e.job_title || e.iqama_job || "",
      r.iqEnd || "", r.iqDays ?? "", r.wpEnd || "", r.wpDays ?? "", r.gapNow ?? "",
      r.cEnd || "", r.cSrc ? T.src[r.cSrc] : "", r.cDays ?? "",
      r.months ?? "", r.newIq || "", r.wpMonths ?? "", r.newWp || "", r.gapNew ?? "", note];
  })];
  const r2 = [T.h2, ...plan.health.map((h, i) => [i + 1, nameOf(h.employee, lang), h.employee.id_no || "", whereOf(h.employee),
    h.doc.number || "", String(h.doc.issue_date || "").slice(0, 10), h.expiry, h.days, T.st[h.status] || h.status, T.act])];
  const r3 = [...T.rule, ...T.meta(plan)];
  return { T, r1, r2, r3 };
}

export function residencyWorkbook(XLSX, plan, { lang = "ar" } = {}) {
  const { T, r1, r2, r3 } = residencyRows(plan, lang);
  const wb = XLSX.utils.book_new();
  if (lang !== "en") wb.Workbook = { Views: [{ RTL: true }] }; // sheets open right to left
  const add = (name, aoa, widths, filter = true) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = widths.map((w) => ({ wch: w }));
    if (filter && aoa.length > 1) ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: aoa[0].length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
    return ws;
  };
  add(T.s1, r1, [4, 30, 13, 12, 18, 20, 12, 9, 12, 9, 9, 12, 20, 9, 9, 12, 9, 12, 9, 60]);
  add(T.s2, r2, [4, 30, 13, 18, 16, 12, 12, 9, 12, 30]);
  add(T.s3, r3, [90, 14], false);
  return wb;
}
