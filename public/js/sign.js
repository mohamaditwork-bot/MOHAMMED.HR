// Signer page: the manager rates + signs, then the employee reviews + signs.
import { renderDoc, sigPad, esc, SCALE, DECISIONS, STARS, isAccor } from "./appraisal-doc.js";
import { ACCOR_GROUPS, REFLECT } from "./appraisal-criteria.js";

const $ = (s, r = document) => r.querySelector(s);
const view = $("#sv");
const tok = (location.pathname.match(/^\/s\/([A-Za-z0-9_-]+)/) || [])[1] || new URLSearchParams(location.search).get("t") || "";

async function load() {
  const r = await fetch("/api/sign?token=" + encodeURIComponent(tok));
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return fail(d.error || "تعذر فتح الرابط");
  if (d.purpose === "performance") { // a regular appraisal: no contract renewal in the header
    const h = document.querySelector(".sign-head div");
    if (h) h.innerHTML = "<b>نموذج تقييم الأداء</b><span>Performance Appraisal — Novotel Al Madinah</span>";
    document.title = "تقييم الأداء — Performance appraisal";
  }
  if (d.done || (d.role === "manager" && d.status !== "manager")) return done();
  if (d.role === "employee" && d.status === "manager") return fail("التقييم لسا عند المدير المباشر — بيوصلك الرابط بعد ما يوقّع");
  d.role === "manager" ? managerForm(d) : employeeForm(d);
}

function fail(msg) {
  view.innerHTML = `<div class="card sign-msg"><div class="big">⚠️</div><h2>${esc(msg)}</h2></div>`;
}

// A signed link shows no form: the signed copy is kept in the HR system, for signed-in users only.
function done(title = "تم التوقيع ✔") {
  view.innerHTML = `<div class="card sign-msg"><div class="big">✅</div><h2>${esc(title)}</h2>
    <p>النموذج محفوظ لدى الموارد البشرية — The signed form is kept by HR.</p></div>`;
}

function info(d) {
  const e = d.employee;
  return `<div class="card sign-emp"><div><span>الموظف / Employee</span><b>${esc(e.name_ar)}</b>${e.name_en && e.name_en !== e.name_ar ? `<small>${esc(e.name_en)}</small>` : ""}</div>
    <div><span>المسمى / Position</span><b>${esc(e.job_title || "—")}</b></div>
    <div><span>القسم / Department</span><b>${esc(e.department || "—")}</b></div>
    <div><span>الفترة / Period</span><b>${esc(d.period || "—")}</b></div>${d.criteria_name ? `
    <div><span>النموذج / Form</span><b>${esc(d.criteria_name)}</b></div>` : ""}</div>`;
}

function sigBlock(label, name) {
  return `<div class="card"><h3>${label}</h3>
    <label class="lbl">الاسم / Name<input class="input" id="sname" value="${esc(name || "")}" required></label>
    <div class="sig-area"><canvas id="sig"></canvas><span class="sig-ph" id="sigph">وقّع هنا بإصبعك أو الماوس — Sign here</span></div>
    <div class="sign-row"><button class="btn ghost sm" type="button" id="sclear">مسح / Clear</button>
      <label class="btn ghost sm" for="supl" style="cursor:pointer">📷 رفع صورة التوقيع / Upload signature photo</label><input type="file" id="supl" accept="image/*" hidden></div>
    <p class="muted small" style="margin:6px 0 0">وقّع بإصبعك، أو صوّر توقيعك على ورقة بيضاء وارفعه — Sign with your finger, or upload a photo of your signature on white paper.</p>
    <p class="msg err" id="serr"></p>
    <button class="btn big-btn" id="ssend">✍️ اعتماد وتوقيع / Sign &amp; submit</button></div>`;
}

// Accor form helpers: the «reflect» prompts, and one card per competency group.
const enS = (t) => (t ? `<small class="en" dir="ltr">${esc(t)}</small>` : "");
const reflectBox = () => `<div class="card ac-reflect">${REFLECT.map(([ar, en], i) => (i ? `<span>• ${esc(ar)}${enS(en)}</span>` : `<b>${esc(ar)}${enS(en)}</b>`)).join("")}</div>`;
const noteBox = (id, ph, req) => `<textarea class="input ac-in" data-n="${id}" rows="2" maxlength="1000" placeholder="${esc(ph)}"${req ? " required" : ""}></textarea>`;
const notesFrom = () => Object.fromEntries([...view.querySelectorAll("[data-n]")].map((t) => [t.dataset.n, t.value.trim()]).filter(([, v]) => v));
function accorCards(d, withRate) {
  const groups = [...new Set(d.criteria.map((c) => c.group))];
  let i = 0;
  return groups.map((g) => `<div class="card"><h3>${esc(ACCOR_GROUPS[g]?.[0] || "")} <small class="muted">${esc(ACCOR_GROUPS[g]?.[1] || "")}</small></h3>
    ${d.criteria.filter((c) => c.group === g).map((c) => `<div class="acrit"><div class="crit-t"><b>${++i}. ${esc(c.ar)}</b>${enS(c.en)}
        ${c.d_ar ? `<p class="ac-d">${esc(c.d_ar)}${enS(c.d_en)}</p>` : ""}
        ${c.b_ar?.length ? `<details class="ac-b"><summary>السلوكيات الإرشادية / Indicative behaviours</summary><ul>${c.b_ar.map((b, k) => `<li>${esc(b)}${enS(c.b_en?.[k])}</li>`).join("")}</ul></details>` : ""}</div>
      ${withRate ? `<div class="rate stars4" data-c="${c.id}">${[1, 2, 3, 4].map((n) => `<button type="button" data-v="${n}" title="${esc(STARS[n][0])} — ${esc(STARS[n][1])}">${"★".repeat(n)}<small>${esc(STARS[n][2])}</small></button>`).join("")}</div>
        ${noteBox(c.id, "تعليق المقيّم (مطلوب) / Reviewer comment (required)", true)}` : noteBox(c.id, "تعليقك على هذه الكفاءة (اختياري) / Your comment")}</div>`).join("")}</div>`).join("");
}

function managerForm(d) {
  const accor = isAccor(d.criteria), perf = d.purpose === "performance";
  const legend = `<div class="ac-legend">${STARS.slice(1).map((x, n) => `<span><b>${"★".repeat(n + 1)}</b> ${esc(x[0])}${enS(x[1])}</span>`).join("")}</div>`;
  view.innerHTML = `${info(d)}
    ${accor ? `${reflectBox()}<div class="card"><h3>قيّم كل كفاءة بالنجوم (1 – 4)</h3><p class="muted small" style="margin-top:0">Rate each competency from 1 to 4 stars</p>${legend}</div>
      ${accorCards(d, true)}
      <div class="card"><div class="live" id="live">التقييم العام: —</div>
        <label class="lbl">التقييم العام — تعليق المقيّم / Overall comments <b class="req">*</b><textarea class="input" id="cmt" rows="3" maxlength="2000" required></textarea></label>
        <label class="lbl">مزيد من التعليقات / الدعم المطلوب — Further comments / support required <b class="req">*</b>${noteBox("support", "", true)}</label>
        <label class="lbl">أهداف قصيرة المدى للموظف لنقطة التحقق التالية — Short-term goals for the next check point <b class="req">*</b>${noteBox("goals", "", true)}</label></div>`
    : `<div class="card"><h3>قيّم الموظف (1 = ضعيف … 5 = ممتاز)</h3><p class="muted small" style="margin-top:0">Rate each criterion from 1 (weak) to 5 (excellent)</p>
      ${d.criteria.map((c, i) => `<div class="crit"><div class="crit-t"><b>${i + 1}. ${esc(c.ar)}</b><small>${esc(c.en)} • الوزن ${c.w}</small></div>
        <div class="rate" data-c="${c.id}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-v="${n}" title="${esc(SCALE[n])}">${n}<small>${esc(SCALE[n])}</small></button>`).join("")}</div></div>`).join("")}
      <div class="live" id="live">النتيجة: —</div></div>`}
    ${perf ? (accor ? "" : `<div class="card"><label class="lbl">ملاحظات المدير / Comments <b class="req">*</b><textarea class="input" id="cmt" rows="3" required></textarea></label></div>`) : `<div class="card"><h3>قرار تجديد العقد / Contract renewal</h3>
      <div class="decs">${Object.entries(DECISIONS).map(([k, [ar, en]]) => `<label class="dec ${k}"><input type="radio" name="dec" value="${k}"><b>${esc(ar)}</b><small>${esc(en)}</small></label>`).join("")}</div>
      <label class="lbl" id="noteL">السبب / الملاحظات / الشروط — Reason / notes <b class="req">*</b><textarea class="input" id="note" rows="2" required></textarea></label>
      ${accor ? "" : `<label class="lbl">ملاحظات المدير / Comments <b class="req">*</b><textarea class="input" id="cmt" rows="3" required></textarea></label>`}</div>`}
    ${sigBlock(accor ? "توقيع المقيّم / Reviewer signature" : "توقيع المدير المباشر / Manager signature", d.manager_name)}`;
  const scores = {};
  const live = () => {
    let pts = 0, n = 0;
    for (const c of d.criteria) if (scores[c.id]) { pts += (c.w * scores[c.id]) / (c.max || 5); n++; }
    const pct = Math.round((pts / d.max_total) * 1000) / 10;
    const avgOf = (list) => (list.length ? Math.round((list.reduce((a, c) => a + scores[c.id], 0) / list.length) * 10) / 10 : null);
    const lead = avgOf(d.criteria.filter((c) => c.group !== "job")), job = avgOf(d.criteria.filter((c) => c.group === "job"));
    $("#live").textContent = n === d.criteria.length
      ? (accor ? `التقييم العام / Overall: أكور ${lead} / 4 ★${job != null ? `  •  معايير الوظيفة ${job} / 4 ★` : ""}  —  ${pct}%` : `النتيجة: ${pct}%  (${Math.round(pts * 10) / 10} / ${d.max_total})`)
      : `قيّمت ${n} من ${d.criteria.length}`;
  };
  view.querySelectorAll(".rate").forEach((g) => g.addEventListener("click", (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    scores[g.dataset.c] = +b.dataset.v;
    g.querySelectorAll("button").forEach((x) => x.classList.toggle("on", +x.dataset.v <= +b.dataset.v));
    (g.closest(".acrit, .crit") || g).classList.remove("miss");
    live();
  }));
  // Every box is required for the reviewer: mark what is missing, jump to the first one, send nothing.
  view.querySelectorAll("textarea[required]").forEach((t) => t.addEventListener("input", () => t.classList.remove("miss")));
  view.querySelectorAll('input[name="dec"]').forEach((r) => r.addEventListener("change", () => $(".decs", view)?.classList.remove("miss")));
  const check = () => {
    const dec = view.querySelector('input[name="dec"]:checked');
    const miss = [];
    view.querySelectorAll(".rate[data-c]").forEach((g) => { if (!scores[g.dataset.c]) { const row = g.closest(".acrit, .crit") || g; row.classList.add("miss"); miss.push(row); } });
    view.querySelectorAll("textarea[required]").forEach((t) => { if (t.value.trim().length < 2) { t.classList.add("miss"); miss.push(t); } });
    if (!perf && !dec) { const d = $(".decs", view); d?.classList.add("miss"); if (d) miss.push(d); }
    if (miss.length) {
      miss.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      miss[0].scrollIntoView({ behavior: "smooth", block: "center" });
      $("#serr").textContent = `باقي ${miss.length} خانة — كل الخانات مطلوبة / ${miss.length} missing — all fields are required`;
      return false;
    }
    return true;
  };
  wireSign((body) => {
    const dec = view.querySelector('input[name="dec"]:checked');
    return { ...body, scores, decision: perf ? null : dec?.value, decision_note: perf ? "" : $("#note").value, comment: $("#cmt")?.value || "", notes: accor ? notesFrom() : null };
  }, (out) => {
    const link = `${location.origin}/s/${encodeURIComponent(out.employee_token)}`;
    const msg = out.optional
      ? `السلام عليكم،\nاكتمل تقييم أدائك الدوري بعد مناقشته معك، ويمكنك الاطلاع عليه وإضافة ملاحظاتك (اختياري) عبر الرابط:\n${link}\n\nإدارة الموارد البشرية — نوفوتيل المدينة المنورة`
      : `السلام عليكم،\nتقييم أدائك وقرار تجديد عقدك جاهزان للاطلاع والتوقيع، بعد مناقشتهما معك وجهًا لوجه، عبر الرابط:\n${link}\n\nإدارة الموارد البشرية — نوفوتيل المدينة المنورة`;
    view.innerHTML = `<div class="card sign-msg"><div class="big">✅</div><h2>${out.optional ? "تم — التقييم مكتمل" : "تم توقيع المدير بنجاح"}</h2>
      <p><b>الخطوة التالية:</b> اجلس مع الموظف وجهًا لوجه وناقش معه النتيجة والمعايير ونقاط القوة والضعف${out.optional ? "، ثم أرسل له الرابط يطّلع على تقييمه ويضيف ملاحظاته (اختياري)." : "، ثم يوقّع الموظف من نفس الجهاز أو بإرسال الرابط له."}</p>
      <input class="input" readonly value="${esc(link)}" id="elink">
      <div class="sign-row center"><button class="btn" id="cp">📋 نسخ الرابط</button>
      <a class="btn ghost" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">واتساب</a>
      <a class="btn ghost" href="${esc(link)}">✍️ يوقّع الموظف الحين</a></div></div>`;
    $("#cp").onclick = () => { navigator.clipboard?.writeText(link); $("#cp").textContent = "✔ تم النسخ"; };
  }, check);
}

function employeeForm(d) {
  const accor = isAccor(d.criteria), perf = d.purpose === "performance";
  view.innerHTML = `<div class="card sign-note">${perf ? "اطّلع على تقييم أدائك أدناه" : "اطّلع على تقييمك وقرار تجديد العقد أدناه"}، ثم وقّع للعلم والاستلام. توقيعك يعني الاطلاع وليس بالضرورة الموافقة — تقدر تكتب ملاحظاتك.</div>
    ${renderDoc(d)}
    ${accor ? `${reflectBox()}<div class="card sign-note">عمود الموظف (Heartist) في النموذج: اكتب رأيك في كل كفاءة إذا حاب — كله اختياري. / The Heartist column: add your view on each competency (optional).</div>
      ${accorCards(d, false)}
      <div class="card"><label class="lbl">مزيد من التعليقات / الدعم المطلوب — Further comments / support required${noteBox("support", "")}</label>
        <label class="lbl">أهدافك قصيرة المدى لنقطة التحقق التالية — Your short-term goals for the next check point${noteBox("goals", "")}</label></div>` : ""}
    <div class="card">${perf ? "" : `<h3>رغبتك في تجديد العقد / Your contract renewal</h3>
      <div class="decs"><label class="dec renew"><input type="radio" name="wish" value="renew"><b>أرغب في تجديد عقد عملي</b><small>I wish to renew my employment contract</small></label>
        <label class="dec not_renew"><input type="radio" name="wish" value="not_renew"><b>لا أرغب في تجديد عقد عملي</b><small>I do not wish to renew my employment contract</small></label></div>`}
      <label class="lbl">${accor ? "التقييم العام — تعليق الموظف (اختياري) / Overall — your comments" : "ملاحظات الموظف (اختياري) / Your comments"}<textarea class="input" id="cmt" rows="3"></textarea></label></div>
    ${sigBlock(accor ? "توقيع الموظف / Signature Heartist" : "توقيع الموظف / Employee signature", d.employee.name_ar)}`;
  wireSign((body) => {
    const w = view.querySelector('input[name="wish"]:checked')?.value;
    if (!perf && !w) { $("#serr").textContent = "اختر رغبتك في تجديد العقد — Choose whether you wish to renew"; return null; }
    return { ...body, wish: w, comment: $("#cmt").value, notes: accor ? notesFrom() : null };
  }, () => done("شكرًا — تم التوقيع / Thank you, signed"));
}

function wireSign(build, after, check) {
  const pad = sigPad($("#sig"), (has) => { $("#sigph").style.display = has ? "none" : ""; });
  $("#sclear").onclick = () => pad.clear();
  $("#supl").onchange = async (ev) => {
    const f = ev.target.files?.[0]; ev.target.value = "";
    try { if (f) await pad.load(f); $("#serr").textContent = ""; } catch { $("#serr").textContent = "تعذر قراءة الصورة — جرّب صورة ثانية"; }
  };
  $("#ssend").onclick = async () => {
    const err = $("#serr"); err.textContent = "";
    if (check && !check()) return;
    if (!$("#sname").value.trim()) return (err.textContent = "اكتب اسمك");
    if (pad.empty()) return (err.textContent = "التوقيع مطلوب — وقّع في المربع");
    const body = build({ token: tok, name: $("#sname").value.trim(), sig: pad.get() });
    if (!body) return;
    $("#ssend").disabled = true;
    try {
      const r = await fetch("/api/sign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "خطأ");
      window.scrollTo(0, 0);
      await after(d);
    } catch (e) { err.textContent = e.message; $("#ssend").disabled = false; }
  };
}

load().catch((e) => fail(e.message));

