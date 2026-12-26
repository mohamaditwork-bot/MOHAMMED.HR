// HR control platform — single page app (vanilla ES modules, no build step).
import { t, f, getLang, setLang } from "./i18n.js";
import { renderDoc, sigPad, GRADES, DECISIONS, STATUS as APR_STATUS } from "./appraisal-doc.js";
import { CRITERIA_SETS, defaultSetFor, ACCOR_GROUPS } from "./appraisal-criteria.js";
import {
  DOC_TYPES, DEFAULT_SETTINGS, docStatus, buildAlerts, ratio, groupRatio, isSaudi, saudisNeeded, ruleCoverage, leavingReason, renewalReady, docApplies, profileOnly, laborTracks,
  deptAr, reasonAr, ATT_CODES, LEAVE_CODES, leaveSpells, spellState, residencyPlan,
} from "./logic.js";
import { residencyWorkbook } from "./residency.js";

// ================= helpers =================
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const fmtDate = (v) => (typeof v === "string" && ISO.test(v.slice(0, 10)) ? v.slice(0, 10).split("-").reverse().join("-") : v ?? "");
const fmtNum = (n, d = 0) => (n === null || n === undefined || n === "" || isNaN(Number(n)) ? "" : Number(n).toLocaleString("en-US", { maximumFractionDigits: d }));
const pct = (x) => (isFinite(x) ? x.toFixed(1) + "%" : "—");
const norm = (s) => String(s ?? "").toLowerCase().replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
const isDark = () => document.documentElement.getAttribute("data-theme") === "dark";
const L = () => getLang();

let ME = null;
let FEATURES = { ai: false, email: false };
let D = null; // all data
let EMP = new Map(); // id -> employee
let charts = [];
const tableState = {};

const canEdit = () => ME && ["editor", "admin", "labor_editor", "apr_editor"].includes(ME.role);
const isAdmin = () => ME && ME.role === "admin";
// Read-only account limited to contractor labour: only these pages (the server sends labour data only).
const laborOnly = () => ME && (ME.role === "labor_viewer" || ME.role === "labor_editor");
const LABOR_PAGES = ["labor", "housing", "documents", "insurance", "dependents"];
// Training & development: the appraisals & contract renewals page only (the server sends just what it needs).
const aprRole = () => ME && ME.role === "apr_editor";
const settings = () => ({ ...DEFAULT_SETTINGS, ...(D?.settings || {}) });

async function api(path, opts = {}) {
  const o = { ...opts };
  if (o.body && typeof o.body !== "string" && !(o.body instanceof Blob) && !(o.body instanceof ArrayBuffer)) {
    o.body = JSON.stringify(o.body);
    o.headers = { "content-type": "application/json", ...(o.headers || {}) };
  }
  const r = await fetch(path, o);
  if (r.status === 401) {
    location.replace("/");
    throw new Error("401");
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || d.reason || "Error"), { status: r.status, data: d });
  return d;
}

function toast(msg, err = false, ms = 2600) {
  const el = document.createElement("div");
  el.className = "toast" + (err === "warn" ? " warn" : err ? " err" : "");
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

async function reload() {
  D = await api("/api/all");
  // Exit/re-entry visas are not kept; final-exit visas live only in the employee's file.
  D.documents = D.documents.filter((d) => d.doc_type !== "exit_reentry");
  D.profileDocs = D.documents.filter((d) => profileOnly(d.doc_type));
  D.documents = D.documents.filter((d) => !profileOnly(d.doc_type));
  EMP = new Map(D.employees.map((e) => [e.id, e]));
  // Saudis: passport / iqama / work permit are not needed — keep them out of every screen.
  D.documents = D.documents.filter((d) => docApplies(EMP.get(d.employee_id), d.doc_type));
  // Contractor labor: only Ajeer in lists, alerts and counts — their iqama and other papers show in the worker's file only.
  D.profileDocs.push(...D.documents.filter((d) => !laborTracks(EMP.get(d.employee_id), d.doc_type)));
  D.documents = D.documents.filter((d) => laborTracks(EMP.get(d.employee_id), d.doc_type));
}
const docById = (id) => [...D.documents, ...(D.profileDocs || [])].find((x) => x.id === id);

// Employees transferred from the hotel's sponsorship to an outside company (handled like contractor labor).
const isMoved = (e) => /^(منقولين|طرف ثالث)/.test(String(e?.company || ""));
// Transferred employees (منقولين) are listed with the labour (they work here on an Ajeer permit), marked "منقول".
// Their documents are still followed like any employee's, and they stay out of the hotel's Saudization count.
const groupOf = (e) => (e?.kind === "labor" ? "labor" : "staff");
const GROUP_LABEL = { staff: "u.staff", labor: "u.labor" };
const movedTag = (e) => (isMoved(e) ? ` <span class="pill s-info" title="${esc(t("u.moved.t"))}">↪ ${esc(t("u.moved"))}</span>` : "");
const empName = (e) => (e ? (L() === "en" && e.name_en ? e.name_en : e.name_ar) : "");
const docLabel = (k) => (DOC_TYPES[k] ? DOC_TYPES[k][L()] : k);
const stPill = (s) => `<span class="pill s-${s}">${esc(t("st." + s))}</span>`;
// «قيد الإصدار» with its reason (e.g. «فترة تجربة 7 أيام — من 21/11»).
const pendingNote = (d) => { try { return (typeof d?.details === "string" ? JSON.parse(d.details || "{}") : d?.details || {}).pending_note || ""; } catch { return ""; } };
const docPill = (d, s) => stPill(s) + (s === "pending" && pendingNote(d) ? ` <span class="muted small">${esc(pendingNote(d))}</span>` : "");
const daysCell = (d) => (d === null || d === undefined ? "" : `<span class="num ${d < 0 ? "d-exp" : ""}">${d}</span>`);

// ================= icons =================
const I = {
  dashboard: "M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z",
  employees: "M16 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4zm-8 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm0 2c-2.3 0-7 1.2-7 3.5V19h7v-2.5c0-.9.4-1.7 1-2.4A9 9 0 0 0 8 13zm8 0c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4z",
  labor: "M12 2 1 7l11 5 9-4.1V15h2V7zm-7 9.2V15c0 2.2 3.1 4 7 4s7-1.8 7-4v-3.8l-7 3.2z",
  housing: "M7 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm12-6h-8v7H3V5H1v15h2v-3h18v3h2v-9a4 4 0 0 0-4-4z",
  moved: "M6.99 11 3 15l3.99 4v-3H14v-2H6.99zM21 9l-3.99-4v3H10v2h7.01v3z",
  documents: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm-1 7V3.5L18.5 9zM8 13h8v2H8zm0 4h8v2H8z",
  saudization: "M4 20h16v2H4zM6 10h3v8H6zm5-4h3v12h-3zm5 7h3v5h-3z",
  recruitment: "M15 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4zM6 10V7H4v3H1v2h3v3h2v-3h3v-2zm9 4c-2.7 0-8 1.3-8 4v2h16v-2c0-2.7-5.3-4-8-4z",
  insurance: "M12 1 3 5v6c0 5.5 3.8 10.7 9 12 5.2-1.3 9-6.5 9-12V5zm-1 6h2v4h4v2h-4v4h-2v-4H7v-2h4z",
  dependents: "M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm-7 7a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm14 0a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM12 13c3 0 7 1.5 7 4v3H5v-3c0-2.5 4-4 7-4z",
  tasks: "M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z",
  platforms: "M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z",
  assistant: "M12 2a2 2 0 0 1 2 2c0 .7-.4 1.4-1 1.7V7h5a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3h5V5.7A2 2 0 0 1 12 2zM9 11.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
  import: "M5 20h14v-2H5zM19 9h-4V3H9v6H5l7 7z",
  settings: "M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.6 7.6 0 0 0-1.7-1L15 3h-4l-.4 2.7a7.6 7.6 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.6 7.6 0 0 0 1.7 1L11 21h4l.4-2.7a7.6 7.6 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z",
  users: "M12 12a5 5 0 1 0-5-5 5 5 0 0 0 5 5zm0 2c-3.3 0-10 1.7-10 5v3h20v-3c0-3.3-6.7-5-10-5z",
  movements: "M16 17.01V10h-2v7.01h-3L15 21l4-3.99zM9 3 5 6.99h3V14h2V6.99h3z",
  appraisals: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm-1 7V3.5L18.5 9zM7 18l2.5-3 1.8 2.2L14 14l3 4z",
  reports: "M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM9 17H7v-7h2zm4 0h-2V7h2zm4 0h-2v-4h2z",
  trash: "M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z",
  leaves: "M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V9h14zm-8.5-2.5-3-3 1.4-1.4 1.6 1.6 4.6-4.6 1.4 1.4z",
  audit: "M13 3a9 9 0 0 0-9 9H1l4 4 4-4H6a7 7 0 1 1 2.1 5l-1.4 1.4A9 9 0 1 0 13 3zm-1 5v5l4.3 2.5.7-1.2-3.5-2.1V8z",
};
const icon = (k) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${I[k] || I.dashboard}"/></svg>`;

const NAV = [
  ["nav.main", ["dashboard", "reports", "assistant"]],
  ["nav.people", ["employees", "labor", "leaves", "housing", "movements", "appraisals", "dependents"]],
  ["nav.compliance", ["documents", "insurance", "platforms", "tasks"]],
  ["nav.growth", ["saudization", "recruitment"]],
  ["nav.tools", ["import", "trash"]],
  ["nav.admin", ["settings", "users", "audit"], true],
];

function renderNav() {
  const st = settings();
  const alerts = buildAlerts(D.employees, D.documents, st, undefined, { appraisals: D.appraisals || [], attachments: D.attachments || [] });
  const counts = {
    employees: D.employees.filter((e) => groupOf(e) === "staff" && e.status !== "left").length,
    labor: D.employees.filter((e) => groupOf(e) === "labor" && e.status !== "left").length,
    documents: alerts.length,
    tasks: D.tasks.filter((x) => x.status === "open").length,
    recruitment: D.applicants.filter((a) => !["hired", "rejected"].includes(a.stage)).length,
    appraisals: (D.appraisals || []).filter((a) => a.purpose !== "performance" && a.status !== "completed").length,
    leaves: onLeaveToday(),
  };
  let h = "";
  for (const [g, items, adminOnly] of NAV) {
    if (adminOnly && !isAdmin()) continue;
    const shown = laborOnly() ? items.filter((k) => LABOR_PAGES.includes(k)) : aprRole() ? items.filter((k) => k === "appraisals") : items;
    if (!shown.length) continue;
    h += `<div class="nav-group">${esc(t(g))}</div>`;
    for (const k of shown) {
      const c = counts[k];
      const badge = c ? `<span class="badge ${k === "documents" || k === "tasks" ? "alert" : ""}">${c}</span>` : "";
      h += `<a href="#${k}" data-k="${k}">${icon(k)}<span>${esc(t("p." + k))}</span>${badge}</a>`;
    }
  }
  $("#nav").innerHTML = h;
  $$("#nav a").forEach((el) => el.addEventListener("click", () => { tableState.report = null; }));
  $("#me").innerHTML = `<b>${esc(ME.name)}</b><span style="color:#a8a9d2">${esc(t("role." + ME.role))}</span><div>
    <button id="pwBtn">${esc(t("change.password"))}</button><button id="outBtn">${esc(t("logout"))}</button></div>`;
  $("#pwBtn").onclick = openPassword;
  $("#outBtn").onclick = async () => {
    await fetch("/api/logout", { method: "POST" });
    location.replace("/");
  };
  markActive();
}

function paintChrome() {
  const st = settings();
  $("#topTitle").textContent = t("app");
  $("#topSub").textContent = L() === "en" ? st.hotel_name_en : st.hotel_name_ar;
  $("#sideSub").textContent = t("hr");
  $("#gq").placeholder = t("search.global");
  $("#langBtn").textContent = t("lang");
  $("#themeBtn").title = t("theme");
  $("#printBtn").title = t("print");
}

const PAGES = {};
function currentPage() {
  const k = (location.hash || "#dashboard").slice(1).split("/")[0];
  if (laborOnly()) return LABOR_PAGES.includes(k) && PAGES[k] ? k : "labor";
  if (aprRole()) return "appraisals";
  if (["settings", "users", "audit"].includes(k) && !isAdmin()) return "dashboard";
  return PAGES[k] ? k : "dashboard";
}
function markActive() {
  const k = currentPage();
  $$("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.k === k));
}

function route() {
  lastTable = null;
  charts.forEach((c) => c.dispose());
  charts = [];
  const k = currentPage();
  markActive();
  $("#side").classList.remove("open");
  document.title = t("p." + k) + " — " + t("app");
  $("#printTitle").textContent = t("p." + k);
  $("#footTxt").textContent = `${settings()[L() === "en" ? "hotel_name_en" : "hotel_name_ar"] || "Novotel"} — ${t("app")}`;
  $("#footMeta").textContent = `© ${new Date().getFullYear()} • ${t("print.generated")}: ${fmtDate(new Date().toISOString())}`;
  $("#printMeta").textContent = `${settings()[L() === "en" ? "hotel_name_en" : "hotel_name_ar"]} • ${t("print.generated")}: ${fmtDate(new Date().toISOString())} • ${t("print.by")}: ${ME.name}`;
  PAGES[k]();
}

function head(title, sub, actions = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ""}</div><div class="acts">${actions}</div></div>`;
}

// ================= charts =================
function chart(el, option) {
  if (!window.echarts || !el) return;
  const c = echarts.init(el, isDark() ? "dark" : null, { renderer: "svg" });
  const font = getComputedStyle(document.body).fontFamily;
  c.setOption({ backgroundColor: "transparent", textStyle: { fontFamily: font }, ...option });
  charts.push(c);
  return c;
}
window.addEventListener("resize", () => charts.forEach((c) => c.resize()));
const PALETTE = ["#23234f", "#c9a24b", "#2f62c9", "#1d8048", "#e8892a", "#8e44ad", "#16a3a3", "#c4372a", "#7f8c8d", "#5d6dd6"];
const palette = () => (isDark() ? ["#9ea3ff", "#e3bf6b", "#8fb1ff", "#5ed492", "#ffb35c", "#c792ea", "#4fd1d1", "#ff7b6e", "#b0b7c3", "#7f8cff"] : PALETTE);

// ================= generic table =================
// cfg: { id, rows, cols:[{k,label,get,render,num,wrap}], filters:[{k,label,get}], chipKey, chipGet, chipLabel, onRow, exportName, actions }
function dataTable(root, cfg) {
  const st = (tableState[cfg.id] ||= { q: "", chip: "", f: {}, sort: null });
  const getv = (col, r) => (col.get ? col.get(r) : r[col.k]);
  const chipVals = cfg.chipGet ? [...new Set(cfg.rows.map(cfg.chipGet).filter((v) => v !== null && v !== undefined && v !== ""))] : [];
  const filters = (cfg.filters || []).map((fl) => ({
    ...fl,
    vals: [...new Set(cfg.rows.map(fl.get).filter((v) => v !== null && v !== undefined && v !== ""))].sort((a, b) => String(a).localeCompare(String(b), "ar")),
  }));

  root.innerHTML = `
    ${chipVals.length > 1 ? `<div class="chips">${["", ...chipVals].map((v) => `<button class="chip" data-v="${esc(v)}">${esc(v === "" ? t("all") : cfg.chipLabel ? cfg.chipLabel(v) : v)} <b>${v === "" ? cfg.rows.length : cfg.rows.filter((r) => cfg.chipGet(r) === v).length}</b></button>`).join("")}</div>` : ""}
    <div class="toolbar">
      <input class="input q" placeholder="${esc(t("search"))}" value="${esc(st.q)}">
      ${filters.filter((fl) => fl.vals.length > 1).map((fl) => `<select class="input" data-f="${fl.k}"><option value="">${esc(fl.label)}</option>${fl.vals.map((v) => `<option value="${esc(v)}" ${st.f[fl.k] === String(v) ? "selected" : ""}>${esc(fl.fmt ? fl.fmt(v) : v)}</option>`).join("")}</select>`).join("")}
      ${cfg.actions || ""}
      <button class="btn ghost sm xl">${esc(t("export"))}</button>
      <span class="count"></span>
    </div>
    <div class="tbl"><table><thead><tr>${cfg.cols.map((c, i) => `<th data-i="${i}" class="${c.num ? "num" : ""}">${esc(c.label)} ${st.sort && st.sort.i === i ? (st.sort.d > 0 ? "▲" : "▼") : ""}</th>`).join("")}</tr></thead><tbody></tbody></table></div>`;

  const filtered = () => {
    const q = norm(st.q);
    let rows = cfg.rows.filter((r) => {
      if (st.chip && cfg.chipGet && String(cfg.chipGet(r)) !== st.chip) return false;
      for (const fl of filters) if (st.f[fl.k] && String(fl.get(r)) !== st.f[fl.k]) return false;
      if (!q) return true;
      return cfg.cols.some((c) => norm(fmtDate(getv(c, r))).includes(q)) || (cfg.searchExtra && norm(cfg.searchExtra(r)).includes(q));
    });
    if (st.sort) {
      const c = cfg.cols[st.sort.i];
      rows = [...rows].sort((a, b) => {
        const x = getv(c, a), y = getv(c, b);
        if (x === null || x === undefined || x === "") return 1;
        if (y === null || y === undefined || y === "") return -1;
        const nx = Number(x), ny = Number(y);
        return (!isNaN(nx) && !isNaN(ny) && x !== "" ? nx - ny : String(x).localeCompare(String(y), "ar")) * st.sort.d;
      });
    }
    return rows;
  };
  const draw = () => {
    const rows = filtered();
    $("tbody", root).innerHTML = rows.length
      ? rows.map((r) => `<tr class="${cfg.onRow ? "click" : ""} ${cfg.rowClass ? cfg.rowClass(r) : ""}" data-id="${esc(r.id)}">${cfg.cols.map((c) => `<td class="${c.num ? "num" : ""} ${c.wrap ? "wrap" : ""}">${c.render ? c.render(r) : esc(fmtDate(getv(c, r)))}</td>`).join("")}</tr>`).join("")
      : `<tr><td colspan="${cfg.cols.length}" class="empty">${esc(t("none"))}</td></tr>`;
    $(".count", root).textContent = `${rows.length} ${t("of")} ${cfg.rows.length}`;
    $$(".chip", root).forEach((c) => c.classList.toggle("on", c.dataset.v === st.chip));
    if (cfg.onRow) $$("tbody tr[data-id]", root).forEach((tr) => tr.addEventListener("click", (e) => {
      if (e.target.closest("button,a,select,input")) return;
      cfg.onRow(cfg.rows.find((r) => String(r.id) === tr.dataset.id));
    }));
    if (cfg.afterDraw) cfg.afterDraw(root);
    if (!root.closest(".modal")) lastTable = { cfg, rows, root };
  };
  $(".q", root).addEventListener("input", (e) => { st.q = e.target.value; draw(); });
  $$("select[data-f]", root).forEach((s) => s.addEventListener("change", () => { st.f[s.dataset.f] = s.value; draw(); }));
  $$(".chip", root).forEach((c) => c.addEventListener("click", () => { st.chip = c.dataset.v; draw(); }));
  $$("th[data-i]", root).forEach((th) => th.addEventListener("click", () => {
    const i = +th.dataset.i;
    st.sort = st.sort && st.sort.i === i ? (st.sort.d > 0 ? { i, d: -1 } : null) : { i, d: 1 };
    dataTable(root, cfg);
  }));
  $(".xl", root).addEventListener("click", () => exportXlsx(cfg.exportName || cfg.id, cfg.cols.filter((c) => !c.noExport), filtered(), getv));
  draw();
}

function exportXlsx(name, cols, rows, getv) {
  if (!window.XLSX) return toast("Excel library is still loading", true);
  const aoa = [cols.map((c) => c.label), ...rows.map((r) => cols.map((c) => {
    const v = c.exportGet ? c.exportGet(r) : getv(c, r);
    return typeof v === "string" && ISO.test(v) ? fmtDate(v) : v ?? "";
  }))];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  if (L() === "ar") ws["!views"] = [{ RTL: true }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, String(name).slice(0, 30));
  XLSX.writeFile(wb, `${name}-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// ================= forms =================
const OPTS = {
  gender: () => [["ذكر", L() === "en" ? "Male" : "ذكر"], ["أنثى", L() === "en" ? "Female" : "أنثى"]],
  status: () => [["active", t("emp.active")], ["left", t("emp.left")]],
  kind: () => [["staff", t("p.employees")], ["labor", t("p.labor")]],
  doc_type: () => Object.keys(DOC_TYPES).map((k) => [k, docLabel(k)]),
  employee_id: () => D.employees.slice().sort((a, b) => a.name_ar.localeCompare(b.name_ar, "ar")).map((e) => [String(e.id), `${empName(e)} — ${e.id_no || ""}`]),
  job_id: () => D.jobs.map((j) => [String(j.id), j.title]),
  stage: () => ["new", "screening", "interview", "offer", "hired", "rejected"].map((s) => [s, t("stage." + s)]),
  jobstatus: () => ["open", "on_hold", "closed"].map((s) => [s, t("job." + s)]),
  taskstatus: () => [["open", t("task.open")], ["done", t("task.done")]],
  category: () => ["general", "renewal", "insurance", "missing_date", "platform"].map((s) => [s, t("cat." + s)]),
  saudi_only: () => [["false", t("no")], ["true", t("yes")]],
  yesno: () => [["false", t("no")], ["true", t("yes")]],
  move_type: () => ["promotion", "transfer", "salary", "title", "contract", "warning", "termination", "resignation", "other"].map((k) => [k, t("mv." + k)]),
};

const FORMS = {
  staff: [
    ["", ["name_ar*", "name_en", "emp_no", "id_no", "nationality", "gender:gender", "birth_date:date", "mobile", "email", "national_address"]],
    ["job", ["sector", "department", "job_title", "iqama_job", "qiwa_job", "join_date:date", "grade", "leave_days:number", "status:status"]],
    ["salary", ["basic_salary:number", "housing", "transport", "total_salary:number", "bank", "iban"]],
    ["other", ["qualification", "specialty", "experience", "gosi", "room", "room_type", "notes:textarea"]],
  ],
  labor: [
    ["", ["name_ar*", "name_en", "emp_no", "id_no", "company", "nationality", "birth_date:date", "mobile", "room"]],
    ["job", ["department", "job_title", "iqama_job", "work_hours:number", "join_date:date", "start_date:date", "basic_salary:number", "status:status", "notes:textarea"]],
  ],
  documents: [["", ["employee_id*:employee_id", "doc_type*:doc_type", "number", "issue_date:date", "expiry_date:date", "notes:textarea"]]],
  dependents: [["", ["employee_id:employee_id", "name*", "iqama_no", "relation", "passport_expiry:date", "notes:textarea"]]],
  insurance: [["", ["employee_id:employee_id", "member_name*", "id_no", "relation", "class", "gender:gender", "nationality", "birth_date:date", "mobile", "member_no", "notes:textarea"]]],
  tasks: [["", ["title*", "category:category", "status:taskstatus", "person", "id_no", "due_date:date", "details:textarea"]]],
  jobs: [["", ["title*", "department", "openings:number", "saudi_only:saudi_only", "status:jobstatus", "salary_range", "description:textarea"]]],
  applicants: [["", ["name*", "job_id:job_id", "stage:stage", "nationality", "id_no", "mobile", "email", "rating:number", "source", "expected_salary:number", "notes:textarea", "cv_text:textarea"]]],
  movements: [["", ["employee_id*:employee_id", "move_type*:move_type", "move_date*:date", "from_value", "to_value", "notes:textarea"]]],
  saud_rules: [["", ["name*", "required_pct:number", "source", "effective_date:date", "occupations:textarea", "notes:textarea"]]],
};
const SEC = { job: ["بيانات الوظيفة", "Job"], salary: ["الراتب والبنك", "Salary & bank"], other: ["أخرى", "Other"] };

function fieldHtml(spec, row) {
  const [name, type = "text"] = spec.split(":");
  const req = name.endsWith("*");
  const k = name.replace("*", "");
  let v = row?.[k];
  if (v === null || v === undefined) v = "";
  if (typeof v === "boolean") v = String(v);
  const label = `<label class="fl">${esc(f(k))}${req ? " *" : ""}</label>`;
  const full = type === "textarea" ? "full" : "";
  let input;
  if (OPTS[type]) {
    input = `<select class="input" name="${k}" ${req ? "required" : ""}><option value=""></option>${OPTS[type]().map(([val, lab]) => `<option value="${esc(val)}" ${String(v) === String(val) ? "selected" : ""}>${esc(lab)}</option>`).join("")}</select>`;
  } else if (type === "textarea") {
    input = `<textarea class="input" name="${k}">${esc(v)}</textarea>`;
  } else {
    const it = type === "date" ? "date" : type === "number" ? "number" : k === "email" ? "email" : "text";
    const ltr = ["date", "number"].includes(type) || ["id_no", "iqama_no", "mobile", "iban", "email", "emp_no", "member_no", "number"].includes(k);
    input = `<input class="input" type="${it}" ${it === "number" ? 'step="any"' : ""} name="${k}" value="${esc(String(v).slice(0, it === "date" ? 10 : undefined))}" ${req ? "required" : ""} ${ltr ? 'dir="ltr"' : ""}>`;
  }
  return `<div class="${full}">${label}${input}</div>`;
}

// Opens an add/edit form for any table. preset = values for a new record.
function openForm(table, row, { form, title, preset, onSaved } = {}) {
  const groups = FORMS[form || table];
  const data = row || preset || {};
  const m = modal(`
    <header><div><h3>${esc(title || (row ? t("edit") : t("add")))}</h3>${row ? `<small>${esc(row.name_ar || row.name || row.title || row.member_name || "")}</small>` : ""}</div><button class="x" data-close>×</button></header>
    <form class="body" id="frm">${groups.map(([sec, fields]) => `${sec ? `<div class="form-sec">${esc(SEC[sec][L() === "en" ? 1 : 0])}</div>` : ""}<div class="form-grid">${fields.map((s) => fieldHtml(s, data)).join("")}</div>`).join("")}
      <p class="msg err" id="ferr"></p></form>
    <footer>${row && canEdit() ? `<button class="btn danger sm" id="fdel" style="margin-inline-end:auto">${esc(t("delete"))}</button>` : ""}
      <button class="btn ghost" data-close>${esc(t("cancel"))}</button><button class="btn" id="fsave">${esc(t("save"))}</button></footer>`);
  if (!canEdit()) {
    $$("input,select,textarea", m.root).forEach((x) => (x.disabled = true));
    $("#fsave", m.root).remove();
  }
  $("#fsave", m.root)?.addEventListener("click", async () => {
    const frm = $("#frm", m.root);
    if (!frm.reportValidity()) return;
    const body = Object.fromEntries(new FormData(frm).entries());
    if (preset) for (const [k, v] of Object.entries(preset)) if (!(k in body)) body[k] = v;
    if (row) body.id = row.id;
    try {
      const out = await api(`/api/rows?table=${table}`, { method: row ? "PUT" : "POST", body });
      m.close();
      if (out.warning) toast("✈️ " + out.warning, "warn", 9000); else toast(t("saved"));
      await refresh();
      onSaved && onSaved(out.row);
    } catch (e) {
      $("#ferr", m.root).textContent = e.message;
    }
  });
  $("#fdel", m.root)?.addEventListener("click", async () => {
    if (!confirm(t("confirm.delete"))) return;
    try {
      await api(`/api/rows?table=${table}`, { method: "DELETE", body: { id: row.id } });
      m.close();
      toast(t("deleted"));
      await refresh();
    } catch (e) {
      $("#ferr", m.root).textContent = e.message;
    }
  });
}

async function refresh() {
  await reload();
  renderNav();
  route();
}

function modal(html, cls = "") {
  const root = $("#modalRoot");
  const wrap = document.createElement("div");
  wrap.className = "modal-bg";
  wrap.innerHTML = `<div class="modal ${cls}" role="dialog">${html}</div>`;
  root.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) close(); });
  $$("[data-close]", wrap).forEach((b) => b.addEventListener("click", close));
  const onKey = (e) => { if (e.key === "Escape") { close(); document.removeEventListener("keydown", onKey); } };
  document.addEventListener("keydown", onKey);
  return { root: wrap, close };
}

// ================= PRINTING =================
// Every print is one official document: logo, hotel and department, title, filters in effect, date,
// prepared by, clean tables (no buttons or inputs), a signature line, and page numbers on every page.
let lastTable = null; // the table on screen: { cfg, rows, root } (set by dataTable)
const hotelName = () => settings()[L() === "en" ? "hotel_name_en" : "hotel_name_ar"] || "Novotel";

// Screen HTML → print HTML: buttons become plain labels, inputs/actions/charts removed.
function cleanHtml(html) {
  const box = document.createElement("div");
  box.innerHTML = html;
  box.querySelectorAll(".row-acts, .no-print, input, select, textarea, .chart, .b-acts, .x, .ai-actions").forEach((n) => n.remove());
  box.querySelectorAll("button").forEach((b) => {
    const s = document.createElement("span");
    s.className = b.className.split(/\s+/).filter((c) => !["btn", "ghost", "sm", "link", "click"].includes(c)).join(" ");
    s.innerHTML = b.innerHTML;
    b.replaceWith(s);
  });
  box.querySelectorAll("a").forEach((a) => a.replaceWith(...a.childNodes));
  box.querySelectorAll("table").forEach((tb) => { tb.className = "rtable"; tb.removeAttribute("style"); });
  box.querySelectorAll("[style]").forEach((n) => { if (/max-height|overflow/.test(n.getAttribute("style"))) n.removeAttribute("style"); });
  return box.innerHTML;
}

function printDoc({ title, subtitle = "", body, landscape = false, sign = true, raw = false }) {
  const today = fmtDate(new Date().toISOString());
  const head = `<div class="report-head"><img src="/logo-navy.png" alt="Novotel"><div><b>${esc(title)}</b><span>${esc(hotelName())} — ${esc(t("hr"))}${subtitle ? ` • ${esc(subtitle)}` : ""}</span></div>
    <div class="rmeta">${esc(t("rep.date"))}: <span class="num">${esc(today)}</span><br>${esc(t("rep.prepared"))}: ${esc(ME?.name || "")}</div></div>`;
  const signs = sign ? `<div class="report-sign"><div>${esc(t("rep.prepared"))}: ${esc(ME?.name || "")}</div><div>${esc(t("rep.sign"))}: ____________________</div><div>${esc(t("rep.date"))}: <span class="num">${esc(today)}</span></div></div>` : "";
  $("#printDoc").innerHTML = `<div class="report-doc pdoc">${raw ? "" : head}${body}${signs}</div>`;
  let ps = $("#printPage");
  if (!ps) { ps = document.createElement("style"); ps.id = "printPage"; document.head.appendChild(ps); }
  const cssText = (v) => String(v).replace(/[\\"<>{}\n\r]/g, " ");
  const footer = `${cssText(t("print.page"))} " counter(page) " / " counter(pages) "   •   ${cssText(hotelName())} — ${cssText(t("hr"))}   •   ${cssText(t("print.conf"))}`;
  ps.textContent = `@media print { @page { size: A4 ${landscape ? "landscape" : "portrait"}; margin: 12mm 10mm 15mm; @top-left { content: ""; } @top-center { content: ""; } @top-right { content: ""; } @bottom-left { content: ""; } @bottom-right { content: ""; } @bottom-center { content: "${footer}"; font-size: 8pt; color: #666; } } }`;
  document.body.classList.add("printing-doc");
}
function endPrint() {
  document.body.classList.remove("printing-doc");
  $("#printDoc").innerHTML = "";
}
window.addEventListener("afterprint", endPrint);
// Ctrl+P / the browser's print menu also get the official document.
window.addEventListener("beforeprint", () => { if (!document.body.classList.contains("printing-doc")) buildPagePrint(); });
function printNow(opts) { printDoc(opts); setTimeout(() => window.print(), 60); }

// A table page: exactly the rows on screen (search, chips and filters applied), data columns only.
function tablePrint(title) {
  const { cfg, rows } = lastTable;
  const st = tableState[cfg.id] || {};
  const cols = cfg.cols.filter((c) => !c.noExport && c.label);
  const getv = (c, r) => (c.get ? c.get(r) : r[c.k]);
  const cell = (c, r) => (c.render ? cleanHtml(c.render(r)) : esc(fmtDate(getv(c, r)) ?? ""));
  const filters = [st.q && `${t("search")}: ${st.q}`, st.chip, ...Object.values(st.f || {}).filter(Boolean)].filter(Boolean);
  const tab = $("#view .tabs button.on, #view .tabs .tab.on")?.textContent.replace(/\s+\d+\s*$/, "").trim();
  return {
    title, subtitle: tab || "", landscape: cols.length > 6,
    body: `<div class="rsum"><div><span>${esc(t("rep.count"))}</span><b class="num">${rows.length}</b></div>${filters.length ? `<div class="rsum-wide"><span>${esc(t("rep.filters"))}</span><b class="small">${esc(filters.join(" • "))}</b></div>` : ""}</div>
      <table class="rtable"><thead><tr><th class="num">#</th>${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r, i) => `<tr><td class="num">${i + 1}</td>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${cell(c, r)}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length + 1}" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table>`,
  };
}

// Any other page (dashboard, Saudization…): KPIs as a summary, each card as a titled section,
// tables cleaned, charts as images.
function viewPrint(title) {
  const v = $("#view");
  const parts = [];
  const kpis = $$(".kpis .kpi", v);
  if (kpis.length) parts.push(`<div class="rsum">${kpis.map((k) => `<div><span>${esc($(".l", k)?.textContent || "")}</span><b class="num">${esc($(".v", k)?.textContent || "")}</b>${$(".h", k)?.textContent ? `<small class="muted">${esc($(".h", k).textContent)}</small>` : ""}</div>`).join("")}</div>`);
  for (const card of $$(".card", v)) {
    if (card.classList.contains("kpi") || card.closest(".kpis") || card.classList.contains("no-print")) continue;
    const h = $("h3", card)?.textContent.trim();
    const chartEl = $(".chart", card);
    const inst = chartEl && window.echarts ? echarts.getInstanceByDom(chartEl) : null;
    let inner = "";
    if (inst) inner = `<img class="chart-img" src="${chartImage(inst, chartEl)}" alt="">`;
    else {
      const c = card.cloneNode(true);
      $("h3", c)?.remove();
      inner = cleanHtml(c.innerHTML);
    }
    if (!inner.replace(/<[^>]+>/g, "").trim() && !inst) continue;
    parts.push(`<section class="psec">${h ? `<h3 class="rsec">${esc(h)}</h3>` : ""}${inner}</section>`);
  }
  if (!parts.length) { const c = v.cloneNode(true); $(".page-head", c)?.remove(); parts.push(cleanHtml(c.innerHTML)); }
  return { title, body: parts.join("") };
}

// A chart drawn again off-screen on a white canvas (light colours), as a PNG for the printout.
function chartImage(inst, el) {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-10000px;top:0;width:${el.clientWidth || 600}px;height:${el.clientHeight || 300}px`;
  document.body.appendChild(box);
  const c = echarts.init(box, null, { renderer: "canvas" });
  const opt = inst.getOption();
  c.setOption({ ...opt, animation: false, backgroundColor: "#fff" });
  const url = c.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: "#fff" });
  c.dispose(); box.remove();
  return url;
}

// The page on screen → print document.
function buildPagePrint() {
  const k = currentPage();
  const title = $("#view .page-head h1")?.textContent.trim() || t("p." + k);
  const rep = $("#view .report-doc");
  if (rep) {
    const c = rep.cloneNode(true);
    $(".report-head", c)?.remove(); $(".report-sign", c)?.remove();
    const cols = Math.max(0, ...$$("table", c).map((tb) => tb.rows[0]?.cells.length || 0));
    return printDoc({ title, body: cleanHtml(c.innerHTML), landscape: cols > 7 });
  }
  if (lastTable && $("#view").contains(lastTable.root)) return printDoc(tablePrint(title));
  const sub = $("#view [data-psub]")?.dataset.psub;
  return printDoc({ ...viewPrint(title), ...(sub ? { subtitle: sub } : {}) });
}

// The employee file as an official record (every section, not just the open tab).
function printProfile(id) {
  const e = EMP.get(id);
  if (!e) return;
  const st = settings();
  const rows = (pairs) => {
    const list = pairs.filter(([, v]) => v !== null && v !== undefined && v !== "");
    let h = "";
    for (let i = 0; i < list.length; i += 2) h += `<tr>${list.slice(i, i + 2).map(([l, v]) => `<th>${esc(l)}</th><td>${esc(v)}</td>`).join("")}${i + 1 >= list.length ? "<th></th><td></td>" : ""}</tr>`;
    return `<table class="rtable kvt"><tbody>${h}</tbody></table>`;
  };
  const tbl = (heads, list) => `<table class="rtable"><thead><tr>${heads.map((x) => `<th>${esc(x)}</th>`).join("")}</tr></thead><tbody>${list.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${heads.length}" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table>`;
  const money = (v) => (v === null || v === undefined || v === "" ? "" : fmtNum(v, 2));
  const info = rows([
    [f("name") + " (AR)", e.name_ar], [f("name") + " (EN)", e.name_en], [f("emp_no"), e.emp_no], [f("id_no"), e.id_no],
    [f("nationality"), e.nationality], [f("gender"), e.gender], [f("birth_date"), fmtDate(e.birth_date)], [f("mobile"), e.mobile],
    [f("email"), e.email], [f("sector"), e.sector], [f("department"), e.department], [f("job_title"), e.job_title],
    [f("iqama_job"), e.iqama_job], [f("qiwa_job"), e.qiwa_job], [f("company"), e.company], [f("join_date"), fmtDate(e.join_date)],
    [f("grade"), e.grade], [f("leave_days"), e.leave_days], [f("basic_salary"), money(e.basic_salary)], [f("housing"), isNaN(Number(e.housing)) ? e.housing : money(e.housing)],
    [f("transport"), isNaN(Number(e.transport)) ? e.transport : money(e.transport)], [f("total_salary"), money(e.total_salary)], [f("bank"), e.bank], [f("iban"), e.iban],
    [f("status"), t("emp." + e.status)],
  ]);
  const docs = [...(D.profileDocs || []), ...D.documents].filter((d) => d.employee_id === id).map((d) => ({ d, s: docStatus(d, st) }));
  const sections = [
    [t("details"), info],
    [t("p.documents"), tbl([t("doc.type"), t("doc.number"), t("doc.issue"), t("doc.expiry"), t("doc.days"), t("doc.status")],
      docs.map(({ d, s }) => [esc(docLabel(d.doc_type)), `<span class="num">${esc(d.number || "")}</span>`, `<span class="num">${esc(fmtDate(d.issue_date))}</span>`, `<span class="num">${esc(fmtDate(s.expiry || d.expiry_date))}</span>`, `<span class="num">${s.days ?? ""}</span>`, profileOnly(d.doc_type) ? esc(docLabel(d.doc_type)) : docPill(d, s.status)]))],
    [t("p.movements"), tbl([f("move_date"), f("move_type"), f("from_value"), f("to_value"), f("notes")],
      D.movements.filter((x) => x.employee_id === id).map((x) => [esc(fmtDate(x.move_date)), esc(t("mv." + x.move_type)), esc(fmtDate(x.from_value) || ""), esc(fmtDate(x.to_value) || ""), esc(x.notes || "")]))],
    [t("p.appraisals"), tbl([t("apr.period"), t("apr.score"), t("apr.decision"), f("status")],
      (D.appraisals || []).filter((a) => a.employee_id === id).map((a) => [esc(a.period || ""), a.total != null ? `${esc(a.total)}%` : "—", esc(a.purpose === "performance" ? t("apr.perf") : DECISIONS[a.decision]?.[L() === "en" ? 1 : 0] || "—"), esc(APR_STATUS[a.status]?.[L() === "en" ? 1 : 0] || a.status)]))],
    [t("p.dependents"), tbl([f("name"), f("iqama_no"), f("relation"), f("passport_expiry")],
      D.dependents.filter((d) => d.employee_id === id).map((d) => [esc(d.name), esc(d.iqama_no || ""), esc(d.relation || ""), esc(fmtDate(d.passport_expiry))]))],
  ];
  printNow({
    title: `${t("print.file")} — ${empName(e)}`,
    subtitle: [e.job_title, e.department || e.company].filter(Boolean).join(" • "),
    body: sections.map(([h, b]) => `<section class="psec"><h3 class="rsec">${esc(h)}</h3>${b}</section>`).join(""),
  });
}

function printModal(m) {
  // Modals with an official document inside (appraisal, AI answer) print that document as it is.
  const doc = $(".report-doc", m.root);
  if (doc) return printNow({ title: "", body: doc.outerHTML, raw: true, sign: false });
  printNow({ title: $("header h3", m.root)?.textContent || "", body: cleanHtml($(".body", m.root)?.innerHTML || "") });
}

// ================= DASHBOARD =================
PAGES.dashboard = () => {
  const st = settings();
  const active = D.employees.filter((e) => e.status !== "left");
  const staff = active.filter((e) => e.kind === "staff");
  const labor = active.filter((e) => groupOf(e) === "labor");
  const r = ratio(staff);
  const docSt = D.documents.filter((d) => EMP.get(d.employee_id)?.status !== "left").map((d) => ({ d, s: docStatus(d, st) }));
  const cnt = (s) => docSt.filter((x) => x.s.status === s).length;
  const alerts = buildAlerts(D.employees, D.documents, st, undefined, { appraisals: D.appraisals || [], attachments: D.attachments || [] });
  const openJobs = D.jobs.filter((j) => j.status === "open");
  const activeApps = D.applicants.filter((a) => !["hired", "rejected"].includes(a.stage));
  const need = saudisNeeded(r, st.saudization_target);
  const kpi = (l, v, h, cls = "", go = "") => `<div class="card kpi ${cls} ${go ? "click" : ""}" ${go ? `data-go="${go}"` : ""}><div class="l">${esc(l)}</div><div class="v num">${v}</div><div class="h">${esc(h || "")}</div></div>`;

  if (!D.employees.length) {
    $("#view").innerHTML = `${welcome()}
      <div class="card empty-state"><div class="big">📂</div><h2>${esc(t("empty.title"))}</h2><p>${esc(t("empty.desc"))}</p>
      ${canEdit() ? `<a class="btn" href="#import">⬆ ${esc(t("empty.go"))}</a>` : ""}</div>`;
    return;
  }
  $("#view").innerHTML = `${welcome()}
    ${head(t("p.dashboard"), `${t("today")}: ${fmtDate(new Date().toISOString())}`, `${FEATURES.ai ? `<button class="btn" id="aiIns">✦ ${esc(t("ai.generate"))}</button>` : ""}<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`)}
    <div id="aiOut"></div>
    <div class="grid kpis">
      ${kpi(t("k.staff"), r.total, "", "", "employees")}
      ${kpi(t("k.saudi"), r.saudi, "", "green")}
      ${kpi(t("k.ratio"), pct(r.pct), st.saudization_target ? `${t("k.target")}: ${st.saudization_target}%` : "", "blue", "saudization")}
      ${kpi(t("k.nonsaudi"), r.non_saudi, "")}
      ${kpi(t("k.labor"), labor.length, `${new Set(labor.map((e) => e.company).filter(Boolean)).size} ${t("k.companies")}`, "", "labor")}
      ${kpi(t("k.workforce"), active.length, "")}
      ${kpi(t("k.expired"), cnt("expired"), "", "red", "documents/expired")}
      ${kpi(t("k.near"), cnt("near"), `${t("set.iqama")} ${st.iqama} • ${t("set.contracts")} ${st.contracts} • ${t("set.ajeer")} ${st.ajeer ?? 45} • ${t("set.docs")} ${st.docs}`, "orange", "documents/near")}
      ${kpi(t("k.nodate"), cnt("none"), "", "", "documents/none")}
      ${kpi(t("k.openjobs"), openJobs.reduce((s, j) => s + (Number(j.openings) || 1), 0), `${activeApps.length} ${t("k.applicants")}`, "", "recruitment")}
      ${kpi(t("k.tasks"), D.tasks.filter((x) => x.status === "open").length, "", "", "tasks")}
      ${need !== null ? kpi(t("k.needed"), need, `${t("k.target")} ${st.saudization_target}%`, need ? "orange" : "green", "saudization") : ""}
    </div>
    ${todoCard(docSt)}
    <div class="grid g3">
      <div class="card"><h3>${esc(t("c.saud"))}</h3><div class="chart" id="chSaud"></div></div>
      <div class="card"><h3>${esc(t("c.docs"))}</h3><div class="chart" id="chDocs"></div></div>
      <div class="card"><h3>${esc(t("c.nat"))}</h3><div class="chart" id="chNat"></div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("c.dept"))}</h3><div class="chart" id="chDept" style="height:360px"></div></div>
      ${urgentCard(alerts.filter((a) => groupOf(a.employee) === "staff"), `${t("urgent")} — ${t("u.staff")}`, "staff")}
    </div>
    <div class="grid g2">
      ${urgentCard(alerts.filter((a) => groupOf(a.employee) === "labor"), `${t("urgent")} — ${t("u.labor")}`, "labor")}
      <div class="card"><h3>${esc(t("c.company"))}</h3><div class="chart" id="chComp"></div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("c.funnel"))}</h3><div class="chart" id="chFunnel"></div></div>
    </div>
    <div id="dashAtt"></div>
    <div id="dashLv"></div>
    <div id="dashTo"></div>`;

  $$("[data-go]").forEach((el) => el.addEventListener("click", () => {
    const [p, s, kind] = el.dataset.go.split("/");
    if (s) for (const id of ["docs_staff", "docs_labor"]) tableState[id] = { ...(tableState[id] || { q: "", f: {}, sort: null }), chip: s === "all" ? "" : t("st." + s) };
    if (kind) tableState.docsKind = kind;
    location.hash = p;
  }));
  $$("[data-emp]").forEach((el) => el.addEventListener("click", () => openProfile(+el.dataset.emp)));
  $$("[data-todo]").forEach((el) => el.addEventListener("click", () => {
    const [p, s] = el.dataset.todo.split("/");
    if (p === "documents") for (const id of ["docs_staff", "docs_labor"]) tableState[id] = { ...(tableState[id] || { q: "", f: {}, sort: null }), chip: t("st." + s) };
    if (p === "reports") tableState.report = s;
    if (p === "tasks") tableState.tasksTab = "list";
    if (location.hash === "#" + p) route(); else location.hash = p;
  }));
  $("#aiIns")?.addEventListener("click", () => aiPanel($("#aiOut"), "insights", t("ai.insights")));

  const pal = palette();
  const label = { color: isDark() ? "#e8e9f3" : "#191a2c" };
  chart($("#chSaud"), {
    color: [pal[3], pal[1]],
    tooltip: { trigger: "item" },
    legend: { bottom: 0, textStyle: label },
    series: [{ type: "pie", radius: ["55%", "78%"], center: ["50%", "45%"], label: { show: true, position: "center", formatter: () => pct(r.pct), fontSize: 26, fontWeight: 800, color: label.color },
      data: [{ name: t("k.saudi"), value: r.saudi }, { name: t("k.nonsaudi"), value: r.non_saudi }] }],
  });
  const types = Object.keys(DOC_TYPES).filter((k) => docSt.some((x) => x.d.doc_type === k));
  const series = ["expired", "near", "ok", "pending", "none"].map((s, i) => ({
    name: t("st." + s), type: "bar", stack: "a", barMaxWidth: 26,
    itemStyle: { color: ["#c4372a", "#e8892a", "#1d8048", "#7f8fb5", "#9aa0b4"][i] },
    data: types.map((k) => docSt.filter((x) => x.d.doc_type === k && x.s.status === s).length),
  }));
  chart($("#chDocs"), { tooltip: { trigger: "axis" }, legend: { bottom: 0, textStyle: label }, grid: { top: 10, left: 8, right: 8, bottom: 40, containLabel: true },
    xAxis: { type: "category", data: types.map(docLabel), axisLabel: { interval: 0, rotate: 30, color: label.color } }, yAxis: { type: "value", axisLabel: label }, series });
  const nat = groupRatio(staff, "nationality");
  const topNat = nat.slice(0, 7);
  const restNat = nat.slice(7).reduce((s, g) => s + g.total, 0);
  chart($("#chNat"), { color: pal, tooltip: { trigger: "item" }, legend: { type: "scroll", bottom: 0, textStyle: label },
    series: [{ type: "pie", radius: "68%", center: ["50%", "44%"], label: { show: false }, data: [...topNat.map((g) => ({ name: g.key, value: g.total })), ...(restNat ? [{ name: L() === "en" ? "Other" : "أخرى", value: restNat }] : [])] }] });
  const dept = groupRatio(staff, "department").slice(0, 14).reverse();
  chart($("#chDept"), { tooltip: { trigger: "axis" }, legend: { bottom: 0, textStyle: label }, grid: { top: 10, left: 8, right: 16, bottom: 36, containLabel: true },
    xAxis: { type: "value", axisLabel: label }, yAxis: { type: "category", data: dept.map((g) => g.key), axisLabel: label },
    series: [{ name: t("k.saudi"), type: "bar", stack: "s", itemStyle: { color: pal[3] }, data: dept.map((g) => g.saudi) },
      { name: t("k.nonsaudi"), type: "bar", stack: "s", itemStyle: { color: pal[1] }, data: dept.map((g) => g.non_saudi) }] });
  const comp = groupRatio(labor, "company");
  chart($("#chComp"), { color: [pal[2]], tooltip: { trigger: "axis" }, grid: { top: 10, left: 8, right: 8, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: comp.map((g) => g.key), axisLabel: label }, yAxis: { type: "value", axisLabel: label }, series: [{ type: "bar", barMaxWidth: 40, data: comp.map((g) => g.total) }] });
  const stages = ["new", "screening", "interview", "offer", "hired"];
  chart($("#chFunnel"), { color: pal, tooltip: { trigger: "item" },
    series: [{ type: "funnel", left: "10%", width: "80%", sort: "none", minSize: "20%", label: { position: "inside", color: "#fff", fontWeight: 700 }, data: stages.map((s) => ({ name: t("stage." + s), value: D.applicants.filter((a) => a.stage === s).length })) }] });
  renderAttendance($("#dashAtt"));
  renderLeaves($("#dashLv"));
  renderTurnover($("#dashTo"));
};

// Everything that still needs someone, in one list; each line opens the page where it gets done.
function todoCard(docSt) {
  const live = docSt.filter((x) => EMP.get(x.d.employee_id)?.status !== "left");
  const n = (s) => live.filter((x) => x.s.status === s).length;
  const aprOf = (id) => (D.appraisals || []).filter((a) => a.employee_id === id);
  const contracts = live.filter((x) => x.d.doc_type === "contract" && ["near", "expired"].includes(x.s.status)
    && !renewalReady(x.d, aprOf(x.d.employee_id), D.attachments || []) && !leavingReason(x.d, aprOf(x.d.employee_id))).length;
  const waiting = (D.appraisals || []).filter((a) => a.status === "manager" || a.status === "employee").length;
  const quality = qualityChecks().reduce((s, [, list]) => s + list.length, 0);
  const asOf = (D.attendance || []).map((a) => String(a.as_of || "").slice(0, 10)).sort().pop();
  const stale = !asOf || (Date.now() - Date.parse(asOf + "T00:00:00Z")) / 864e5 > 7;
  const items = [
    ["📌", t("td.tasks"), D.tasks.filter((x) => x.status === "open").length, "tasks"],
    ["⛔", t("td.expired"), n("expired"), "documents/expired"],
    ["⏰", t("td.near"), n("near"), "documents/near"],
    ["❓", t("td.nodate"), n("none"), "documents/none"],
    ["📝", t("td.contracts"), contracts, "appraisals"],
    ["✍️", t("td.sign"), waiting, "appraisals"],
    ["🩺", t("td.quality"), quality, "reports/quality"],
    ...(canEdit() && stale ? [["🗓️", asOf ? t("td.att").replace("{d}", "\u2066" + fmtDate(asOf) + "\u2069") : t("td.att0"), "", "import"]] : []),
  ].filter((x) => x[2] === "" || x[2] > 0);
  return `<div class="card todo-card"><h3>📋 ${esc(t("td.title"))}</h3>${items.length
    ? `<ul>${items.map(([i, l, c, go]) => `<li class="click" data-todo="${go}"><span>${i} ${esc(l)}</span>${c === "" ? "" : `<b class="num">${c}</b>`}</li>`).join("")}</ul>`
    : `<p class="muted">✔ ${esc(t("td.none"))}</p>`}</div>`;
}

// ================= dashboard: attendance (OASYS) and joiners / leavers =================
const sectionHead = (title, sub, right = "") =>
  `<div class="dash-sec"><div><h2>${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ""}</div>${right ? `<div class="dash-sec-r">${right}</div>` : ""}</div>`;
const dkpi = (l, v, h, cls = "") => `<div class="card kpi ${cls}"><div class="l">${esc(l)}</div><div class="v num">${v}</div><div class="h">${esc(h || "")}</div></div>`;
const deptLabel = (d) => (L() === "en" ? deptIn(d, true) || d : d) || "—";
const codeLabel = (k) => ATT_CODES[k]?.[L() === "en" ? "en" : "ar"] || k;
const monthName = (ym, long = false) => {
  const [y, m] = String(ym).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString(L() === "en" ? "en-GB" : "ar-u-ca-gregory-nu-latn", { month: long ? "long" : "short", year: "numeric", timeZone: "UTC" });
};
// Re-drawing one section: drop its old chart instances first.
function freshCharts(box) {
  $$(".chart", box).forEach((el) => window.echarts?.getInstanceByDom(el)?.dispose());
  charts = charts.filter((c) => !c.isDisposed());
}
const chartText = () => ({ color: isDark() ? "#e8e9f3" : "#191a2c" });
const ABS_COLORS = { X: "#c4372a", SL: "#e8892a", UL: "#7f8fb5" };

function renderAttendance(box) {
  if (!box) return;
  freshCharts(box);
  const all = D.attendance || [];
  if (!all.length) {
    box.innerHTML = `${sectionHead(t("at.title"))}<div class="card empty-state"><div class="big">🗓️</div><p>${esc(t("at.none.d"))}</p>${canEdit() ? `<a class="btn" href="#import">⬆ ${esc(t("p.import"))}</a>` : ""}</div>`;
    return;
  }
  const periods = [...new Set(all.map((a) => a.period))].sort();
  const per = periods.includes(tableState.attPeriod) ? tableState.attPeriod : periods[periods.length - 1];
  const rows = all.filter((a) => a.period === per);
  const c = (a, k) => Number(a.counts?.[k]) || 0;
  const sum = (k, list = rows) => list.reduce((s, a) => s + c(a, k), 0);
  const who = (k) => t("at.who").replace("{n}", rows.filter((a) => c(a, k)).length);
  const byDept = {};
  for (const a of rows) {
    const d = (byDept[a.department || "—"] ||= { X: 0, SL: 0, UL: 0 });
    for (const k of ["X", "SL", "UL"]) d[k] += c(a, k);
  }
  const depts = Object.entries(byDept).filter(([, v]) => v.X + v.SL + v.UL).sort((a, b) => b[1].X + b[1].SL + b[1].UL - (a[1].X + a[1].SL + a[1].UL));
  const topDept = [...depts].sort((a, b) => b[1].X - a[1].X)[0];
  const top = rows.filter((a) => c(a, "X") || c(a, "SL") || c(a, "UL"))
    .sort((a, b) => c(b, "X") - c(a, "X") || c(b, "SL") - c(a, "SL") || c(b, "UL") - c(a, "UL"));
  const r0 = rows[0];
  const sel = periods.length > 1
    ? `<select class="input" id="attPer">${periods.map((p) => `<option value="${esc(p)}" ${p === per ? "selected" : ""}>${esc(monthName(p, true))}</option>`).join("")}</select>` : "";
  const codes = ["X", "SL", "UL", "AL"];
  box.innerHTML = `${sectionHead(t("at.title"), t("at.sub").replace("{f}", fmtDate(r0.period_from)).replace("{t}", fmtDate(r0.period_to)).replace("{a}", fmtDate(r0.as_of)), sel)}
    <div class="grid kpis">
      ${dkpi(t("at.absent"), sum("X"), who("X"), "red")}
      ${dkpi(t("at.sick"), sum("SL"), who("SL"), "orange")}
      ${dkpi(t("at.unpaid"), sum("UL"), who("UL"))}
      ${dkpi(t("at.annual"), sum("AL"), who("AL"), "blue")}
      ${dkpi(t("at.topdept"), topDept && topDept[1].X ? `<span class="kpi-txt">${esc(deptLabel(topDept[0]))}</span>` : "—", topDept && topDept[1].X ? `${topDept[1].X} ${t("at.xdays")}` : "")}
      ${dkpi(t("at.staff"), rows.length, monthName(per, true))}
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("at.bydept"))}</h3><div class="chart" id="chAttDept" style="height:${Math.max(240, depts.length * 32 + 70)}px"></div></div>
      <div class="card"><h3>${esc(t("at.top"))} <span class="pill s-expired">${top.length}</span></h3>
        <div class="tbl compact" style="max-height:440px;overflow:auto"><table><thead><tr><th>${esc(f("name"))}</th>${codes.map((k) => `<th class="num">${esc(codeLabel(k))}</th>`).join("")}</tr></thead>
        <tbody>${top.map((a) => {
          const e = EMP.get(a.employee_id);
          return `<tr${e ? ` class="click" data-emp="${e.id}"` : ""}><td>${esc(e ? empName(e) : a.name)}${e ? "" : ` <small class="muted">(${esc(t("at.unlinked"))})</small>`}<br><small class="muted">${esc(deptLabel(a.department))}</small></td>${codes.map((k) => `<td class="num${k === "X" && c(a, k) ? " att-x" : ""}">${c(a, k) || ""}</td>`).join("")}</tr>`;
        }).join("") || `<tr><td colspan="5" class="empty">✓</td></tr>`}</tbody></table></div></div>
    </div>
    ${periods.length > 1 ? `<div class="grid g2"><div class="card"><h3>${esc(t("at.trend"))}</h3><div class="chart" id="chAttTrend"></div></div></div>` : ""}`;

  $("#attPer", box)?.addEventListener("change", (ev) => { tableState.attPeriod = ev.target.value; renderAttendance(box); renderLeaves($("#dashLv")); });
  $$("[data-emp]", box).forEach((el) => el.addEventListener("click", () => openProfile(+el.dataset.emp)));
  const label = chartText();
  const dd = [...depts].reverse();
  chart($("#chAttDept", box), { tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, legend: { bottom: 0, textStyle: label }, grid: { top: 10, left: 8, right: 16, bottom: 36, containLabel: true },
    xAxis: { type: "value", minInterval: 1, axisLabel: label }, yAxis: { type: "category", data: dd.map(([d]) => deptLabel(d)), axisLabel: label },
    series: ["X", "SL", "UL"].map((k) => ({ name: codeLabel(k), type: "bar", stack: "a", barMaxWidth: 22, itemStyle: { color: ABS_COLORS[k] }, data: dd.map(([, v]) => v[k]) })) });
  if (periods.length > 1) chart($("#chAttTrend", box), { tooltip: { trigger: "axis" }, legend: { bottom: 0, textStyle: label }, grid: { top: 16, left: 8, right: 16, bottom: 36, containLabel: true },
    xAxis: { type: "category", data: periods.map((p) => monthName(p)), axisLabel: label }, yAxis: { type: "value", minInterval: 1, axisLabel: label },
    series: ["X", "SL", "UL"].map((k) => ({ name: codeLabel(k), type: "line", smooth: true, itemStyle: { color: ABS_COLORS[k] }, data: periods.map((p) => sum(k, all.filter((a) => a.period === p))) })) });
}

// Leave from the same attendance report: spells (from – to) per person, including leave already booked
// after the as-of date. A report uploaded before the day codes were kept shows day counts only.
const LV_TABS = { all: null, AL: ["AL"], SL: ["SL"], UL: ["UL"], other: ["EL", "DL", "BT"] };
// a date inside Arabic text keeps its own order (dd-mm-yyyy)
const ltrDate = (d) => "\u2066" + fmtDate(d) + "\u2069";
function renderLeaves(box) {
  if (!box) return;
  const all = D.attendance || [];
  if (!all.length) { box.innerHTML = ""; return; }
  const periods = [...new Set(all.map((a) => a.period))].sort();
  const per = periods.includes(tableState.attPeriod) ? tableState.attPeriod : periods[periods.length - 1];
  const rows = all.filter((a) => a.period === per);
  const r0 = rows[0];
  const today = new Date().toISOString().slice(0, 10);
  const hasDays = rows.some((a) => a.days && Object.keys(a.days).length);
  const tab = tableState.lvTab in LV_TABS ? tableState.lvTab : "all";
  const inTab = (code) => !LV_TABS[tab] || LV_TABS[tab].includes(code);
  const who = (a) => EMP.get(a.employee_id);
  const nameCell = (a) => { const e = who(a); return `${esc(e ? empName(e) : a.name)}${e ? "" : ` <small class="muted">(${esc(t("at.unlinked"))})</small>`}<br><small class="muted">${esc(deptLabel(a.department))}</small>`; };
  const rowAttr = (a) => (who(a) ? ` class="click" data-emp="${who(a).id}"` : "");
  const tabs = `<div class="tabs dash-tabs" id="lvTabs">${Object.keys(LV_TABS).map((k) => `<button class="${k === tab ? "on" : ""}" data-k="${k}">${esc(k === "all" ? t("vac.all") : k === "other" ? t("vac.othertab") : codeLabel(k))}</button>`).join("")}</div>`;
  const top = sectionHead(t("vac.title"), t("vac.sub").replace("{f}", ltrDate(r0.period_from)).replace("{t}", ltrDate(r0.period_to)).replace("{a}", ltrDate(r0.as_of)), tabs);
  let body;
  if (hasDays) {
    const spells = [];
    for (const a of rows) for (const sp of leaveSpells(a.days)) spells.push({ ...sp, ...spellState(sp, today), a });
    const people = (list) => new Set(list.map((x) => x.a.emp_no)).size;
    const of = (codes) => spells.filter((x) => codes.includes(x.code));
    const dayKpi = (label, codes, cls = "") => { const l = of(codes); return dkpi(label, l.reduce((n, x) => n + x.days, 0), t("vac.ppl").replace("{n}", people(l)), cls); };
    const now = spells.filter((x) => x.state === "current"), next = spells.filter((x) => x.state === "upcoming");
    const rank = { current: 0, upcoming: 1, ended: 2 };
    const shown = spells.filter((x) => inTab(x.code)).sort((x, y) => rank[x.state] - rank[y.state]
      || (x.state === "current" ? x.to.localeCompare(y.to) : x.state === "upcoming" ? x.from.localeCompare(y.from) : y.from.localeCompare(x.from)));
    const stPill = (x) => x.state === "current" ? `<span class="pill s-ok">🟢 ${esc(t("vac.cur"))} — ${esc(t("vac.back"))} ${esc(ltrDate(x.back))}</span>`
      : x.state === "upcoming" ? `<span class="pill s-near">🔵 ${esc(t("vac.up"))}</span>` : `<span class="pill">${esc(t("vac.end"))}</span>`;
    body = `<div class="grid kpis">
        ${dkpi(t("vac.now"), people(now), [...new Set(now.map((x) => codeLabel(x.code)))].join(" • "), "green")}
        ${dkpi(t("vac.next"), people(next), next.length ? `${t("vac.from")} ${ltrDate(next.map((x) => x.from).sort()[0])}` : "", "blue")}
        ${dayKpi(t("vac.annual"), ["AL"])}
        ${dayKpi(t("vac.sick"), ["SL"], "orange")}
        ${dayKpi(t("vac.unpaid"), ["UL"])}
        ${dayKpi(t("vac.other"), ["EL", "DL", "BT"])}
      </div>
      <div class="card"><h3>${esc(t("vac.list"))} <span class="pill">${shown.length}</span></h3>
        <div class="tbl compact" style="max-height:520px;overflow:auto"><table><thead><tr><th>${esc(f("name"))}</th><th>${esc(t("vac.type"))}</th><th class="num">${esc(t("vac.from"))}</th><th class="num">${esc(t("vac.to"))}</th><th class="num">${esc(t("vac.ndays"))}</th><th>${esc(t("vac.state"))}</th></tr></thead>
        <tbody>${shown.map((x) => `<tr${rowAttr(x.a)}${x.state === "ended" ? ' style="opacity:.75"' : ""}><td>${nameCell(x.a)}</td><td>${lvPill(x.code)}</td><td class="num">${esc(fmtDate(x.from))}</td><td class="num">${esc(fmtDate(x.to))}</td><td class="num">${x.days}</td><td>${stPill(x)}</td></tr>`).join("")
          || `<tr><td colspan="6" class="empty">${esc(t("vac.none"))}</td></tr>`}</tbody></table></div></div>`;
  } else {
    // Counts only: the report was uploaded before the day codes were kept.
    const codes = ["AL", "SL", "UL", "EL", "DL", "BT"].filter(inTab);
    const c = (a, k) => Number(a.counts?.[k]) || 0;
    const tot = (a) => codes.reduce((n, k) => n + c(a, k), 0);
    const list = rows.filter((a) => tot(a)).sort((x, y) => tot(y) - tot(x));
    body = `<div class="card note-card">ℹ️ ${esc(t("vac.redo"))}</div>
      <div class="card"><h3>${esc(t("vac.list"))} <span class="pill">${list.length}</span></h3>
        <div class="tbl compact" style="max-height:520px;overflow:auto"><table><thead><tr><th>${esc(f("name"))}</th>${codes.map((k) => `<th class="num">${esc(codeLabel(k))}</th>`).join("")}</tr></thead>
        <tbody>${list.map((a) => `<tr${rowAttr(a)}><td>${nameCell(a)}</td>${codes.map((k) => `<td class="num">${c(a, k) || ""}</td>`).join("")}</tr>`).join("")
          || `<tr><td colspan="${codes.length + 1}" class="empty">${esc(t("vac.none"))}</td></tr>`}</tbody></table></div></div>`;
  }
  box.innerHTML = top + body + `<div class="lv-more no-print"><a class="btn ghost" href="#leaves">📊 ${esc(t("lvp.more"))}</a></div>`;
  $$("#lvTabs button", box).forEach((b) => b.addEventListener("click", () => { tableState.lvTab = b.dataset.k; renderLeaves(box); }));
  $$("[data-emp]", box).forEach((el) => el.addEventListener("click", () => openProfile(+el.dataset.emp)));
}

// ================= leaves page =================
// Leave analysis from the attendance report: which department, which type, which days and who.
// Every number follows the filters on top (type, department); the department charts and table always
// show all departments so they can be compared, with the chosen one highlighted.
const LV_GROUPS = ["AL", "SL", "UL", "other"];
const lvGroup = (code) => (["AL", "SL", "UL"].includes(code) ? code : "other");
// validated categorical steps for the light and dark surfaces: blue, orange, violet, aqua
const LV_SERIES = { light: { AL: "#257de0", SL: "#f47230", UL: "#6a4ce2", other: "#00b894" }, dark: { AL: "#338ced", SL: "#e76624", UL: "#9887ef", other: "#00a888" } };
const lvColor = (code) => LV_SERIES[isDark() ? "dark" : "light"][lvGroup(code)];
const lvGroupLabel = (g) => (g === "other" ? t("vac.othertab") : codeLabel(g));
const lvPill = (code) => `<span class="lv-pill"><i style="background:${lvColor(code)}"></i>${esc(codeLabel(code))}</span>`;
const localToday = () => new Date().toLocaleDateString("en-CA");
const dayList = (from, to) => { const out = []; for (let d = from; d && to && d <= to && out.length < 62; d = nextIso(d)) out.push(d); return out; };
const nextIso = (d) => new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10);
const ddmm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const surfaceColor = () => getComputedStyle(document.body).getPropertyValue("--surface").trim() || (isDark() ? "#171a2e" : "#ffffff");

function leaveData() {
  const all = D.attendance || [];
  const periods = [...new Set(all.map((a) => a.period))].sort();
  const per = periods.includes(tableState.attPeriod) ? tableState.attPeriod : periods[periods.length - 1];
  const rows = all.filter((a) => a.period === per);
  const today = localToday();
  const hasDays = rows.some((a) => a.days && Object.keys(a.days).length);
  const r0 = rows[0] || {};
  const dates = dayList(r0.period_from, r0.period_to);
  const people = rows.map((a) => {
    const e = EMP.get(a.employee_id);
    const sp = hasDays ? leaveSpells(a.days).map((s) => ({ ...s, ...spellState(s, today), a })) : [];
    const byCode = {};
    if (hasDays) for (const s of sp) byCode[s.code] = (byCode[s.code] || 0) + s.days;
    else for (const k of LEAVE_CODES) if (Number(a.counts?.[k])) byCode[k] = Number(a.counts[k]);
    return { a, e, name: e ? empName(e) : a.name, dept: a.department || "—", sp, byCode };
  });
  return { periods, per, people, today, hasDays, dates, r0 };
}

// People on leave today (latest report), for the menu badge.
function onLeaveToday() {
  const all = D.attendance || [];
  if (!all.length) return 0;
  const per = [...new Set(all.map((a) => a.period))].sort().pop();
  const today = localToday();
  return all.filter((a) => a.period === per && LEAVE_CODES.includes(String(a.days?.[today] || "").toUpperCase())).length;
}

PAGES.leaves = () => {
  const view = $("#view");
  const LD = leaveData();
  if (!LD.people.length) {
    view.innerHTML = `${head(t("p.leaves"), t("lvp.desc"))}<div class="card empty-state"><div class="big">🌴</div><p>${esc(t("lvp.none.d"))}</p>${canEdit() ? `<a class="btn" href="#import">⬆ ${esc(t("p.import"))}</a>` : ""}</div>`;
    return;
  }
  const { periods, per, people, today, hasDays, dates, r0 } = LD;
  const tab = LV_GROUPS.includes(tableState.lvTab) ? tableState.lvTab : "all";
  const groups = tab === "all" ? LV_GROUPS : [tab];
  const inTab = (code) => groups.includes(lvGroup(code));
  const depts = [...new Set(people.map((p) => p.dept))];
  const dept = depts.includes(tableState.lvDept) ? tableState.lvDept : "";
  const inDept = (p) => !dept || p.dept === dept;
  const daysOf = (p, g = null) => Object.entries(p.byCode).filter(([k]) => inTab(k) && (!g || lvGroup(k) === g)).reduce((n, [, v]) => n + v, 0);
  const nDays = dates.length || 30;
  const deptStats = depts.map((d) => {
    const ps = people.filter((p) => p.dept === d);
    const by = Object.fromEntries(LV_GROUPS.map((g) => [g, ps.reduce((n, p) => n + daysOf(p, g), 0)]));
    const total = groups.reduce((n, g) => n + by[g], 0);
    return {
      d, n: ps.length, by, total,
      ppl: ps.filter((p) => daysOf(p)).length,
      now: ps.filter((p) => p.sp.some((s) => s.state === "current" && inTab(s.code))).length,
      avg: ps.length ? total / ps.length : 0,
      rate: ps.length ? (total / (ps.length * nDays)) * 100 : 0,
    };
  }).sort((x, y) => y.total - x.total || y.rate - x.rate || x.d.localeCompare(y.d));
  const scope = people.filter(inDept);
  const spells = scope.flatMap((p) => p.sp.filter((s) => inTab(s.code)));
  const cur = spells.filter((s) => s.state === "current"), next = spells.filter((s) => s.state === "upcoming");
  const uniq = (list) => new Set(list.map((s) => s.a.emp_no)).size;
  const totalDays = scope.reduce((n, p) => n + daysOf(p), 0);
  const withLeave = scope.filter((p) => daysOf(p)).length;
  const rate = scope.length ? (totalDays / (scope.length * nDays)) * 100 : NaN;
  const topD = deptStats.find((x) => x.total);
  const longest = [...spells].sort((x, y) => y.days - x.days)[0];
  const avgLen = spells.length ? spells.reduce((n, s) => n + s.days, 0) / spells.length : NaN;
  const nm = (p) => (p ? (p.e ? empName(p.e) : p.a.name) : "");

  const tabs = `<div class="tabs no-print" id="lvpTabs">${["all", ...LV_GROUPS].map((k) => `<button class="${k === tab ? "on" : ""}" data-k="${k}">${k === "all" ? esc(t("vac.all")) : `<i class="lv-dot" style="background:${lvColor(k)}"></i>${esc(lvGroupLabel(k))}`}</button>`).join("")}</div>`;
  const perSel = periods.length > 1 ? `<select class="input" id="lvpPer">${periods.map((p) => `<option value="${esc(p)}" ${p === per ? "selected" : ""}>${esc(monthName(p, true))}</option>`).join("")}</select>` : "";
  const deptSel = `<select class="input" id="lvpDept"><option value="">${esc(t("lvp.alldepts"))}</option>${[...depts].sort((a, b) => deptLabel(a).localeCompare(deptLabel(b))).map((d) => `<option value="${esc(d)}" ${d === dept ? "selected" : ""}>${esc(deptLabel(d))}</option>`).join("")}</select>`;
  const filtersOn = tab !== "all" || dept;
  const sub = t("vac.sub").replace("{f}", ltrDate(r0.period_from)).replace("{t}", ltrDate(r0.period_to)).replace("{a}", ltrDate(r0.as_of));
  const k = (l, v, h, cls = "") => dkpi(l, v, h, cls);
  const dash = "—";

  view.innerHTML = `${head(t("p.leaves"), sub, `<button class="btn ghost" id="lvpXls">⬇ ${esc(t("lvp.export"))}</button>`)}
    ${tabs}
    <div class="toolbar no-print">${perSel}${deptSel}<input class="input" id="lvpQ" placeholder="${esc(t("lvp.search"))}" value="${esc(tableState.lvQ || "")}">
      ${filtersOn ? `<button class="btn ghost" id="lvpClear">✕ ${esc(t("lvp.clear"))}</button>` : ""}</div>
    ${hasDays ? "" : `<div class="card note-card">ℹ️ ${esc(t("vac.redo"))}</div>`}
    <div class="grid kpis lv-kpis">
      ${k(t("vac.now"), hasDays ? uniq(cur) : dash, hasDays ? t("lvp.now.h").replace("{p}", pct((uniq(cur) / (scope.length || 1)) * 100)) : "", "green")}
      ${k(t("vac.next"), hasDays ? uniq(next) : dash, next.length ? `${t("vac.from")} ${ltrDate(next.map((s) => s.from).sort()[0])}` : "", "blue")}
      ${k(t("lvp.total"), fmtNum(totalDays), t("lvp.total.h").replace("{n}", withLeave).replace("{s}", hasDays ? spells.length : dash))}
      ${k(t("lvp.top"), topD ? `<span class="kpi-txt">${esc(deptLabel(topD.d))}</span>` : dash, topD ? t("lvp.top.h").replace("{d}", topD.total).replace("{n}", topD.ppl) : "", "orange")}
      ${k(t("lvp.rate"), pct(rate), t("lvp.rate.h").replace("{a}", fmtNum(withLeave ? totalDays / withLeave : 0, 1)))}
      ${k(t("lvp.avglen"), hasDays && spells.length ? `${fmtNum(avgLen, 1)} <small>${esc(t("lvp.day"))}</small>` : dash, longest ? t("lvp.longest").replace("{n}", nm(people.find((p) => p.a === longest.a))).replace("{d}", longest.days) : "")}
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("lvp.bydept"))}</h3><p class="muted lv-hint">${esc(t("lvp.bydept.h"))}</p><div class="chart" id="chLvDept"></div></div>
      <div class="card"><h3>${esc(t("lvp.deptrate"))}</h3><p class="muted lv-hint">${esc(t("lvp.deptrate.h").replace("{n}", nDays))}</p><div class="chart" id="chLvRate"></div></div>
    </div>
    ${hasDays ? `<div class="card lv-sec"><h3>${esc(t("lvp.daily"))}</h3><p class="muted lv-hint">${esc(t("lvp.daily.h"))}</p><div class="chart" id="chLvDaily"></div></div>` : ""}
    <div class="card lv-sec"><h3>${esc(t("lvp.depts"))}</h3>
      <div class="tbl compact"><table class="lv-dt"><thead><tr><th>${esc(t("lvp.dept"))}</th><th class="num">${esc(t("lvp.staff"))}</th>${hasDays ? `<th class="num">${esc(t("lvp.ontoday"))}</th>` : ""}
        ${groups.map((g) => `<th class="num"><i class="lv-dot" style="background:${lvColor(g)}"></i>${esc(lvGroupLabel(g))}</th>`).join("")}
        <th class="lv-sumh">${esc(t("lvp.sum"))}</th><th class="num">${esc(t("lvp.per"))}</th><th class="num">${esc(t("lvp.pct"))}</th></tr></thead>
      <tbody>${deptStats.map((x) => `<tr class="click${x.d === dept ? " on" : ""}" data-dept="${esc(x.d)}"><td>${esc(deptLabel(x.d))}</td><td class="num">${x.n}</td>${hasDays ? `<td class="num">${x.now || ""}</td>` : ""}
        ${groups.map((g) => `<td class="num">${x.by[g] || ""}</td>`).join("")}
        <td><div class="lv-bar"><span class="trk"><span style="width:${topD ? Math.round((x.total / topD.total) * 100) : 0}%"></span></span><b>${x.total || ""}</b></div></td>
        <td class="num">${x.total ? fmtNum(x.avg, 1) : ""}</td><td class="num">${x.total ? pct(x.rate) : ""}</td></tr>`).join("")}</tbody>
      <tfoot><tr><th>${esc(t("total"))}</th><th class="num">${people.length}</th>${hasDays ? `<th class="num">${deptStats.reduce((n, x) => n + x.now, 0)}</th>` : ""}
        ${groups.map((g) => `<th class="num">${deptStats.reduce((n, x) => n + x.by[g], 0)}</th>`).join("")}
        <th>${deptStats.reduce((n, x) => n + x.total, 0)}</th><th class="num">${fmtNum(deptStats.reduce((n, x) => n + x.total, 0) / (people.length || 1), 1)}</th>
        <th class="num">${pct((deptStats.reduce((n, x) => n + x.total, 0) / ((people.length || 1) * nDays)) * 100)}</th></tr></tfoot></table></div></div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("lvp.mix"))}${dept ? ` — ${esc(deptLabel(dept))}` : ""}</h3><p class="muted lv-hint">${esc(t("lvp.mix.h"))}</p><div class="chart" id="chLvMix"></div></div>
      <div class="card"><h3>${esc(t("lvp.topemp"))}</h3><p class="muted lv-hint">${esc(t("lvp.topemp.h"))}</p><div id="lvpTop"></div></div>
    </div>
    ${hasDays ? `<div class="card lv-sec"><h3>${esc(t("lvp.cal"))} <span class="pill" id="lvpCalN"></span></h3>
      <div class="lv-legend">${groups.map((g) => `<span><i class="lv-dot" style="background:${lvColor(g)}"></i>${esc(lvGroupLabel(g))}</span>`).join("")}<span><i class="lv-dot lv-today-dot"></i>${esc(t("lvp.today"))}</span><span class="muted">${esc(t("lvp.cal.h"))}</span></div>
      <div class="lv-cal-wrap" id="lvpCal"></div></div>` : ""}
    ${hasDays ? `<div class="card lv-sec"><div class="lv-cardh"><h3>${esc(t("vac.list"))} <span class="pill" id="lvpListN"></span></h3>
        <select class="input no-print" id="lvpState"><option value="">${esc(t("lvp.st.all"))}</option>${["current", "upcoming", "ended"].map((s) => `<option value="${s}" ${tableState.lvState === s ? "selected" : ""}>${esc(t(s === "current" ? "vac.cur" : s === "upcoming" ? "vac.up" : "vac.end"))}</option>`).join("")}</select></div>
        <div id="lvpList"></div></div>` : ""}`;

  // ---- name lists (search re-draws only these, so the box keeps focus) ----
  const lists = () => {
    const q = (tableState.lvQ || "").trim().toLowerCase();
    const match = (p) => !q || [p.name, p.a.name, p.a.emp_no, p.e?.name_en, p.e?.name_ar].some((v) => String(v || "").toLowerCase().includes(q));
    const rowAttr = (p) => (p.e ? ` class="click" data-emp="${p.e.id}"` : "");
    const nameCell = (p) => `${esc(nm(p))}${p.e ? "" : ` <small class="muted">(${esc(t("at.unlinked"))})</small>`}<br><small class="muted">${esc(deptLabel(p.dept))}</small>`;
    const shown = scope.filter(match);
    // top people
    const top = shown.filter((p) => daysOf(p)).sort((x, y) => daysOf(y) - daysOf(x) || nm(x).localeCompare(nm(y))).slice(0, 15);
    // top people: one bar each, split by type, on a shared scale
    const maxTop = top.length ? daysOf(top[0]) : 1;
    $("#lvpTop").innerHTML = top.length ? `<div class="lv-top">${top.map((p, i) => `<div class="lv-top-r${p.e ? " click" : ""}"${p.e ? ` data-emp="${p.e.id}"` : ""}>
        <span class="lv-top-i">${i + 1}</span><span class="lv-top-n">${esc(nm(p))}<small class="muted">${esc(deptLabel(p.dept))}</small></span>
        <span class="lv-top-b">${groups.filter((g) => daysOf(p, g)).map((g) => `<i style="width:${(daysOf(p, g) / maxTop) * 100}%;background:${lvColor(g)}" title="${esc(`${lvGroupLabel(g)}: ${daysOf(p, g)} ${t("lvp.day")}`)}"></i>`).join("")}</span>
        <b class="lv-top-v">${daysOf(p)}</b></div>`).join("")}</div>` : `<div class="empty">${esc(t("vac.none"))}</div>`;
    if (hasDays) {
      // calendar: one row per person, one cell per day of the period
      const calP = shown.filter((p) => p.sp.some((s) => inTab(s.code)));
      const rank = (p) => { const s = p.sp.filter((x) => inTab(x.code)); return s.some((x) => x.state === "current") ? 0 : s.some((x) => x.state === "upcoming") ? 1 : 2; };
      const first = (p) => p.sp.filter((x) => inTab(x.code)).map((x) => x.from).sort()[0] || "";
      calP.sort((x, y) => rank(x) - rank(y) || first(x).localeCompare(first(y)));
      const months = new Set();
      $("#lvpCalN").textContent = calP.length;
      $("#lvpCal").innerHTML = calP.length ? `<table class="lv-cal"><thead><tr><th class="lv-nm">${esc(f("name"))}</th>${dates.map((d) => {
          const m = d.slice(0, 7), lab = !months.has(m) ? (months.add(m), monthName(m)) : "";
          return `<th class="${d === today ? "today" : ""}${lab ? " mstart" : ""}" title="${esc(fmtDate(d))}">${lab ? `<span class="lv-m">${esc(lab)}</span>` : ""}<span class="d">${+d.slice(8, 10)}</span></th>`;
        }).join("")}<th class="num">${esc(t("lvp.day"))}</th></tr></thead>
        <tbody>${calP.map((p) => `<tr${rowAttr(p)}><td class="lv-nm">${nameCell(p)}</td>${dates.map((d) => {
          const c = String(p.a.days?.[d] || "").toUpperCase();
          const on = LEAVE_CODES.includes(c) && inTab(c);
          return `<td class="${d === today ? "today" : ""}${on ? " on" : c === "DO" ? " do" : ""}"${on ? ` style="background:${lvColor(c)}" title="${esc(`${nm(p)} — ${codeLabel(c)} — ${fmtDate(d)}`)}"` : ""}></td>`;
        }).join("")}<td class="num"><b>${daysOf(p)}</b></td></tr>`).join("")}</tbody></table>` : `<div class="empty">${esc(t("vac.none"))}</div>`;
      // a narrow screen opens the calendar on today
      const wrap = $("#lvpCal"), th = $("#lvpCal th.today");
      if (th && wrap.scrollWidth > wrap.clientWidth) wrap.scrollLeft += th.getBoundingClientRect().left - wrap.getBoundingClientRect().left - wrap.clientWidth / 2;
      // spells
      const stF = ["current", "upcoming", "ended"].includes(tableState.lvState) ? tableState.lvState : "";
      const ord = { current: 0, upcoming: 1, ended: 2 };
      const ls = shown.flatMap((p) => p.sp.filter((s) => inTab(s.code) && (!stF || s.state === stF)).map((s) => ({ ...s, p })))
        .sort((x, y) => ord[x.state] - ord[y.state] || (x.state === "current" ? x.to.localeCompare(y.to) : x.state === "upcoming" ? x.from.localeCompare(y.from) : y.from.localeCompare(x.from)));
      const stPill = (x) => x.state === "current" ? `<span class="pill s-ok">🟢 ${esc(t("vac.cur"))} — ${esc(t("vac.back"))} ${esc(ltrDate(x.back))}</span>`
        : x.state === "upcoming" ? `<span class="pill s-near">🔵 ${esc(t("vac.up"))}</span>` : `<span class="pill">${esc(t("vac.end"))}</span>`;
      $("#lvpListN").textContent = ls.length;
      $("#lvpList").innerHTML = `<div class="tbl compact" style="max-height:460px;overflow:auto"><table><thead><tr><th>${esc(f("name"))}</th><th>${esc(t("vac.type"))}</th><th class="num">${esc(t("vac.from"))}</th><th class="num">${esc(t("vac.to"))}</th><th class="num">${esc(t("vac.ndays"))}</th><th>${esc(t("vac.state"))}</th></tr></thead>
        <tbody>${ls.map((x) => `<tr${rowAttr(x.p)}${x.state === "ended" ? ' style="opacity:.75"' : ""}><td>${nameCell(x.p)}</td><td>${lvPill(x.code)}</td><td class="num">${esc(fmtDate(x.from))}</td><td class="num">${esc(fmtDate(x.to))}</td><td class="num">${x.days}</td><td>${stPill(x)}</td></tr>`).join("")
          || `<tr><td colspan="6" class="empty">${esc(t("vac.none"))}</td></tr>`}</tbody></table></div>`;
    }
    $$("#lvpTop [data-emp], #lvpCal [data-emp], #lvpList [data-emp]").forEach((el) => el.addEventListener("click", () => openProfile(+el.dataset.emp)));
  };
  lists();

  // ---- filters ----
  $$("#lvpTabs button").forEach((b) => b.addEventListener("click", () => { tableState.lvTab = b.dataset.k; route(); }));
  $("#lvpPer")?.addEventListener("change", (ev) => { tableState.attPeriod = ev.target.value; route(); });
  $("#lvpDept").addEventListener("change", (ev) => { tableState.lvDept = ev.target.value; route(); });
  $("#lvpClear")?.addEventListener("click", () => { tableState.lvTab = "all"; tableState.lvDept = ""; route(); });
  let qT;
  $("#lvpQ").addEventListener("input", (ev) => { clearTimeout(qT); qT = setTimeout(() => { tableState.lvQ = ev.target.value; lists(); }, 150); });
  $("#lvpState")?.addEventListener("change", (ev) => { tableState.lvState = ev.target.value; lists(); });
  $$(".lv-dt [data-dept]").forEach((el) => el.addEventListener("click", () => { tableState.lvDept = el.dataset.dept === dept ? "" : el.dataset.dept; route(); }));
  $("#lvpXls").addEventListener("click", () => {
    if (!window.XLSX) return toast("Excel library is still loading", true);
    const wb = XLSX.utils.book_new();
    const add = (name, aoa) => { const ws = XLSX.utils.aoa_to_sheet(aoa); if (L() === "ar") ws["!views"] = [{ RTL: true }]; XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 30)); };
    add(t("lvp.depts"), [[t("lvp.dept"), t("lvp.staff"), ...(hasDays ? [t("lvp.ontoday")] : []), ...groups.map(lvGroupLabel), t("lvp.sum"), t("lvp.per"), t("lvp.pct")],
      ...deptStats.map((x) => [deptLabel(x.d), x.n, ...(hasDays ? [x.now] : []), ...groups.map((g) => x.by[g]), x.total, +x.avg.toFixed(1), +x.rate.toFixed(1)])]);
    if (hasDays) add(t("vac.list"), [[f("name"), t("lvp.empno"), t("lvp.dept"), t("vac.type"), t("vac.from"), t("vac.to"), t("vac.ndays"), t("vac.state")],
      ...scope.flatMap((p) => p.sp.filter((s) => inTab(s.code)).map((s) => [nm(p), p.a.emp_no, deptLabel(p.dept), codeLabel(s.code), fmtDate(s.from), fmtDate(s.to), s.days, t(s.state === "current" ? "vac.cur" : s.state === "upcoming" ? "vac.up" : "vac.end")]))]);
    else add(t("lvp.topemp"), [[f("name"), t("lvp.empno"), t("lvp.dept"), ...groups.map(lvGroupLabel), t("lvp.sum")],
      ...scope.filter((p) => daysOf(p)).map((p) => [nm(p), p.a.emp_no, deptLabel(p.dept), ...groups.map((g) => daysOf(p, g)), daysOf(p)])]);
    XLSX.writeFile(wb, `${t("p.leaves")}-${per}.xlsx`);
  });

  // ---- charts ----
  const label = chartText();
  const muted = { color: isDark() ? "#9a9db5" : "#6a6d82" };
  const gap = surfaceColor();
  const dim = (d) => (dept && d !== dept ? 0.35 : 1);
  const dd = deptStats.filter((x) => x.total).reverse();
  const deptH = (n) => Math.max(220, n * 30 + 70);
  $("#chLvDept").style.height = deptH(dd.length) + "px";
  $("#chLvRate").style.height = deptH(dd.length) + "px";
  const cDept = chart($("#chLvDept"), {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => {
      const x = dd[ps[0].dataIndex];
      return `<b>${esc(deptLabel(x.d))}</b><br>${groups.filter((g) => x.by[g]).map((g) => `<i class="lv-dot" style="background:${lvColor(g)}"></i>${esc(lvGroupLabel(g))}: ${x.by[g]} ${esc(t("lvp.day"))}`).join("<br>")}
        <br><b>${esc(t("lvp.sum"))}: ${x.total} ${esc(t("lvp.day"))}</b> • ${esc(t("lvp.pplN").replace("{n}", x.ppl))} / ${x.n}`;
    } },
    legend: groups.length > 1 ? { bottom: 0, textStyle: label, icon: "roundRect" } : undefined,
    grid: { top: 10, left: 8, right: 34, bottom: groups.length > 1 ? 34 : 8, containLabel: true },
    xAxis: { type: "value", minInterval: 1, axisLabel: muted, splitLine: { lineStyle: { opacity: 0.35 } } },
    yAxis: { type: "category", data: dd.map((x) => deptLabel(x.d)), axisLabel: { ...label, fontWeight: 600 }, axisTick: { show: false } },
    series: groups.map((g, i) => ({
      name: lvGroupLabel(g), type: "bar", stack: "d", barMaxWidth: 20,
      itemStyle: { color: lvColor(g), borderColor: gap, borderWidth: 1 },
      data: dd.map((x) => ({ value: x.by[g], itemStyle: { opacity: dim(x.d) } })),
      label: i === groups.length - 1 ? { show: true, position: "right", color: label.color, fontWeight: 700, formatter: (p) => dd[p.dataIndex].total } : undefined,
    })),
  });
  cDept?.on("click", (p) => { const x = dd[p.dataIndex]; if (x) { tableState.lvDept = x.d === dept ? "" : x.d; route(); } });

  const rr = deptStats.filter((x) => x.total).sort((a, b) => a.rate - b.rate);
  const cRate = chart($("#chLvRate"), {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => {
      const x = rr[ps[0].dataIndex];
      return `<b>${esc(deptLabel(x.d))}</b><br>${esc(t("lvp.pct"))}: ${pct(x.rate)}<br>${x.total} ${esc(t("lvp.day"))} ÷ (${x.n} × ${nDays})<br>${esc(t("lvp.per"))}: ${fmtNum(x.avg, 1)} ${esc(t("lvp.day"))}`;
    } },
    grid: { top: 10, left: 8, right: 52, bottom: 8, containLabel: true },
    xAxis: { type: "value", axisLabel: { ...muted, formatter: (v) => v + "%" }, splitLine: { lineStyle: { opacity: 0.35 } } },
    yAxis: { type: "category", data: rr.map((x) => deptLabel(x.d)), axisLabel: { ...label, fontWeight: 600 }, axisTick: { show: false } },
    series: [{ type: "bar", barMaxWidth: 18, itemStyle: { color: isDark() ? "#9ea3ff" : "#23234f", borderRadius: [0, 4, 4, 0] },
      data: rr.map((x) => ({ value: +x.rate.toFixed(2), itemStyle: { opacity: dim(x.d) } })),
      label: { show: true, position: "right", color: label.color, fontWeight: 700, formatter: (p) => pct(p.value) } }],
  });
  cRate?.on("click", (p) => { const x = rr[p.dataIndex]; if (x) { tableState.lvDept = x.d === dept ? "" : x.d; route(); } });

  if (hasDays) {
    const onDay = (d, g) => scope.filter((p) => { const c = String(p.a.days?.[d] || "").toUpperCase(); return LEAVE_CODES.includes(c) && inTab(c) && lvGroup(c) === g; });
    const asOf = String(r0.as_of || "").slice(0, 10);
    const ti = dates.indexOf(today);
    const fi = dates.findIndex((d) => d > asOf);
    chart($("#chLvDaily"), {
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => {
        const d = dates[ps[0].dataIndex];
        const who = groups.flatMap((g) => onDay(d, g).map((p) => ({ p, g })));
        return `<b>${esc(fmtDate(d))}</b> — ${esc(t("lvp.pplN").replace("{n}", who.length))}<br>${who.slice(0, 12).map((w) => `<i class="lv-dot" style="background:${lvColor(w.g)}"></i>${esc(nm(w.p))}`).join("<br>")}${who.length > 12 ? `<br>+${who.length - 12}` : ""}`;
      } },
      legend: groups.length > 1 ? { bottom: 0, textStyle: label, icon: "roundRect" } : undefined,
      grid: { top: 28, left: 8, right: 8, bottom: groups.length > 1 ? 34 : 8, containLabel: true },
      xAxis: { type: "category", data: dates.map(ddmm), axisLabel: { ...muted, hideOverlap: true }, axisTick: { show: false } },
      yAxis: { type: "value", minInterval: 1, axisLabel: muted, splitLine: { lineStyle: { opacity: 0.35 } } },
      series: groups.map((g, i) => ({
        name: lvGroupLabel(g), type: "bar", stack: "t", barMaxWidth: 16, barCategoryGap: "25%",
        itemStyle: { color: lvColor(g), borderColor: gap, borderWidth: 1 },
        data: dates.map((d) => onDay(d, g).length),
        ...(i === 0 ? {
          markLine: ti >= 0 ? { symbol: "none", silent: true, lineStyle: { color: label.color, type: "dashed", width: 1.5 }, label: { formatter: t("lvp.today"), color: label.color, position: "end" }, data: [{ xAxis: ti }] } : undefined,
          markArea: fi >= 0 ? { silent: true, itemStyle: { color: isDark() ? "rgba(255,255,255,.05)" : "rgba(35,35,79,.05)" }, label: { show: true, position: "insideTop", color: muted.color, formatter: t("lvp.booked") }, data: [[{ xAxis: fi }, { xAxis: dates.length - 1 }]] } : undefined,
        } : {}),
      })),
    });
  }

  const mixDays = (g) => scope.reduce((n, p) => n + Object.entries(p.byCode).filter(([c]) => lvGroup(c) === g).reduce((s, [, v]) => s + v, 0), 0);
  const mix = LV_GROUPS.map((g) => ({ g, v: mixDays(g) })).filter((x) => x.v);
  const mixTotal = mix.reduce((n, x) => n + x.v, 0);
  const cMix = chart($("#chLvMix"), {
    tooltip: { trigger: "item", formatter: (p) => `${esc(p.name)}: ${p.value} ${esc(t("lvp.day"))} (${p.percent}%)` },
    legend: { bottom: 0, textStyle: label, icon: "roundRect" },
    series: [{ type: "pie", radius: ["50%", "72%"], center: ["50%", "45%"], avoidLabelOverlap: true,
      itemStyle: { borderColor: gap, borderWidth: 2, borderRadius: 4 },
      label: { show: true, color: label.color, formatter: (p) => `${p.value} ${t("lvp.day")}\n${Math.round(p.percent)}%` },
      data: mix.map((x) => ({ name: lvGroupLabel(x.g), value: x.v, g: x.g, itemStyle: { color: lvColor(x.g), opacity: tab === "all" || tab === x.g ? 1 : 0.35 } })) }],
    graphic: [{ type: "text", left: "center", top: "39%", style: { text: `${mixTotal}\n${t("lvp.day")}`, fill: label.color, fontSize: 20, fontWeight: 800, textAlign: "center", lineHeight: 24, fontFamily: getComputedStyle(document.body).fontFamily } }],
  });
  cMix?.on("click", (p) => { const g = p.data?.g; if (g) { tableState.lvTab = tab === g ? "all" : g; route(); } });
};

// Joiners come from the joining date (current staff, and people who have since left); leavers from the
// leaving history. Anyone still working is never counted as gone (they came back, or are in a notice period).
function turnoverData(kind) {
  const today = new Date().toISOString().slice(0, 10);
  const fits = (k) => kind === "all" || (kind === "labor" ? k === "labor" : k === "staff");
  const active = D.employees.filter((e) => e.status !== "left");
  const cur = new Map(active.map((e) => [String(e.id_no), e]));
  const working = (l) => { const e = cur.get(String(l.id_no)); return !!e && !(e.join_date && e.join_date > l.last_day); };
  const lv = (D.leavers || []).filter((l) => fits(l.kind) && l.last_day);
  const pos = (x) => x.position || x.company || "";
  const exits = lv.filter((l) => l.last_day <= today && !working(l))
    .map((l) => ({ io: "out", name: l.name, dept: l.department || "—", pos: pos(l), date: l.last_day, reason: l.reason }));
  const upcoming = lv.filter((l) => l.last_day > today)
    .map((l) => ({ name: l.name, dept: l.department || "—", pos: pos(l), date: l.last_day, reason: l.reason, emp: cur.get(String(l.id_no))?.id }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const joins = [
    ...active.filter((e) => fits(e.kind) && e.join_date)
      .map((e) => ({ io: "in", name: empName(e), dept: deptAr(e.department) || "—", pos: e.kind === "labor" ? e.company || e.job_title || "" : e.job_title || "", date: e.join_date, emp: e.id })),
    ...lv.filter((l) => l.join_date && l.last_day <= today && !working(l))
      .map((l) => ({ io: "in", name: l.name, dept: l.department || "—", pos: pos(l), date: l.join_date })),
  ].filter((j) => j.date >= "2024-01-01" && j.date <= today);
  const head = active.filter((e) => fits(e.kind));
  return { today, exits, joins, upcoming, head };
}

function renderTurnover(box) {
  if (!box) return;
  freshCharts(box);
  const kind = ["staff", "labor", "all"].includes(tableState.toKind) ? tableState.toKind : "staff";
  const { today, exits, joins, upcoming, head } = turnoverData(kind);
  const months = [];
  const now = new Date();
  for (let i = 11; i >= 0; i--) months.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  const from = months[0] + "-01", thisM = today.slice(0, 7);
  const ex12 = exits.filter((x) => x.date >= from), jn12 = joins.filter((x) => x.date >= from);
  const inM = (list, m) => list.filter((x) => x.date.slice(0, 7) === m);
  const countBy = (list, key) => Object.entries(list.reduce((o, x) => ((o[key(x)] = (o[key(x)] || 0) + 1), o), {})).sort((a, b) => b[1] - a[1]);
  const exD = countBy(ex12, (x) => x.dept);
  const reasonOf = (x) => (x.reason ? (L() === "en" ? x.reason : reasonAr(x.reason)) : t("to.noreason"));
  const reasons = countBy(ex12, reasonOf);
  const avg = (head.length + (head.length - jn12.length + ex12.length)) / 2;
  const rate = avg > 0 ? (ex12.length / avg) * 100 : NaN;
  // Departments: joined / left in 12 months, headcount now, turnover.
  const deptNow = countBy(head, (e) => deptAr(e.department) || "—");
  const names = [...new Set([...deptNow.map(([d]) => d), ...exD.map(([d]) => d), ...countBy(jn12, (x) => x.dept).map(([d]) => d)])];
  const deptRows = names.map((d) => {
    const n = deptNow.find(([k]) => k === d)?.[1] || 0, j = jn12.filter((x) => x.dept === d).length, o = ex12.filter((x) => x.dept === d).length;
    const a = (n + (n - j + o)) / 2;
    return { d, n, j, o, r: a > 0 ? (o / a) * 100 : NaN };
  }).sort((a, b) => b.o - a.o || b.j - a.j || b.n - a.n);
  const sel = months.includes(tableState.toMonth) ? tableState.toMonth : thisM;
  const tabs = `<div class="tabs dash-tabs" id="toTabs">${["staff", "labor", "all"].map((k) => `<button class="${k === kind ? "on" : ""}" data-k="${k}">${esc(t("to." + k))}</button>`).join("")}</div>`;
  const empty = !(D.leavers || []).length ? `<div class="card note-card">ℹ️ ${esc(t("to.none.d"))}</div>` : "";
  box.innerHTML = `${sectionHead(t("to.title"), t("to.sub"), tabs)}${empty}
    <div class="grid kpis">
      ${dkpi(t("to.in.m"), inM(joins, thisM).length, monthName(thisM, true), "green")}
      ${dkpi(t("to.out.m"), inM(exits, thisM).length, monthName(thisM, true), "red")}
      ${dkpi(t("to.in12"), jn12.length, `${monthName(months[0])} – ${monthName(thisM)}`)}
      ${dkpi(t("to.out12"), ex12.length, `${monthName(months[0])} – ${monthName(thisM)}`)}
      ${dkpi(t("to.topdept"), exD.length ? `<span class="kpi-txt">${esc(deptLabel(exD[0][0]))}</span>` : "—", exD.length ? t("to.topdept.h").replace("{n}", exD[0][1]) : "", "orange")}
      ${dkpi(t("to.rate"), pct(rate), t("to.rate.h").replace("{n}", fmtNum(avg, 1)), "blue")}
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("to.monthly"))}</h3><div class="chart" id="chToMonth"></div></div>
      <div class="card"><h3>${esc(t("to.bydept"))}</h3><div class="chart" id="chToDept" style="height:${Math.max(240, Math.min(exD.length, 14) * 30 + 60)}px"></div></div>
    </div>
    <div class="grid g2">
      <div class="card" id="toList"></div>
      <div class="card"><h3>${esc(t("to.reasons"))}</h3><div class="chart" id="chToWhy"></div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("to.depts"))}</h3>
        <div class="tbl compact" style="max-height:420px;overflow:auto"><table><thead><tr><th>${esc(t("to.dept"))}</th><th class="num">${esc(t("to.in"))}</th><th class="num">${esc(t("to.out"))}</th><th class="num">${esc(t("to.now"))}</th><th class="num">${esc(t("to.turn"))}</th></tr></thead>
        <tbody>${deptRows.map((r) => `<tr><td>${esc(deptLabel(r.d))}</td><td class="num io-in">${r.j || ""}</td><td class="num io-out">${r.o || ""}</td><td class="num">${r.n}</td><td class="num">${isFinite(r.r) && r.o ? pct(r.r) : ""}</td></tr>`).join("")}</tbody>
        <tfoot><tr><th>${esc(t("total"))}</th><th class="num">${jn12.length}</th><th class="num">${ex12.length}</th><th class="num">${head.length}</th><th class="num">${pct(rate)}</th></tr></tfoot></table></div></div>
      <div class="card" id="toUp"><h3>${esc(t("to.upcoming"))} <span class="pill s-near">${upcoming.length}</span></h3>
        <div class="tbl compact" style="max-height:420px;overflow:auto"><table><thead><tr><th>${esc(f("name"))}</th><th>${esc(t("to.date"))}</th><th>${esc(t("to.reason"))}</th></tr></thead>
        <tbody>${upcoming.map((u) => `<tr${u.emp ? ` class="click" data-emp="${u.emp}"` : ""}><td>${esc(u.name)}<br><small class="muted">${esc(deptLabel(u.dept))}</small></td><td class="num">${esc(fmtDate(u.date))}</td><td>${esc(reasonOf(u))}</td></tr>`).join("") || `<tr><td colspan="3" class="empty">✓</td></tr>`}</tbody></table></div></div>
    </div>`;

  const list = (m) => {
    const rows = [...inM(joins, m), ...inM(exits, m)].sort((a, b) => a.date.localeCompare(b.date));
    $("#toList", box).innerHTML = `<h3>${esc(t("to.list").replace("{m}", monthName(m, true)))} <span><span class="pill s-ok">${inM(joins, m).length} ${esc(t("to.in"))}</span> <span class="pill s-expired">${inM(exits, m).length} ${esc(t("to.out"))}</span></span></h3>
      <div class="tbl compact" style="max-height:420px;overflow:auto"><table><thead><tr><th></th><th>${esc(f("name"))}</th><th>${esc(t("to.pos"))}</th><th>${esc(t("to.date"))}</th><th>${esc(t("to.reason"))}</th></tr></thead>
      <tbody>${rows.map((x) => `<tr${x.emp ? ` class="click" data-emp="${x.emp}"` : ""}><td><span class="pill ${x.io === "in" ? "s-ok" : "s-expired"}">${esc(t(x.io === "in" ? "to.joined" : "to.left"))}</span></td><td>${esc(x.name)}<br><small class="muted">${esc(deptLabel(x.dept))}</small></td><td>${esc(x.pos)}</td><td class="num">${esc(fmtDate(x.date))}</td><td>${x.io === "out" ? esc(reasonOf(x)) : ""}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">${esc(t("to.nomonth"))}</td></tr>`}</tbody></table></div>`;
    $$("[data-emp]", $("#toList", box)).forEach((el) => el.addEventListener("click", () => openProfile(+el.dataset.emp)));
  };
  list(sel);
  $$("#toTabs button", box).forEach((b) => b.addEventListener("click", () => { tableState.toKind = b.dataset.k; renderTurnover(box); }));
  $$("#toUp [data-emp]", box).forEach((el) => el.addEventListener("click", () => openProfile(+el.dataset.emp)));

  const label = chartText();
  const mc = chart($("#chToMonth", box), { tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, legend: { bottom: 0, textStyle: label }, grid: { top: 16, left: 8, right: 8, bottom: 36, containLabel: true },
    xAxis: { type: "category", data: months.map((m) => monthName(m)), axisLabel: { ...label, interval: 0, rotate: 35 }, triggerEvent: true },
    yAxis: { type: "value", minInterval: 1, axisLabel: label },
    series: [
      { name: t("to.in"), type: "bar", barMaxWidth: 18, itemStyle: { color: "#1d8048" }, label: { show: true, position: "top", color: label.color, fontSize: 10, formatter: (p) => p.value || "" }, data: months.map((m) => inM(joins, m).length) },
      { name: t("to.out"), type: "bar", barMaxWidth: 18, itemStyle: { color: "#c4372a" }, label: { show: true, position: "top", color: label.color, fontSize: 10, formatter: (p) => p.value || "" }, data: months.map((m) => inM(exits, m).length) },
    ] });
  mc?.on("click", (p) => {
    const i = p.componentType === "xAxis" ? months.map((m) => monthName(m)).indexOf(p.value) : p.dataIndex;
    if (i >= 0) { tableState.toMonth = months[i]; list(months[i]); $("#toList", box).scrollIntoView({ behavior: "smooth", block: "nearest" }); }
  });
  const top = exD.slice(0, 14).reverse();
  chart($("#chToDept", box), { tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, grid: { top: 10, left: 8, right: 24, bottom: 10, containLabel: true },
    xAxis: { type: "value", minInterval: 1, axisLabel: label }, yAxis: { type: "category", data: top.map(([d]) => deptLabel(d)), axisLabel: label },
    series: [{ name: t("to.out"), type: "bar", barMaxWidth: 20, itemStyle: { color: "#c4372a" }, label: { show: true, position: "right", color: label.color }, data: top.map(([, n]) => n) }] });
  const pal = palette();
  chart($("#chToWhy", box), { color: pal, tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)" }, legend: { type: "scroll", bottom: 0, textStyle: label },
    series: [{ type: "pie", radius: ["38%", "68%"], center: ["50%", "44%"], label: { show: false }, data: reasons.slice(0, 9).map(([name, value]) => ({ name, value }))
      .concat(reasons.length > 9 ? [{ name: L() === "en" ? "Other" : "أخرى", value: reasons.slice(9).reduce((s, [, n]) => s + n, 0) }] : []) }] });
}

// Expired / soon-to-expire documents for one group (permanent staff or labor).
function urgentCard(list, title, kind) {
  const expired = list.filter((a) => a.days < 0).length;
  return `<div class="card"><h3 class="click" data-go="documents/all/${kind}">${esc(title)} <span class="pill s-expired">${expired} ${esc(t("st.expired"))}</span> <span class="pill s-near">${list.length - expired} ${esc(t("st.near"))}</span></h3>
    <div class="tbl compact" style="max-height:360px;overflow:auto"><table><thead><tr><th>${esc(f("name"))}</th><th>${esc(t("doc.type"))}</th><th>${esc(t("doc.expiry"))}</th><th class="num">${esc(t("doc.days"))}</th></tr></thead>
    <tbody>${list.slice(0, 60).map((a) => `<tr class="click" data-emp="${a.employee.id}"><td>${esc(empName(a.employee))}${movedTag(a.employee)}<br><small class="muted">${esc(kind === "staff" ? a.employee.department || "" : a.employee.company || "")}</small></td><td>${esc(docLabel(a.doc.doc_type))}</td><td class="num">${esc(fmtDate(a.expiry))}</td><td class="num">${daysCell(a.days)}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">✓</td></tr>`}</tbody></table></div></div>`;
}

// ================= AI helpers =================
// Tiny Markdown renderer for AI answers: headings, bold, bullets, paragraphs and tables.
// Emits no raw newlines, so it renders the same inside pre-wrap bubbles and in print.
function md(s) {
  const inline = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l) => /^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?\|?\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
  const lines = String(s ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [], items = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.join("<br>")}</p>`);
    if (items.length) out.push(`<ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul>`);
    para = []; items = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if (isRow(l) && isSep(lines[i + 1] || "")) {
      flush();
      const head = cells(l);
      const rows = [];
      for (i += 2; i < lines.length && isRow(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      out.push(`<div class="md-tbl"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, j) => `<td>${r[j] ?? ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    } else if ((m = l.match(/^\s*#{1,6}\s+(.*)$/))) { flush(); out.push(`<h3>${inline(m[1])}</h3>`); }
    else if ((m = l.match(/^\s*[-*•]\s+(.*)$/))) { if (para.length) flush(); items.push(inline(m[1])); }
    else if (!l.trim()) flush();
    else { if (items.length) flush(); para.push(inline(l.trim())); }
  }
  flush();
  return out.join("");
}

async function aiPanel(box, mode, title, extra = {}) {
  if (!FEATURES.ai) return toast(t("ai.off"), true);
  box.innerHTML = `<div class="card" style="margin-bottom:16px"><h3>✦ ${esc(title)}</h3><div class="ai-box muted"><span class="dots">${esc(t("ai.thinking"))}</span></div></div>`;
  try {
    const out = await api("/api/ai", { method: "POST", body: { mode, lang: L(), ...extra } });
    $(".ai-box", box).classList.remove("muted");
    $(".ai-box", box).innerHTML = md(out.text || "");
    return out;
  } catch (e) {
    $(".ai-box", box).innerHTML = `<span class="d-exp">${esc(e.message)}</span>`;
  }
}

// ================= EMPLOYEES / LABOR =================
const rowActions = {
  k: "act", label: "", noExport: true, get: () => "",
  render: (e) => `<span class="row-acts"><button class="btn ghost sm" data-prof="${e.id}">${esc(t("actions.view"))}</button>${canEdit() ? `<button class="btn ghost sm" data-edit="${e.id}">${esc(t("edit"))}</button>` : ""}</span>`,
};
function bindRowActions(root) {
  $$("[data-prof]", root).forEach((b) => b.addEventListener("click", () => openProfile(+b.dataset.prof)));
  $$("[data-edit]", root).forEach((b) => b.addEventListener("click", () => { const e = EMP.get(+b.dataset.edit); openForm("employees", e, { form: e.kind }); }));
}

function peoplePage(kind, group = kind) {
  const rows = D.employees.filter((e) => groupOf(e) === group);
  // Every document's status per employee, most urgent first — so the column can say WHICH document.
  const RANK = { expired: 3, near: 2, none: 1, ok: 0, used: 0 };
  const docsBy = new Map();
  for (const d of D.documents) {
    const s = docStatus(d, settings());
    if (!RANK[s.status]) continue;
    (docsBy.get(d.employee_id) || docsBy.set(d.employee_id, []).get(d.employee_id)).push({ d, s, rank: RANK[s.status] });
  }
  for (const list of docsBy.values()) list.sort((a, b) => b.rank - a.rank || (a.s.days ?? 0) - (b.s.days ?? 0));
  const issues = (e) => docsBy.get(e.id) || [];
  const worst = (e) => issues(e)[0]?.s.status || "ok";
  const chipKey = (e) => ({ expired: "pp.chip.expired", near: "pp.chip.near", none: "pp.chip.none" }[worst(e)] || "pp.chip.ok");
  const issueText = ({ d, s }) => s.status === "none"
    ? t("pp.nodate").replace("{d}", docLabel(d.doc_type))
    : `${docLabel(d.doc_type)} ${t(s.status === "expired" ? "pp.expired" : "pp.near")} ${fmtDate(s.expiry)}`;
  const docCell = (e) => {
    const list = issues(e);
    if (!list.length) return `<span class="pill s-ok">✔ ${esc(t("pp.allok"))}</span>`;
    const first = list[0];
    const icon = { expired: "⛔", near: "⏳", none: "⚪" }[first.s.status];
    return `<button class="doc-issue s-${first.s.status}" data-docs="${e.id}" title="${esc(list.map(issueText).join("\n"))}">${icon} ${esc(issueText(first))}${list.length > 1 ? ` <b>+${list.length - 1}</b>` : ""}</button>`;
  };
  const cols = kind === "staff"
    ? [
      { k: "emp_no", label: f("emp_no"), num: true },
      { k: "name", label: f("name"), get: (e) => empName(e), render: (e) => `<b>${esc(empName(e))}</b>${movedTag(e)}<br><small class="muted">${esc(L() === "en" ? e.name_ar : e.name_en || "")}</small>` },
      { k: "docs", label: t("pp.docs"), get: (e) => issues(e).map(issueText).join(" • ") || t("pp.allok"), render: docCell, wrap: true },
      { k: "id_no", label: f("id_no"), num: true },
      { k: "nationality", label: f("nationality"), render: (e) => `${esc(e.nationality || "")}${isSaudi(e.nationality) ? ' <span class="pill s-ok">KSA</span>' : ""}` },
      { k: "department", label: f("department") },
      { k: "job_title", label: f("job_title") },
      { k: "join_date", label: f("join_date"), num: true },
      { k: "total_salary", label: f("total_salary"), num: true, render: (e) => fmtNum(e.total_salary) },
      { k: "status", label: f("status"), get: (e) => t("emp." + e.status), render: (e) => `<span class="pill ${e.status === "left" ? "s-none" : "s-info"}">${esc(t("emp." + e.status))}</span>` },
      rowActions,
    ]
    : [
      { k: "emp_no", label: f("emp_no"), num: true },
      { k: "name", label: f("name"), get: (e) => empName(e), render: (e) => `<b>${esc(empName(e))}</b>${movedTag(e)}` },
      { k: "docs", label: t("pp.docs"), get: (e) => issues(e).map(issueText).join(" • ") || t("pp.allok"), render: docCell, wrap: true },
      { k: "id_no", label: f("id_no"), num: true },
      { k: "company", label: f("company") },
      { k: "nationality", label: f("nationality") },
      { k: "department", label: f("department") },
      { k: "job_title", label: f("job_title") },
      { k: "basic_salary", label: f("basic_salary"), num: true, render: (e) => fmtNum(e.basic_salary) },
      { k: "status", label: f("status"), get: (e) => t("emp." + e.status), render: (e) => `<span class="pill ${e.status === "left" ? "s-none" : "s-info"}">${esc(t("emp." + e.status))}</span>` },
      rowActions,
    ];
  const title = t(kind === "staff" ? "p.employees" : "p.labor");
  $("#view").innerHTML = head(title, `${rows.filter((e) => e.status !== "left").length} ${t("emp.active")}`,
    `${canEdit() ? `<button class="btn" id="addEmp">+ ${esc(t("add"))}</button>` : ""}<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`) + `<div class="card" id="tb"></div><p class="muted small legend">${t("pp.legend")}</p>`;
  $("#addEmp")?.addEventListener("click", () => openForm("employees", null, { form: kind, preset: { kind, status: "active" }, title: `${t("add")} — ${title}` }));
  dataTable($("#tb"), {
    id: "people-" + group, rows, cols, exportName: title,
    filters: kind === "staff"
      ? [{ k: "department", label: t("filter.dept"), get: (e) => e.department }, { k: "nationality", label: t("filter.nat"), get: (e) => e.nationality }]
      : [{ k: "company", label: t("filter.company"), get: (e) => e.company }, { k: "nationality", label: t("filter.nat"), get: (e) => e.nationality }],
    chipGet: (e) => t(chipKey(e)),
    onRow: (e) => openProfile(e.id),
    afterDraw: (root) => {
      bindRowActions(root);
      $$("[data-docs]", root).forEach((b) => b.addEventListener("click", (ev) => { ev.stopPropagation(); openProfile(+b.dataset.docs, "docs"); }));
    },
    searchExtra: (e) => [e.name_ar, e.name_en, e.mobile, e.iqama_job].join(" "),
  });
}
PAGES.employees = () => peoplePage("staff");
PAGES.labor = () => peoplePage("labor");

function openProfile(id, tab) {
  const e = EMP.get(id);
  if (!e) return;
  const st = settings();
  const docs = [...(D.profileDocs || []), ...D.documents].filter((d) => d.employee_id === id).map((d) => ({ ...d, s: docStatus(d, st) }));
  const deps = D.dependents.filter((d) => d.employee_id === id);
  const ins = D.insurance.filter((x) => x.employee_id === id);
  const p = e.platform || {};
  const mvs = D.movements.filter((x) => x.employee_id === id);
  const fls = D.attachments.filter((x) => x.employee_id === id);
  const aprs = (D.appraisals || []).filter((a) => a.employee_id === id);
  const counts = { apr: aprs.length, docs: docs.length, files: fls.length, moves: mvs.length, deps: deps.length, ins: ins.length };
  const skip = new Set(["id", "kind", "platform", "created_at", "updated_at"]);
  const kv = Object.entries(e)
    .filter(([k, v]) => !skip.has(k) && v !== null && v !== "")
    .map(([k, v]) => `<div><span>${esc(f(k))}</span><b>${esc(k === "status" ? t("emp." + v) : typeof v === "number" || /salary/.test(k) ? fmtNum(v, 2) : fmtDate(v))}</b></div>`)
    .join("");
  const m = modal(`
    <header><div class="prof-h"><div><h3>${esc(empName(e))}</h3><small>${esc([e.job_title, e.department, e.company, e.id_no].filter(Boolean).join(" • "))}</small></div></div>
      <div style="display:flex;gap:6px">${canEdit() ? `<button class="btn sm" id="pEdit">${esc(t("edit"))}</button>` : ""}<button class="btn ghost sm" id="pPrint">${esc(t("print"))}</button><button class="x" data-close>×</button></div></header>
    <div class="body">
      <div class="print-head"><img src="/logo-navy.png" alt=""><div class="t"><b>${esc(empName(e))}</b>${esc(settings()[L() === "en" ? "hotel_name_en" : "hotel_name_ar"])} • ${esc(fmtDate(new Date().toISOString()))}</div></div>
      <div class="tabs no-print">${["info", "docs", "moves", "apr", "deps", "ins", "plat"].map((k, i) => `<button data-tab="${k}" class="${i ? "" : "on"}">${esc({ info: t("details"), docs: t("p.documents"), files: t("files"), moves: t("p.movements"), apr: t("p.appraisals"), deps: t("p.dependents"), ins: t("p.insurance"), plat: t("p.platforms") }[k])}${counts[k] ? ` (${counts[k]})` : ""}</button>`).join("")}</div>
      <div data-pane="info"><div class="kv">${kv}</div></div>
      <div data-pane="docs" class="hidden">
        ${canEdit() ? `<button class="btn sm no-print" id="pAddDoc" style="margin-bottom:10px">+ ${esc(t("doc.add"))}</button>` : ""}
        <div class="tbl compact"><table><thead><tr><th>${esc(t("doc.type"))}</th><th>${esc(t("doc.number"))}</th><th>${esc(t("doc.issue"))}</th><th>${esc(t("doc.expiry"))}</th><th class="num">${esc(t("doc.days"))}</th><th>${esc(t("doc.status"))}</th></tr></thead>
        <tbody>${docs.map((d) => `<tr class="click" data-doc="${d.id}"><td>${esc(docLabel(d.doc_type))}</td><td class="num">${esc(d.number || "")}</td><td class="num">${esc(fmtDate(d.issue_date))}</td><td class="num">${esc(fmtDate(d.s.expiry || d.expiry_date))}</td><td class="num">${profileOnly(d.doc_type) ? "" : daysCell(d.s.days)}</td><td>${profileOnly(d.doc_type) ? `<span class="pill s-expired">✈️ ${esc(docLabel(d.doc_type))}</span>` : docPill(d, d.s.status)}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table></div>
      </div>
      <div data-pane="moves" class="hidden">
        ${canEdit() ? `<button class="btn sm no-print" id="pAddMv" style="margin-bottom:10px">+ ${esc(t("mv.add"))}</button>` : ""}
        <div class="tbl compact"><table><thead><tr><th>${esc(f("move_date"))}</th><th>${esc(f("move_type"))}</th><th>${esc(f("from_value"))}</th><th>${esc(f("to_value"))}</th><th>${esc(f("notes"))}</th></tr></thead>
        <tbody>${mvs.map((x) => `<tr class="click" data-mv="${x.id}"><td class="num">${esc(fmtDate(x.move_date))}</td><td>${esc(t("mv." + x.move_type))}</td><td>${esc(x.from_value || "")}</td><td>${esc(x.to_value || "")}</td><td class="wrap">${esc(x.notes || "")}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table></div>
      </div>
      <div data-pane="apr" class="hidden">
        ${canEdit() && !laborOnly() ? `<button class="btn sm no-print" id="pAddApr" style="margin-bottom:10px">+ ${esc(t("apr.new"))}</button>` : ""}
        ${aprTable(aprs, false)}
      </div>
      <div data-pane="deps" class="hidden">
        ${canEdit() ? `<button class="btn sm no-print" id="pAddDep" style="margin-bottom:10px">+ ${esc(t("add"))}</button>` : ""}
        <div class="tbl compact"><table><thead><tr><th>${esc(f("name"))}</th><th>${esc(f("iqama_no"))}</th><th>${esc(f("relation"))}</th><th>${esc(f("passport_expiry"))}</th></tr></thead>
        <tbody>${deps.map((d) => `<tr class="click" data-dep="${d.id}"><td>${esc(d.name)}</td><td class="num">${esc(d.iqama_no || "")}</td><td>${esc(d.relation || "")}</td><td class="num">${esc(fmtDate(d.passport_expiry))}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table></div>
      </div>
      <div data-pane="ins" class="hidden">
        <div class="tbl compact"><table><thead><tr><th>${esc(f("member_name"))}</th><th>${esc(f("relation"))}</th><th>${esc(f("class"))}</th><th>${esc(f("member_no"))}</th></tr></thead>
        <tbody>${ins.map((x) => `<tr><td>${esc(x.member_name)}</td><td>${esc(x.relation || "")}</td><td>${esc(x.class || "")}</td><td class="num">${esc(x.member_no || "")}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table></div>
      </div>
      <div data-pane="plat" class="hidden"><div class="kv">${[["qiwa_staff", "قوى - موظفي المنشأة", "Qiwa establishment"], ["qiwa_contract", "قوى - عقد ساري", "Qiwa contract"], ["gosi", "التأمينات", "GOSI"], ["muqeem", "مقيم", "Muqeem"], ["work_permit", "رخصة العمل", "Work permit"], ["result", "النتيجة", "Result"], ["note", "الملاحظة", "Note"]]
        .map(([k, ar, en]) => `<div><span>${esc(L() === "en" ? en : ar)}</span><b>${markCell(p[k])}</b></div>`).join("")}</div></div>
    </div>`);
  $("#pAddApr", m.root)?.addEventListener("click", () => { m.close(); newAppraisal(id); });
  bindApr(m.root, () => m.close());
  $$("[data-tab]", m.root).forEach((b) => b.addEventListener("click", () => {
    $$("[data-tab]", m.root).forEach((x) => x.classList.toggle("on", x === b));
    $$("[data-pane]", m.root).forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== b.dataset.tab));
  }));
  $("#pPrint", m.root).addEventListener("click", () => printProfile(id));
  $("#pEdit", m.root)?.addEventListener("click", () => { m.close(); openForm("employees", e, { form: e.kind }); });
  $("#pAddDoc", m.root)?.addEventListener("click", () => { m.close(); openForm("documents", null, { preset: { employee_id: String(id) }, title: t("doc.add") }); });
  $("#pAddDep", m.root)?.addEventListener("click", () => { m.close(); openForm("dependents", null, { preset: { employee_id: String(id) } }); });
  $$("[data-doc]", m.root).forEach((tr) => tr.addEventListener("click", () => { m.close(); openForm("documents", [...D.documents, ...(D.profileDocs || [])].find((d) => d.id === +tr.dataset.doc)); }));
  $$("[data-dep]", m.root).forEach((tr) => tr.addEventListener("click", () => { m.close(); openForm("dependents", D.dependents.find((d) => d.id === +tr.dataset.dep)); }));
  $("#pAddMv", m.root)?.addEventListener("click", () => { m.close(); openForm("movements", null, { preset: { employee_id: String(id), move_date: new Date().toISOString().slice(0, 10) }, title: t("mv.add") }); });
  $$("[data-mv]", m.root).forEach((tr) => tr.addEventListener("click", () => { m.close(); openForm("movements", D.movements.find((x) => x.id === +tr.dataset.mv)); }));
  if (tab) $(`[data-tab="${tab}"]`, m.root)?.click();
}

function markCell(v) {
  if (v === "✔") return `<span class="mark-ok">✔</span>`;
  if (v === "✖") return `<span class="mark-no">✖</span>`;
  if (v === "؟") return `<span class="mark-q">؟</span>`;
  if (v === "مطابق") return `<span class="pill s-ok">${L() === "en" ? "Matched" : v}</span>`;
  if (v === "يحتاج مراجعة") return `<span class="pill s-near">${L() === "en" ? "Needs review" : v}</span>`;
  return esc(v ?? "");
}

// ================= DOCUMENTS =================
PAGES.documents = () => {
  const st = settings();
  const rows = D.documents
    .filter((d) => EMP.has(d.employee_id))
    .map((d) => ({ ...d, s: docStatus(d, st), e: EMP.get(d.employee_id) }));
  const kind = tableState.docsKind === "labor" || laborOnly() ? "labor" : "staff";
  const bad = (k) => rows.filter((r) => groupOf(r.e) === k && (r.s.status === "expired" || r.s.status === "near")).length;
  const tabs = laborOnly() ? ["labor"] : ["staff", "labor"];
  $("#view").innerHTML = head(t("p.documents"), `${t("set.iqama")} ${st.iqama} • ${t("set.contracts")} ${st.contracts} • ${t("set.docs")} ${st.docs} ${t("days")}`,
    `${!laborOnly() ? `<button class="btn ghost" id="resPlan">📋 ${esc(t("rp.btn"))}</button>` : ""}${canEdit() && !laborOnly() ? `<button class="btn ghost" id="renewNow">🔁 ${esc(t("rn.btn").replace("{n}", st.contract_renew_days ?? 75))}</button>` : ""}${canEdit() ? `<button class="btn" id="addDoc">+ ${esc(t("doc.add"))}</button>` : ""}<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`) +
    `<div class="tabs" id="docKind">${tabs.map((k) => `<button class="tab ${k === kind ? "on" : ""}" data-k="${k}">${esc(t(GROUP_LABEL[k]))} <span class="pill ${bad(k) ? "s-expired" : "s-ok"}">${bad(k)}</span></button>`).join("")}</div><div class="card" id="tb"></div>`;
  $("#addDoc")?.addEventListener("click", () => openForm("documents", null, { title: t("doc.add") }));
  $("#renewNow")?.addEventListener("click", renewContractsNow);
  $("#resPlan")?.addEventListener("click", residencyExcel);
  $$("#docKind [data-k]").forEach((b) => b.addEventListener("click", () => { tableState.docsKind = b.dataset.k; PAGES.documents(); }));
  dataTable($("#tb"), {
    id: "docs_" + kind, rows: rows.filter((r) => groupOf(r.e) === kind).sort((a, b) => (ST_ORDER[a.s.status] ?? 9) - (ST_ORDER[b.s.status] ?? 9) || (kind !== "staff" ? (a.doc_type === "ajeer" ? 0 : 1) - (b.doc_type === "ajeer" ? 0 : 1) : 0) || (a.s.days ?? 1e9) - (b.s.days ?? 1e9)), exportName: `${t("p.documents")} — ${t(GROUP_LABEL[kind])}`,
    cols: [
      { k: "owner", label: t("doc.owner"), get: (r) => empName(r.e), render: (r) => `<b>${esc(empName(r.e))}</b>${movedTag(r.e)}<br><small class="muted">${esc(r.e.id_no || "")}</small>` },
      { k: "where", label: kind !== "staff" ? f("company") : f("department"), get: (r) => (kind === "staff" ? r.e.department : r.e.company) },
      { k: "type", label: t("doc.type"), get: (r) => docLabel(r.doc_type) },
      { k: "number", label: t("doc.number"), num: true },
      { k: "expiry", label: t("doc.expiry"), num: true, get: (r) => r.s.expiry || r.expiry_date },
      { k: "days", label: t("doc.days"), num: true, get: (r) => r.s.days, render: (r) => (r.s.status === "used" ? "—" : daysCell(r.s.days)) },
      { k: "status", label: t("doc.status"), get: (r) => t("st." + r.s.status) + (r.s.status === "pending" && pendingNote(r) ? ` — ${pendingNote(r)}` : ""), render: (r) => docPill(r, r.s.status) + (r.doc_type === "contract" && (r.s.status === "near" || r.s.status === "expired") ? (renewalReady(r, (D.appraisals || []).filter((a) => a.employee_id === r.employee_id), D.attachments || []) ? ` <span class="pill s-ok" title="${esc(t("rn.ready.t"))}">📝 ${esc(t("rn.ready"))}</span>` : leavingReason(r) ? "" : ` <span class="pill s-near">⚠️ ${esc(t("rn.noform"))}</span>`) : "") },
      { k: "act", label: "", noExport: true, get: () => "", render: (r) => canEdit() ? `<span class="row-acts">${!r.s.expiry || r.s.status === "expired" || r.s.status === "pending" ? `<button class="btn ${r.s.status === "pending" ? "" : "ghost"} sm" data-pend="${r.id}" title="${esc(t("pd.t"))}">📨 ${esc(t(r.s.status === "pending" ? "pd.off" : "pd.on"))}</button>` : ""}<button class="btn ghost sm" data-renew="${r.id}">${esc(t("doc.renew"))}</button>${r.doc_type === "contract" ? `<button class="btn ${r.details?.no_renew ? "danger" : "ghost"} sm" data-leave="${r.id}" title="${esc(t("rn.leave.t"))}">🚪 ${esc(r.details?.no_renew ? t("rn.leaving") : t("rn.leave"))}</button>` : ""}</span>` : "" },
    ],
    filters: [{ k: "type", label: t("filter.type"), get: (r) => docLabel(r.doc_type) }, { k: "where", label: kind !== "staff" ? f("company") : f("department"), get: (r) => (kind === "staff" ? r.e.department : r.e.company) }],
    chipGet: (r) => t("st." + r.s.status),
    onRow: (r) => openForm("documents", D.documents.find((d) => d.id === r.id)),
    afterDraw: (root) => {
      $$("[data-renew]", root).forEach((b) => b.addEventListener("click", () => renewDoc(+b.dataset.renew)));
      $$("[data-leave]", root).forEach((b) => b.addEventListener("click", () => toggleLeaving(+b.dataset.leave)));
      $$("[data-pend]", root).forEach((b) => b.addEventListener("click", () => togglePending(+b.dataset.pend)));
    },
  });
};

// Iqama + work-permit renewal sheet: both renewed for the time left on the contract (rule in logic.js).
function residencyExcel() {
  if (!window.XLSX) return toast("Excel library is still loading", true);
  const plan = residencyPlan(D.employees, D.documents, { settings: settings(), appraisals: D.appraisals || [], attachments: D.attachments || [] });
  XLSX.writeFile(residencyWorkbook(XLSX, plan, { lang: L() }), `${t("rp.file")}-${plan.today}.xlsx`);
  toast(t("rp.done").replace("{n}", plan.rows.length).replace("{h}", plan.health.length).replace("{d}", plan.days).replace("{t}", ((plan.total || 0) + (plan.totalCond || 0)).toLocaleString("en-US")));
}

// Order of document statuses in lists: most urgent first.
const ST_ORDER = { expired: 0, near: 1, none: 2, pending: 3, ok: 4 };

// "In progress": a request was made for a document that has no date yet (e.g. a health certificate being issued).
async function togglePending(id) {
  const d = docById(id);
  const det = { ...(d.details || {}) };
  if (det.pending) delete det.pending; else det.pending = true;
  try { await api("/api/rows?table=documents", { method: "PUT", body: { id, details: det } }); toast(t("saved")); await refresh(); } catch (e) { toast(e.message, true); }
}

async function toggleLeaving(id) {
  const d = docById(id);
  const det = { ...(d.details || {}) };
  if (det.no_renew) { delete det.no_renew; delete det.no_renew_reason; }
  else {
    const why = prompt(t("rn.why"), "");
    if (why === null) return;
    det.no_renew = true; det.no_renew_reason = why.trim();
  }
  try { await api("/api/rows?table=documents", { method: "PUT", body: { id, details: det } }); toast(t("saved")); await refresh(); } catch (e) { toast(e.message, true); }
}

async function renewContractsNow() {
  let prev;
  try { prev = await api("/api/renew", { method: "POST", body: { dry_run: true } }); } catch (e) { return toast(e.message, true); }
  const m = modal(`<header><h3>🔁 ${esc(t("rn.title").replace("{n}", prev.days))}</h3><button class="x" data-close>×</button></header>
    <div class="body">
      <h4>✅ ${esc(t("rn.will"))} (${prev.renewed.length})</h4>
      <div class="tbl compact" style="max-height:300px;overflow:auto"><table><thead><tr><th>${esc(f("name"))}</th><th>${esc(t("rn.old"))}</th><th>${esc(t("rn.new"))}</th></tr></thead><tbody>
      ${prev.renewed.map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${esc(fmtDate(r.from))}</td><td class="num"><b>${esc(fmtDate(r.start))} ← ${esc(fmtDate(r.end))}</b></td></tr>`).join("") || `<tr><td colspan="3" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table></div>
      <h4 style="margin-top:14px">⚠️ ${esc(t("rn.needs"))} (${(prev.needs || []).length})</h4>
      <div class="tbl compact" style="max-height:260px;overflow:auto"><table><tbody>${(prev.needs || []).map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${esc(fmtDate(r.expiry))}</td><td><button class="btn ghost sm" data-force="${r.employee_id}">🔁 ${esc(t("rn.force"))}</button></td></tr>`).join("") || `<tr><td class="empty">${esc(t("none"))}</td></tr>`}</tbody></table></div>
      <h4 style="margin-top:14px">🚪 ${esc(t("rn.skip"))} (${prev.skipped.length})</h4>
      <ul>${prev.skipped.map((r) => `<li><b>${esc(r.name)}</b> — ${esc(fmtDate(r.expiry))} — ${esc(r.reason)}</li>`).join("") || `<li class="muted">${esc(t("none"))}</li>`}</ul>
      <p class="muted small">${esc(t("rn.help"))}</p></div>
    <footer><button class="btn ghost" data-close>${esc(t("cancel"))}</button>${prev.renewed.length ? `<button class="btn" id="rnGo">🔁 ${esc(t("rn.go").replace("{n}", prev.renewed.length))}</button>` : ""}</footer>`, "wide");
  $$("[data-force]", m.root).forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(t("rn.force.q"))) return;
    try { await api("/api/renew", { method: "POST", body: { force: [+b.dataset.force] } }); m.close(); toast(t("saved")); await refresh(); renewContractsNow(); } catch (e) { toast(e.message, true); }
  }));
  $("#rnGo", m.root)?.addEventListener("click", async () => {
    try { const o = await api("/api/renew", { method: "POST", body: {} }); m.close(); toast(t("rn.done").replace("{n}", o.renewed.length)); await refresh(); } catch (e) { toast(e.message, true); }
  });
}

function renewDoc(id) {
  const d = docById(id);
  const m = modal(`<header><h3>${esc(t("doc.renew"))} — ${esc(docLabel(d.doc_type))}</h3><button class="x" data-close>×</button></header>
    <div class="body"><p>${esc(empName(EMP.get(d.employee_id)))}</p><div class="form-grid">
      <div><label class="fl">${esc(t("doc.issue"))}</label><input class="input" type="date" id="rIssue" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div><label class="fl">${esc(t("doc.expiry"))}</label><input class="input" type="date" id="rExp"></div>
      <div><label class="fl">${esc(t("doc.number"))}</label><input class="input" id="rNum" value="${esc(d.number || "")}" dir="ltr"></div></div>
      <div class="chips" style="margin-top:12px">${[3, 6, 12, 24].map((n) => `<button class="chip" data-m="${n}">+${n} ${L() === "en" ? "months" : "شهر"}</button>`).join("")}</div><p class="msg err" id="rErr"></p></div>
    <footer><button class="btn ghost" data-close>${esc(t("cancel"))}</button><button class="btn" id="rSave">${esc(t("save"))}</button></footer>`, "sm");
  $$("[data-m]", m.root).forEach((b) => b.addEventListener("click", () => {
    const base = new Date(($("#rIssue", m.root).value || new Date().toISOString().slice(0, 10)) + "T00:00:00Z");
    base.setUTCMonth(base.getUTCMonth() + +b.dataset.m);
    base.setUTCDate(base.getUTCDate() - 1);
    $("#rExp", m.root).value = base.toISOString().slice(0, 10);
  }));
  $("#rSave", m.root).addEventListener("click", async () => {
    try {
      await api("/api/rows?table=documents", { method: "PUT", body: { id, issue_date: $("#rIssue", m.root).value, expiry_date: $("#rExp", m.root).value, number: $("#rNum", m.root).value } });
      m.close(); toast(t("saved")); await refresh();
    } catch (e) { $("#rErr", m.root).textContent = e.message; }
  });
}

// ================= SAUDIZATION =================
PAGES.saudization = () => {
  const st = settings();
  const staff = D.employees.filter((e) => e.kind === "staff" && e.status !== "left");
  const r = ratio(staff);
  const target = st.saudization_target;
  const need = saudisNeeded(r, target);
  const depts = groupRatio(staff, "department");
  const today = new Date().toISOString().slice(0, 10);
  const showAllRules = !!tableState.allRules;
  const ruleRows = D.saud_rules.map((rule) => ({ rule, c: ruleCoverage(rule, staff) }))
    .sort((a, b) => (b.c.missing - a.c.missing) || (b.c.total - a.c.total) || String(a.rule.effective_date || "").localeCompare(String(b.rule.effective_date || "")));
  const titles = groupRatio(staff, "job_title");
  const rows2 = (list) => list.map((g) => `<tr><td>${esc(g.key)}</td><td class="num">${g.total}</td><td class="num">${g.saudi}</td><td class="num">${g.non_saudi}</td>
    <td><div style="display:flex;align-items:center;gap:8px"><div class="bar" style="flex:1"><i style="width:${g.pct.toFixed(0)}%;background:${target && g.pct < target ? "#e8892a" : ""}"></i></div><span class="num">${pct(g.pct)}</span></div></td>
    ${target ? `<td class="num">${saudisNeeded(g, target)}</td>` : ""}</tr>`).join("");
  const thead = `<tr><th></th><th class="num">${esc(t("total"))}</th><th class="num">${esc(t("k.saudi"))}</th><th class="num">${esc(t("k.nonsaudi"))}</th><th>${esc(t("k.ratio"))}</th>${target ? `<th class="num">${esc(t("s.need"))}</th>` : ""}</tr>`;

  $("#view").innerHTML = `
    ${head(t("p.saudization"), t("s.note"), `${FEATURES.ai ? `<button class="btn" id="aiSaud">✦ ${esc(t("s.ai"))}</button>` : ""}<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`)}
    <div id="aiOut"></div>
    <div class="grid kpis">
      <div class="card kpi blue"><div class="l">${esc(t("s.overall"))}</div><div class="v num">${pct(r.pct)}</div><div class="h">${r.saudi} / ${r.total}</div></div>
      <div class="card kpi green"><div class="l">${esc(t("k.saudi"))}</div><div class="v num">${r.saudi}</div></div>
      <div class="card kpi"><div class="l">${esc(t("k.nonsaudi"))}</div><div class="v num">${r.non_saudi}</div></div>
      <div class="card kpi ${need ? "orange" : "green"}"><div class="l">${esc(t("k.target"))}</div><div class="v num">${target ?? "—"}${target ? "%" : ""}</div><div class="h">${need !== null ? `${t("s.need")}: ${need}` : ""}</div></div>
    </div>
    <div class="grid g2">
      <div class="card no-print">
        <h3>${esc(t("s.sim"))}</h3>
        <div class="form-grid">
          ${isAdmin() ? `<div><label class="fl">${esc(t("s.target.set"))}</label><div style="display:flex;gap:6px"><input class="input" type="number" min="0" max="100" step="0.1" id="tgt" value="${target ?? ""}" dir="ltr"><button class="btn sm" id="tgtSave">${esc(t("save"))}</button></div></div>` : ""}
          <div><label class="fl">${esc(t("s.sim.hire"))}</label><input class="input" type="number" min="0" id="simH" value="0" dir="ltr"></div>
          <div><label class="fl">${esc(t("s.sim.replace"))}</label><input class="input" type="number" min="0" id="simR" value="0" dir="ltr"></div>
        </div>
        <div style="margin-top:14px;font-size:15px">${esc(t("s.sim.result"))}: <b class="num" id="simOut" style="font-size:22px">${pct(r.pct)}</b></div>
      </div>
      <div class="card"><h3>${esc(t("s.bydept"))}</h3><div class="chart" id="chD"></div></div>
    </div>
    <div class="card" style="margin-bottom:16px"><h3>${esc(t("s.bydept"))}</h3><div class="tbl compact"><table><thead>${thead}</thead><tbody>${rows2(depts)}</tbody>
      <tfoot><tr><td>${esc(t("total"))}</td><td class="num">${r.total}</td><td class="num">${r.saudi}</td><td class="num">${r.non_saudi}</td><td class="num">${pct(r.pct)}</td>${target ? `<td class="num">${need}</td>` : ""}</tr></tfoot></table></div></div>
    <div class="card" style="margin-bottom:16px"><h3>${esc(t("s.rules"))} ${canEdit() ? `<button class="btn sm no-print" id="addRule">+ ${esc(t("s.rule.add"))}</button>` : ""}</h3>
      <div class="tbl compact"><table><thead><tr><th></th><th>${esc(f("occupations").split("(")[0])}</th><th class="num">${esc(f("required_pct"))}</th><th class="num">${esc(t("s.covered"))}</th><th class="num">${esc(t("k.saudi"))}</th><th class="num">${esc(t("s.required"))}</th><th class="num">${esc(t("s.missing"))}</th><th></th><th>${esc(f("effective_date"))}</th></tr></thead>
      <tbody>${ruleRows.filter((x) => showAllRules || x.c.total).map(({ rule, c }) => { const ok = !c.missing; const fut = rule.effective_date && rule.effective_date > today; return `<tr class="click" data-rule="${rule.id}" title="${esc(rule.notes || "")}"><td><b>${esc(rule.name)}</b></td><td class="wrap">${esc(rule.occupations || "")}</td><td class="num">${rule.required_pct ?? ""}${rule.required_pct !== null ? "%" : ""}</td><td class="num">${c.total}</td><td class="num">${c.saudi}</td><td class="num">${c.total ? c.required : "—"}</td><td class="num">${c.missing ? `<b class="d-exp">${c.missing}</b>` : c.total ? "0" : "—"}</td><td>${c.total ? `<span class="pill ${ok ? "s-ok" : fut ? "s-near" : "s-expired"}">${esc(t(ok ? "s.compliant" : fut ? "s.upcoming" : "s.below"))}</span>` : ""}</td><td class="num">${esc(fmtDate(rule.effective_date))}</td></tr>`; }).join("") || `<tr><td colspan="9" class="empty">${esc(t("none"))}</td></tr>`}</tbody></table></div>
      ${ruleRows.some((x) => !x.c.total) ? `<button class="btn ghost sm no-print" id="allRules" style="margin-top:10px">${esc(showAllRules ? t("s.rules.less") : t("s.rules.all").replace("{n}", ruleRows.filter((x) => !x.c.total).length))}</button>` : ""}
      ${D.saud_rules.some((x) => x.source) ? `<p class="muted small" style="margin-bottom:0">${esc(t("s.method"))} — ${esc([...new Set(D.saud_rules.map((x) => x.source).filter(Boolean))].join(" • "))}</p>` : ""}</div>
    <div class="card"><h3>${esc(t("s.bytitle"))}</h3><div class="tbl compact" style="max-height:480px;overflow:auto"><table><thead>${thead}</thead><tbody>${rows2(titles)}</tbody></table></div></div>`;

  const sim = () => {
    const h = Math.max(0, +$("#simH").value || 0), rp = Math.max(0, Math.min(r.non_saudi, +$("#simR").value || 0));
    const total = r.total + h, saudi = r.saudi + h + rp;
    $("#simOut").textContent = pct(total ? (saudi / total) * 100 : 0);
  };
  $("#simH").addEventListener("input", sim);
  $("#simR").addEventListener("input", sim);
  $("#tgtSave")?.addEventListener("click", async () => {
    await api("/api/settings", { method: "PUT", body: { saudization_target: $("#tgt").value } });
    toast(t("saved")); await refresh();
  });
  $("#addRule")?.addEventListener("click", () => openForm("saud_rules", null, { title: t("s.rule.add") }));
  $("#allRules")?.addEventListener("click", () => { tableState.allRules = !tableState.allRules; route(); });
  $$("[data-rule]").forEach((tr) => tr.addEventListener("click", () => openForm("saud_rules", D.saud_rules.find((x) => x.id === +tr.dataset.rule))));
  $("#aiSaud")?.addEventListener("click", () => aiPanel($("#aiOut"), "saudization", t("s.ai")));
  const pal = palette();
  const top = depts.slice(0, 12);
  const label = { color: isDark() ? "#e8e9f3" : "#191a2c" };
  chart($("#chD"), { tooltip: { trigger: "axis", valueFormatter: (v) => v + "%" }, grid: { top: 16, left: 8, right: 8, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: top.map((g) => g.key), axisLabel: { interval: 0, rotate: 35, color: label.color } }, yAxis: { type: "value", max: 100, axisLabel: { ...label, formatter: "{value}%" } },
    series: [{ type: "bar", barMaxWidth: 30, data: top.map((g) => ({ value: +g.pct.toFixed(1), itemStyle: { color: target && g.pct < target ? "#e8892a" : pal[3] } })),
      markLine: target ? { symbol: "none", data: [{ yAxis: target }], lineStyle: { color: "#c4372a", type: "dashed" }, label: { formatter: `${target}%` } } : undefined }] });
};

// ================= RECRUITMENT =================
PAGES.recruitment = () => {
  const stages = ["new", "screening", "interview", "offer", "hired", "rejected"];
  const tab = tableState.recTab || "pipeline";
  const jobFilter = tableState.recJob || "";
  const apps = D.applicants.filter((a) => !jobFilter || String(a.job_id) === jobFilter);
  const jobName = (id) => D.jobs.find((j) => j.id === id)?.title || "—";
  $("#view").innerHTML = `
    ${head(t("p.recruitment"), "", `${canEdit() ? `<button class="btn" id="addApp">+ ${esc(t("r.app.add"))}</button><button class="btn ghost" id="addJob">+ ${esc(t("r.job.add"))}</button>` : ""}<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`)}
    <div class="grid kpis">${D.jobs.filter((j) => j.status !== "closed").map((j) => {
      const a = D.applicants.filter((x) => x.job_id === j.id);
      return `<div class="card kpi click ${j.status === "open" ? "blue" : ""}" data-job="${j.id}"><div class="l">${esc(j.department || "")} ${j.saudi_only ? `<span class="pill s-ok">${esc(t("r.saudi_only"))}</span>` : ""}</div>
        <div style="font-weight:800;font-size:17px;margin:6px 0">${esc(j.title)}</div><div class="h">${esc(t("r.openings"))}: ${j.openings ?? 1} • ${esc(t("r.applicants"))}: ${a.length} • ${esc(t("job." + j.status))}</div></div>`;
    }).join("") || `<div class="card muted">${esc(t("none"))}</div>`}</div>
    <div class="tabs no-print"><button data-t="pipeline" class="${tab === "pipeline" ? "on" : ""}">${esc(t("r.pipeline"))}</button><button data-t="list" class="${tab === "list" ? "on" : ""}">${esc(t("r.applicants"))}</button><button data-t="jobs" class="${tab === "jobs" ? "on" : ""}">${esc(t("r.jobs"))}</button>
      <select class="input" id="jf" style="width:auto;margin-inline-start:auto"><option value="">${esc(t("all"))}</option>${D.jobs.map((j) => `<option value="${j.id}" ${String(j.id) === jobFilter ? "selected" : ""}>${esc(j.title)}</option>`).join("")}</select></div>
    <div id="recBody"></div>`;
  const body = $("#recBody");
  if (tab === "pipeline") {
    body.innerHTML = `<div class="kanban">${stages.map((s) => {
      const list = apps.filter((a) => a.stage === s);
      return `<div class="kcol" data-stage="${s}"><h4><span>${esc(t("stage." + s))}</span><span class="badge" style="background:var(--grey-bg)">${list.length}</span></h4>
        ${list.map((a) => `<div class="kcard" data-app="${a.id}" draggable="${canEdit()}"><b>${esc(a.name)}</b><small>${esc(jobName(a.job_id))}</small><br>
        <small>${esc(a.nationality || "")}${isSaudi(a.nationality) ? ' <span class="pill s-ok">KSA</span>' : ""}</small>${a.rating ? `<div class="stars">${"★".repeat(Math.min(5, a.rating))}</div>` : ""}${a.ai_summary ? '<small class="pill s-info">✦ AI</small>' : ""}</div>`).join("")}</div>`;
    }).join("")}</div>`;
    if (canEdit()) {
      $$(".kcard", body).forEach((c) => c.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", c.dataset.app)));
      $$(".kcol", body).forEach((col) => {
        col.addEventListener("dragover", (e) => e.preventDefault());
        col.addEventListener("drop", async (e) => {
          e.preventDefault();
          const id = +e.dataTransfer.getData("text/plain");
          await api("/api/rows?table=applicants", { method: "PUT", body: { id, stage: col.dataset.stage } });
          await refresh();
        });
      });
    }
    $$(".kcard", body).forEach((c) => c.addEventListener("click", () => openApplicant(+c.dataset.app)));
  } else if (tab === "list") {
    body.innerHTML = `<div class="card" id="tb"></div>`;
    dataTable($("#tb"), {
      id: "apps", rows: apps, exportName: t("r.applicants"),
      cols: [
        { k: "name", label: f("name"), render: (a) => `<b>${esc(a.name)}</b>` },
        { k: "job", label: f("job_id"), get: (a) => jobName(a.job_id) },
        { k: "stage", label: f("stage"), get: (a) => t("stage." + a.stage), render: (a) => `<span class="pill ${a.stage === "hired" ? "s-ok" : a.stage === "rejected" ? "s-none" : "s-info"}">${esc(t("stage." + a.stage))}</span>` },
        { k: "nationality", label: f("nationality") },
        { k: "mobile", label: f("mobile"), num: true },
        { k: "rating", label: f("rating"), num: true },
        { k: "expected_salary", label: f("expected_salary"), num: true, render: (a) => fmtNum(a.expected_salary) },
        { k: "source", label: f("source") },
      ],
      chipGet: (a) => t("stage." + a.stage),
      onRow: (a) => openApplicant(a.id),
    });
  } else {
    body.innerHTML = `<div class="card" id="tb"></div>`;
    dataTable($("#tb"), {
      id: "jobs", rows: D.jobs, exportName: t("r.jobs"),
      cols: [
        { k: "title", label: f("title"), render: (j) => `<b>${esc(j.title)}</b>` },
        { k: "department", label: f("department") },
        { k: "openings", label: f("openings"), num: true },
        { k: "saudi_only", label: f("saudi_only"), get: (j) => t(j.saudi_only ? "yes" : "no") },
        { k: "status", label: f("status"), get: (j) => t("job." + j.status) },
        { k: "apps", label: t("r.applicants"), num: true, get: (j) => D.applicants.filter((a) => a.job_id === j.id).length },
        { k: "salary_range", label: f("salary_range") },
      ],
      onRow: (j) => openForm("jobs", j),
    });
  }
  $$("[data-t]").forEach((b) => b.addEventListener("click", () => { tableState.recTab = b.dataset.t; route(); }));
  $("#jf").addEventListener("change", (e) => { tableState.recJob = e.target.value; route(); });
  $$("[data-job]").forEach((c) => c.addEventListener("click", () => openForm("jobs", D.jobs.find((j) => j.id === +c.dataset.job))));
  $("#addApp")?.addEventListener("click", () => openForm("applicants", null, { title: t("r.app.add"), preset: { stage: "new", job_id: jobFilter || "" } }));
  $("#addJob")?.addEventListener("click", () => openForm("jobs", null, { title: t("r.job.add"), preset: { status: "open", openings: 1, saudi_only: "false" } }));
};

function openApplicant(id) {
  const a = D.applicants.find((x) => x.id === id);
  if (!a) return;
  const job = D.jobs.find((j) => j.id === a.job_id);
  const m = modal(`
    <header><div><h3>${esc(a.name)}</h3><small>${esc(job ? job.title : "")} • ${esc(t("stage." + a.stage))}</small></div><button class="x" data-close>×</button></header>
    <div class="body">
      <div class="kv">${["nationality", "id_no", "mobile", "email", "source", "expected_salary", "rating"].filter((k) => a[k] !== null && a[k] !== "").map((k) => `<div><span>${esc(f(k))}</span><b>${esc(k === "expected_salary" ? fmtNum(a[k]) : a[k])}</b></div>`).join("")}</div>
      ${a.notes ? `<div class="form-sec">${esc(f("notes"))}</div><div class="ai-box">${esc(a.notes)}</div>` : ""}
      ${canEdit() ? `<div class="form-sec">${esc(f("stage"))}</div><div class="chips">${["new", "screening", "interview", "offer", "hired", "rejected"].map((s) => `<button class="chip ${s === a.stage ? "on" : ""}" data-st="${s}">${esc(t("stage." + s))}</button>`).join("")}</div>` : ""}
      <div class="form-sec">✦ ${esc(f("ai_summary"))}</div><div id="aiA">${a.ai_summary ? `<div class="ai-box">${md(a.ai_summary)}</div>` : `<p class="muted">—</p>`}</div>
    </div>
    <footer>${canEdit() ? `<button class="btn ghost" id="aEdit">${esc(t("edit"))}</button>` : ""}${FEATURES.ai ? `<button class="btn ghost" id="aAi">✦ ${esc(t("r.screen"))}</button>` : ""}${canEdit() && a.stage !== "rejected" ? `<button class="btn success" id="aHire">${esc(t("r.hire"))}</button>` : ""}</footer>`);
  $$("[data-st]", m.root).forEach((b) => b.addEventListener("click", async () => {
    await api("/api/rows?table=applicants", { method: "PUT", body: { id, stage: b.dataset.st } });
    m.close(); toast(t("saved")); await refresh();
  }));
  $("#aEdit", m.root)?.addEventListener("click", () => { m.close(); openForm("applicants", a); });
  $("#aAi", m.root)?.addEventListener("click", async () => {
    const out = await aiPanel($("#aiA", m.root), "screen", t("r.screen"), { applicant_id: id });
    if (out) await reload();
  });
  $("#aHire", m.root)?.addEventListener("click", () => {
    m.close();
    openForm("employees", null, {
      form: "staff", title: t("r.hire"),
      preset: { kind: "staff", status: "active", name_ar: a.name, nationality: a.nationality || "", id_no: a.id_no || "", mobile: a.mobile || "", email: a.email || "", job_title: job?.title || "", department: job?.department || "", join_date: new Date().toISOString().slice(0, 10) },
      onSaved: async () => { await api("/api/rows?table=applicants", { method: "PUT", body: { id, stage: "hired" } }); await refresh(); },
    });
  });
}

// ================= SIMPLE LIST PAGES =================
function listPage(key, table, cols, opts = {}) {
  const rows = opts.rows || D[table];
  $("#view").innerHTML = head(t("p." + key), opts.sub || "", `${canEdit() && !opts.noAdd ? `<button class="btn" id="addRow">+ ${esc(t("add"))}</button>` : ""}<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`) + `<div class="card" id="tb"></div>`;
  $("#addRow")?.addEventListener("click", () => openForm(table, null, { preset: opts.preset }));
  dataTable($("#tb"), { id: key, rows, cols, exportName: t("p." + key), onRow: opts.onRow || ((r) => openForm(table, D[table].find((x) => x.id === r.id))), ...opts.table });
}

PAGES.insurance = () => listPage("insurance", "insurance", [
  { k: "member_name", label: f("member_name"), render: (x) => `<b>${esc(x.member_name)}</b>` },
  { k: "id_no", label: f("id_no"), num: true },
  { k: "relation", label: f("relation") },
  { k: "emp", label: f("employee_id"), get: (x) => empName(EMP.get(x.employee_id)) },
  { k: "class", label: f("class") },
  { k: "gender", label: f("gender") },
  { k: "nationality", label: f("nationality") },
  { k: "birth_date", label: f("birth_date"), num: true },
  { k: "member_no", label: f("member_no"), num: true },
  { k: "notes", label: f("notes"), wrap: true },
], { sub: `${D.insurance.filter((x) => x.relation === "الموظف").length} ${t("p.employees")} • ${D.insurance.filter((x) => x.relation !== "الموظف").length} ${t("p.dependents")}`, table: { chipGet: (x) => x.class, filters: [{ k: "relation", label: f("relation"), get: (x) => x.relation }] } });

// Housing: the latest housing sheet — rooms, who sleeps where (linked to their file), empty beds.
PAGES.housing = () => {
  const H = D.housing || [];
  const rooms = new Map();
  for (const h of H) { if (!rooms.has(h.room)) rooms.set(h.room, { room: h.room, type: h.room_type, rows: [] }); rooms.get(h.room).rows.push(h); }
  const list = [...rooms.values()].sort((a, b) => String(a.room).localeCompare(String(b.room), undefined, { numeric: true }));
  const people = H.filter((h) => h.name && !h.empty && !h.note), empty = H.filter((h) => h.empty).length;
  const kpi = (l, v, h = "") => `<div class="card kpi"><div class="l">${esc(l)}</div><div class="v num">${v}</div><div class="h">${esc(h)}</div></div>`;
  const q = (tableState.housingQ || "").trim().toLowerCase();
  const show = q ? list.filter((r) => String(r.room).includes(q) || r.rows.some((h) => [h.name, h.department, h.position, h.mobile].some((x) => String(x || "").toLowerCase().includes(q)))) : list;
  // Drivers who live with us are outside the system: no record to link.
  const driver = (h) => !h.employee_id && /driver|سائق/i.test(`${h.position || ""} ${h.department || ""}`);
  const person = (h) => {
    const e = h.employee_id && EMP.get(h.employee_id);
    return `<li>${e ? `<a href="#" data-prof="${e.id}"><b>${esc(empName(e))}</b></a>` : `<b>${esc(h.name)}</b> ${driver(h) ? `<span class="pill" title="${esc(t("hs.driver.t"))}">🚗 ${esc(t("hs.driver"))}</span>` : `<span class="pill s-near" title="${esc(t("hs.unlinked.t"))}">${esc(t("hs.unlinked"))}</span>`}`}
      <small class="muted">${esc([h.position, h.department].filter(Boolean).join(" — "))}${h.mobile ? ` • <bdi dir="ltr">${esc(h.mobile)}</bdi>` : ""}</small></li>`;
  };
  const card = (r) => {
    const game = r.rows.every((h) => h.note), beds = r.rows.filter((h) => !h.note), free = beds.filter((h) => h.empty).length;
    return `<div class="card hs-room${game ? " game" : ""}"><div class="hs-h"><b>${esc(t("hs.room"))} ${esc(r.room)}</b><span class="muted small">${esc(r.type || "")}</span>
      ${game ? `<span class="pill">🎮 ${esc(t("hs.gaming"))}</span>` : `<span class="pill ${free ? "s-ok" : ""}"><bdi dir="ltr">${beds.length - free} / ${beds.length}</bdi></span>`}</div>
      ${game ? "" : `<ul class="hs-list">${beds.filter((h) => !h.empty).map(person).join("")}${free ? `<li class="hs-free">🛏 ${esc(t("hs.free"))} × ${free}</li>` : ""}</ul>`}</div>`;
  };
  $("#view").innerHTML = `${head(t("p.housing"), t("hs.desc"), `<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`)}
    ${H.length ? `<div class="grid kpis">${kpi(t("hs.rooms"), list.filter((r) => !r.rows.every((h) => h.note)).length)}${kpi(t("hs.people"), people.length)}${kpi(t("hs.empty"), empty)}${kpi(t("hs.unlinked"), people.filter((h) => !h.employee_id && !driver(h)).length, t("hs.unlinked.t"))}</div>
      <div class="toolbar no-print"><input class="input" id="hsQ" placeholder="${esc(t("hs.search"))}" value="${esc(tableState.housingQ || "")}" style="max-width:320px"></div>
      <div class="hs-grid">${show.map(card).join("") || `<div class="card empty">${esc(t("none"))}</div>`}</div>`
    : `<div class="card empty-state"><div class="big">🏠</div><h2>${esc(t("hs.none"))}</h2><p>${esc(t("hs.none.d"))}</p>${canEdit() && !laborOnly() ? `<a class="btn" href="#import">⬆ ${esc(t("empty.go"))}</a>` : ""}</div>`}`;
  $("#hsQ")?.addEventListener("input", (ev) => { tableState.housingQ = ev.target.value; const pos = ev.target.selectionStart; PAGES.housing(); const i = $("#hsQ"); i.focus(); i.setSelectionRange(pos, pos); });
  $$("[data-prof]", $("#view")).forEach((a) => a.addEventListener("click", (ev) => { ev.preventDefault(); openProfile(+a.dataset.prof); }));
};

PAGES.dependents = () => listPage("dependents", "dependents", [
  { k: "name", label: f("name"), render: (x) => `<b>${esc(x.name)}</b>` },
  { k: "iqama_no", label: f("iqama_no"), num: true },
  { k: "relation", label: f("relation") },
  { k: "emp", label: f("employee_id"), get: (x) => empName(EMP.get(x.employee_id)) },
  { k: "passport_expiry", label: f("passport_expiry"), num: true },
  { k: "st", label: t("doc.status"), get: (x) => t("st." + docStatus({ doc_type: "passport", expiry_date: x.passport_expiry }, settings()).status), render: (x) => stPill(docStatus({ doc_type: "passport", expiry_date: x.passport_expiry }, settings()).status) },
]);

PAGES.tasks = () => {
  if (tableState.tasksTab === "log" && isAdmin()) return activityPage();
  tasksList();
  if (isAdmin()) $(".page-head, .head", $("#view"))?.insertAdjacentHTML("afterend", taskTabs("list"));
  if (canEdit()) {
    $(".page-head .acts", $("#view"))?.insertAdjacentHTML("afterbegin", `<button class="btn" id="closeDone" title="${esc(t("cd.t"))}">🔄 ${esc(t("cd.btn"))}</button>`);
    $("#closeDone")?.addEventListener("click", closeDoneNow);
  }
  const done = (D.tasks || []).filter((x) => x.status === "done").length;
  if (isAdmin() && done) {
    $("#closeDone")?.insertAdjacentHTML("afterend", `<button class="btn ghost" id="purgeDone" title="${esc(t("pdn.t"))}">🧹 ${esc(t("pdn.btn").replace("{n}", done))}</button>`);
    $("#purgeDone")?.addEventListener("click", async () => {
      if (!confirm(t("pdn.q").replace("{n}", done))) return;
      try { const r = await api("/api/closedone", { method: "DELETE", body: {} }); toast(t("pdn.done").replace("{n}", r.purged)); await refresh(); } catch (e) { toast(e.message, true); }
    });
  }
  bindTaskTabs();
};
// The site closes every follow-up its data shows as done (valid document, renewed contract, person left…).
async function closeDoneNow() {
  const b = $("#closeDone");
  if (b) b.disabled = true;
  try {
    const { closed } = await api("/api/closedone", { method: "POST", body: {} });
    if (!closed.length) { toast(t("cd.none")); return; }
    await refresh();
    modal(`<header><h3>✅ ${esc(t("cd.title").replace("{n}", closed.length))}</h3><button class="x" data-close>×</button></header>
      <div class="body"><ul class="cd-list">${closed.map((c) => `<li>${esc(c.replace(/^✅\s*/, ""))}</li>`).join("")}</ul></div>
      <footer><button class="btn" data-close>${esc(t("cd.ok"))}</button></footer>`, "wide");
  } catch (e) { toast(e.message, true); } finally { if (b && b.isConnected) b.disabled = false; }
}
const taskTabs = (on) => `<div class="tabs" id="taskTabs">${[["list", t("p.tasks")], ["log", "👤 " + t("act.title")]].map(([k, l]) => `<button class="${k === on ? "on" : ""}" data-tt="${k}">${esc(l)}</button>`).join("")}</div>`;
const bindTaskTabs = () => $$("#taskTabs [data-tt]").forEach((b) => b.addEventListener("click", () => { tableState.tasksTab = b.dataset.tt; PAGES.tasks(); }));

// Who did what, anywhere on the site — readable feed built from the audit log.
const ACT = {
  create: ["أضاف", "Added"], update: ["عدّل", "Edited"], delete: ["حذف", "Deleted"], restore: ["استرجع من السلة", "Restored from bin"],
  purge: ["حذف نهائيًا", "Deleted permanently"], import: ["رفع ملف", "Uploaded a file"], login: ["دخل الموقع", "Signed in"],
  login_failed: ["محاولة دخول خاطئة", "Failed sign-in"], logout_all: ["خرج من كل الأجهزة", "Signed out everywhere"],
  password_change: ["غيّر كلمة المرور", "Changed password"], hr_sign: ["اعتمد التقييم (الموارد البشرية)", "HR-approved an appraisal"],
  manager_sign: ["وقّع التقييم كمدير", "Signed as manager"], employee_sign: ["وقّع التقييم كموظف", "Signed as employee"],
  close_done: ["حدّث المتابعات المنجزة", "Closed finished follow-ups"], renew_contracts: ["جدّد العقود", "Renewed contracts"], renew_contract: ["جدّد عقد", "Renewed a contract"], auto_renew: ["تجديد تلقائي للعقود", "Automatic contract renewal"],
  renew_link: ["جدّد رابط التقييم", "Renewed an appraisal link"], send_alerts: ["أرسل تنبيهات البريد", "Sent email alerts"],
  backup_download: ["نزّل نسخة احتياطية", "Downloaded a backup"], reset2fa: ["أعاد ضبط التحقق لمستخدم", "Reset a user's two-step"], reset_2fa: ["أعاد ضبط التحقق لمستخدم", "Reset a user's two-step"],
  reset_login: ["أعاد ضبط الدخول لمستخدم (من جديد)", "Reset a user's sign-in"],
  twofa_enabled: ["فعّل التحقق بخطوتين", "Turned on two-step"],
  purge_all: ["أفرغ سلة المحذوفات", "Emptied the recycle bin"], purge_done: ["مسح المتابعات المنجزة", "Cleared finished follow-ups"],
};
const ENT = {
  employees: ["موظف", "employee"], documents: ["وثيقة", "document"], tasks: ["متابعة", "follow-up"], leaves: ["إجازة", "leave"],
  movements: ["حركة وظيفية", "job movement"], appraisals: ["تقييم", "appraisal"], dependents: ["تابع", "dependent"],
  insurance: ["تأمين", "insurance"], settings: ["الإعدادات", "settings"], users: ["مستخدم", "user"], api_keys: ["مفاتيح الخدمات", "service keys"],
  jobs: ["وظيفة", "job"], applicants: ["متقدم", "applicant"],
};
const L2 = (pair, fallback) => (pair ? pair[L() === "en" ? 1 : 0] : fallback);
const actLabel = (a) => L2(ACT[a], a);
function auditTarget(r) {
  const id = Number(r.entity_id);
  const emp = (eid) => empName(EMP.get(eid)) || "";
  switch (r.entity) {
    case "employees": return emp(id) || r.details?.name_ar || "";
    case "documents": { const d = [...D.documents, ...(D.profileDocs || [])].find((x) => x.id === id); return d ? `${docLabel(d.doc_type)} — ${emp(d.employee_id)}` : r.details?.doc_type ? docLabel(r.details.doc_type) : ""; }
    case "tasks": { const x = D.tasks.find((y) => y.id === id); return x ? `${x.title} — ${x.person || ""}` : ""; }
    case "leaves": { const x = (D.leaves || []).find((y) => y.id === id); return x ? emp(x.employee_id) : ""; }
    case "appraisals": { const x = (D.appraisals || []).find((y) => y.id === id); return x ? emp(x.employee_id) : ""; }
    case "movements": { const x = D.movements.find((y) => y.id === id); return x ? emp(x.employee_id) : ""; }
    default: return r.details?.summary || r.details?.label || "";
  }
}
async function activityPage() {
  $("#view").innerHTML = `${head(t("p.tasks"), t("act.sub"))}${taskTabs("log")}<div class="card" id="tb"><div class="empty">${esc(t("loading"))}</div></div>`;
  bindTaskTabs();
  let rows;
  try { rows = (await api("/api/audit")).rows; } catch (e) { $("#tb").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  rows = rows.filter((r) => r.action !== "login_password_ok").map((r) => ({
    ...r, who: r.user_name || "—", what: `${actLabel(r.action)}${ENT[r.entity] ? ` ${L2(ENT[r.entity])}` : r.entity && r.action === "import" ? ` (${r.entity})` : ""}`, target: auditTarget(r),
  }));
  dataTable($("#tb"), {
    id: "activity", rows, exportName: t("act.title"),
    cols: [
      { k: "at", label: t("a.at"), num: true, get: (r) => r.at, render: (r) => esc(new Date(r.at).toLocaleString(L() === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", { dateStyle: "medium", timeStyle: "short" })) },
      { k: "who", label: t("a.user"), render: (r) => `<b>${esc(r.who)}</b>` },
      { k: "what", label: t("a.action") },
      { k: "target", label: t("act.on"), wrap: true },
    ],
    chipGet: (r) => r.who,
  });
}

const tasksList = () => listPage("tasks", "tasks", [
  { k: "status", label: f("status"), get: (x) => t("task." + x.status), render: (x) => `<span class="pill ${x.status === "done" ? "s-ok" : "s-near"}">${x.status === "done" ? "✓ " : ""}${esc(t("task." + x.status))}</span>` },
  { k: "category", label: f("category"), get: (x) => t("cat." + x.category) },
  { k: "title", label: f("title"), render: (x) => `<b>${esc(x.title)}</b>` },
  { k: "person", label: f("person") },
  { k: "id_no", label: f("id_no"), num: true },
  { k: "details", label: f("details"), wrap: true },
  { k: "due_date", label: f("due_date"), num: true },
  { k: "act", label: "", noExport: true, get: () => "", render: (x) => canEdit() && x.status === "open" ? `<button class="btn ghost sm" data-done="${x.id}">✓ ${esc(t("task.done"))}</button>` : "" },
], {
  preset: { status: "open", category: "general" },
  table: {
    // finished follow-ups: the whole row green, open ones first
    rowClass: (x) => (x.status === "done" ? "row-done" : ""),
    chipGet: (x) => t("task." + x.status),
    filters: [{ k: "category", label: f("category"), get: (x) => t("cat." + x.category) }],
    afterDraw: (root) => $$("[data-done]", root).forEach((b) => b.addEventListener("click", async () => {
      await api("/api/rows?table=tasks", { method: "PUT", body: { id: +b.dataset.done, status: "done" } });
      toast(t("saved")); await refresh();
    })),
  },
});

PAGES.platforms = () => {
  const rows = D.employees.filter((e) => e.kind === "staff" && e.platform);
  const p = (e, k) => e.platform?.[k];
  listPage("platforms", "employees", [
    { k: "name", label: f("name"), get: (e) => empName(e), render: (e) => `<b>${esc(empName(e))}</b>` },
    { k: "id_no", label: f("id_no"), num: true },
    { k: "department", label: f("department") },
    { k: "q1", label: L() === "en" ? "Qiwa staff" : "قوى - المنشأة", get: (e) => p(e, "qiwa_staff"), render: (e) => markCell(p(e, "qiwa_staff")) },
    { k: "q2", label: L() === "en" ? "Qiwa contract" : "قوى - عقد", get: (e) => p(e, "qiwa_contract"), render: (e) => markCell(p(e, "qiwa_contract")) },
    { k: "g", label: L() === "en" ? "GOSI" : "التأمينات", get: (e) => p(e, "gosi"), render: (e) => markCell(p(e, "gosi")) },
    { k: "m", label: L() === "en" ? "Muqeem" : "مقيم", get: (e) => p(e, "muqeem"), render: (e) => markCell(p(e, "muqeem")) },
    { k: "w", label: L() === "en" ? "Work permit" : "رخصة العمل", get: (e) => p(e, "work_permit"), render: (e) => markCell(p(e, "work_permit")) },
    { k: "r", label: L() === "en" ? "Result" : "النتيجة", get: (e) => p(e, "result"), render: (e) => markCell(p(e, "result")) },
    { k: "n", label: L() === "en" ? "Note" : "الملاحظة", wrap: true, get: (e) => p(e, "note") },
    { k: "ok", label: "", noExport: true, get: () => "", render: (e) => (canEdit() && p(e, "result") !== "مطابق" ? `<button class="btn ghost sm" data-platok="${e.id}" title="${esc(t("pl.ok.t"))}">✔ ${esc(t("pl.ok"))}</button>` : "") },
  ], { rows, noAdd: true, onRow: (e) => openProfile(e.id), table: { chipGet: (e) => p(e, "result") || "—", chipLabel: (v) => (L() === "en" ? { "مطابق": "Matched", "يحتاج مراجعة": "Needs review" }[v] || v : v), afterDraw: (root) => $$("[data-platok]", root).forEach((b) => b.addEventListener("click", () => platformOk(+b.dataset.platok))) } });
};

// Checked on every platform and all is correct: mark everything matched.
const PLAT_MARKS = ["qiwa_staff", "qiwa_contract", "gosi", "muqeem", "work_permit"];
async function platformOk(id) {
  const e = EMP.get(id);
  if (!confirm(t("pl.ok.q").replace("{n}", empName(e)))) return;
  const p = { ...(e.platform || {}) };
  for (const k of PLAT_MARKS) if (p[k] === "✖" || p[k] === "؟" || (!p[k] && ["qiwa_staff", "qiwa_contract", "gosi"].includes(k))) p[k] = "✔";
  p.result = "مطابق";
  delete p.note; // matched rows carry no note
  try { await api("/api/rows?table=employees", { method: "PUT", body: { id, platform: p } }); toast(t("saved")); await refresh(); } catch (err) { toast(err.message, true); }
}

// ================= ASSISTANT =================
const chatLog = [];
const AI_QUICK = [["exec", "📊"], ["saud", "🇸🇦"], ["docs", "⏰"], ["contracts", "📝"], ["letter", "✉️"]];
const saveChat = () => { try { sessionStorage.setItem("hr_chat", JSON.stringify(chatLog.slice(-30))); } catch {} };
PAGES.assistant = () => {
  if (!chatLog.length) { try { chatLog.push(...JSON.parse(sessionStorage.getItem("hr_chat") || "[]")); } catch {} }
  const on = FEATURES.ai;
  $("#view").innerHTML = `
    <div class="ai-shell">
      <div class="ai-top">
        <div class="ai-id"><div class="ai-orb">✦</div><div><b>${esc(t("ai.title"))}</b><span class="ai-status ${on ? "on" : "off"}">● ${esc(t(on ? "ai.online" : "ai.offline"))}${on ? ` — ${FEATURES.ai_provider === "gemini" ? "Google Gemini" : "Claude"}` : ""}</span></div></div>
        <div class="ai-actions">${chatLog.length ? `<button class="btn ghost sm" id="aiNew">＋ ${esc(t("ai.new"))}</button>` : ""}${!on && isAdmin() ? `<a class="btn sm" href="#settings">🔑 ${esc(t("ai.enable"))}</a>` : ""}</div>
      </div>
      ${on ? "" : `<div class="note">${esc(t("ai.off"))}</div>`}
      <div class="ai-log" id="log"></div>
      <div class="ai-quick" id="quick">${AI_QUICK.map(([k, i]) => `<button class="ai-q" data-q="${k}" ${on ? "" : "disabled"}><span>${i}</span>${esc(t("ai.q." + k))}</button>`).join("")}</div>
      <form id="cf" class="ai-input"><textarea class="input" id="cq" rows="1" placeholder="${esc(t("ai.placeholder"))}" ${on ? "" : "disabled"}></textarea><button class="btn ai-send" ${on ? "" : "disabled"} aria-label="${esc(t("ai.send"))}">➤</button></form>
      <p class="muted small ai-privacy">🔒 ${esc(t(FEATURES.ai_provider === "gemini" ? "ai.privacy.strict" : "ai.privacy"))}</p>
    </div>`;
  const log = $("#log");
  const paint = () => {
    log.innerHTML = (chatLog.length ? "" : `<div class="ai-welcome"><div class="ai-orb big">✦</div><h2>${esc(t("ai.hello").replace("{n}", (ME.name || "").split(" ")[0]))}</h2><p>${esc(t("ai.intro"))}</p></div>`) +
      chatLog.map((m, i) => m.role === "user"
        ? `<div class="msg-row user"><div class="bubble user">${esc(m.content)}</div></div>`
        : `<div class="msg-row ai"><div class="ai-orb sm">✦</div><div class="bubble ai"><div class="md">${md(m.content)}</div>
            <div class="b-acts no-print"><button class="link" data-copy="${i}">⧉ ${esc(t("ai.copy"))}</button><button class="link" data-print="${i}">🖨 ${esc(t("print"))}</button></div></div></div>`).join("") +
      (paint.busy ? `<div class="msg-row ai"><div class="ai-orb sm spin">✦</div><div class="bubble ai"><span class="typing"><i></i><i></i><i></i></span> <span class="muted small">${esc(t("ai.thinking"))}</span></div></div>` : "");
    log.scrollTop = log.scrollHeight;
    $$("[data-copy]", log).forEach((b) => b.onclick = () => { navigator.clipboard?.writeText(chatLog[+b.dataset.copy].content); toast(t("ai.copied")); });
    $$("[data-print]", log).forEach((b) => b.onclick = () => {
      const m = modal(`<header><h3>✦ ${esc(t("ai.title"))}</h3><button class="x" data-close>×</button></header><div class="body"><div class="report-doc"><div class="report-head"><img src="/logo-navy.png" alt=""><div><b>${esc(t("ai.title"))}</b><span>${esc(settings()[L() === "en" ? "hotel_name_en" : "hotel_name_ar"])}</span></div><div class="rmeta">${esc(fmtDate(new Date().toISOString()))}<br>${esc(ME.name)}</div></div><div class="md">${md(chatLog[+b.dataset.print].content)}</div></div></div>`, "wide");
      printModal(m);
    });
  };
  const send = async (text) => {
    if (!text.trim() || paint.busy || !FEATURES.ai) return;
    chatLog.push({ role: "user", content: text.trim() });
    paint.busy = true; paint(); saveChat();
    try {
      const out = await api("/api/ai", { method: "POST", body: { mode: "chat", lang: L(), messages: chatLog } });
      chatLog.push({ role: "assistant", content: out.text || "—" });
    } catch (e) {
      chatLog.push({ role: "assistant", content: "⚠ " + e.message });
    }
    paint.busy = false; paint(); saveChat();
    if (chatLog.length === 2) route();
  };
  const q = $("#cq");
  const grow = () => { q.style.height = "auto"; q.style.height = Math.min(180, q.scrollHeight) + "px"; };
  q.addEventListener("input", grow);
  q.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#cf").requestSubmit(); } });
  $("#cf").addEventListener("submit", (e) => { e.preventDefault(); const v = q.value; q.value = ""; grow(); send(v); });
  $$(".ai-quick [data-q]").forEach((b) => b.addEventListener("click", () => {
    const p = t("ai.q." + b.dataset.q + ".p");
    if (b.dataset.q === "letter") { q.value = p; q.focus(); grow(); } else send(p);
  }));
  $("#aiNew")?.addEventListener("click", () => { chatLog.length = 0; saveChat(); route(); });
  paint();
};

// ================= IMPORT / EXPORT =================
PAGES.import = () => {
  const tables = [["employees", t("p.employees")], ["documents", t("p.documents")], ["dependents", t("p.dependents")], ["insurance", t("p.insurance")], ["tasks", t("p.tasks")], ["jobs", t("r.jobs")], ["applicants", t("r.applicants")]];
  $("#view").innerHTML = `${head(t("p.import"), "")}
    <div class="grid g2">
      <div class="card"><h3>${esc(t("i.title"))}</h3><p class="muted" style="margin-top:0">${esc(t("i.desc"))}</p>
        ${canEdit() ? `<label class="drop" id="drop"><input type="file" id="file" accept=".xlsx" multiple hidden><div>⬆ ${esc(t("i.drop"))}</div></label><p class="msg" id="im"></p>` : `<p class="muted">${esc(t("no.permission"))}</p>`}
        <p class="muted small" style="margin-bottom:0">${esc(t("i.types"))}</p></div>
      <div class="card"><h3>${esc(t("e.title"))}</h3><p class="muted" style="margin-top:0">${esc(t("e.desc"))}</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px">${tables.map(([k, l]) => `<button class="btn ghost" data-x="${k}">⬇ ${esc(l)}</button>`).join("")}</div></div>
    </div>
    <div id="impRep"></div>`;
  const up = async (files) => {
    // Upload in file-name order (1-…, 2-…) so a corrections file named last is applied after the data files.
    files = [...(files || [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!files.length) return;
    const im = $("#im"), rep = $("#impRep");
    im.className = "msg"; rep.innerHTML = "";
    const cards = [];
    for (const [i, file] of files.entries()) {
      im.textContent = `${t("loading")} (${i + 1}/${files.length}) ${file.name}`;
      try {
        const out = await api("/api/import", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
        const u = out.update;
        cards.push(u
          ? { ok: true, name: file.name, label: u.label, summary: u.summary, changes: u.changes }
          : { ok: true, name: file.name, label: t("i.main"), summary: Object.entries(out.stats).map(([k, v]) => `${k}: ${v}`).join(" • "), changes: [] });
      } catch (e) { cards.push({ ok: false, name: file.name, label: "✖", summary: e.message, changes: [] }); }
      rep.innerHTML = `<div class="card" style="margin-top:16px"><h3>📋 ${esc(t("i.report"))}</h3>${cards.map((c) => `
        <div class="imp-item ${c.ok ? "" : "bad"}"><div class="imp-h"><b>${esc(c.label)}</b><span class="muted small">${esc(c.name)}</span></div>
        <div class="imp-s">${esc(c.summary)}</div>${c.changes.length ? `<ul class="imp-c">${c.changes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}</div>`).join("")}
        <div style="margin-top:10px"><button class="btn ghost" id="impPrint">🖨 ${esc(t("print"))}</button></div></div>`;
      $("#impPrint").onclick = () => { const c = $("#impRep").cloneNode(true); $("h3", c)?.remove(); printNow({ title: t("i.report"), body: cleanHtml(c.innerHTML) }); };
    }
    im.className = cards.every((c) => c.ok) ? "msg ok" : "msg err";
    im.textContent = `${t("i.done")} ✔ (${cards.filter((c) => c.ok).length}/${files.length})`;
    await reload(); renderNav();
  };
  const drop = $("#drop");
  if (drop) {
    $("#file").addEventListener("change", (e) => up(e.target.files));
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); up(e.dataTransfer.files); });
  }
  $$("[data-x]").forEach((b) => b.addEventListener("click", () => {
    const rows = D[b.dataset.x];
    if (!rows.length) return toast(t("none"), true);
    const keys = Object.keys(rows[0]).filter((k) => !["platform", "details"].includes(k));
    exportXlsx(b.textContent.replace("⬇", "").trim(), keys.map((k) => ({ k, label: f(k) })), rows.map((r) => ({ ...r, employee_id: r.employee_id ? empName(EMP.get(r.employee_id)) : r.employee_id })), (c, r) => r[c.k]);
  }));
};

// ================= SETTINGS / USERS / AUDIT =================
PAGES.settings = () => {
  const st = settings();
  $("#view").innerHTML = `${head(t("p.settings"), "")}
    <div class="grid g2">
      <div class="card"><h3>${esc(t("set.thresholds"))}</h3>
        <div class="form-grid">
          <div><label class="fl">${esc(t("set.iqama"))}</label><input class="input" type="number" id="sI" value="${st.iqama}" dir="ltr"></div>
          <div><label class="fl">${esc(t("set.contracts"))}</label><input class="input" type="number" id="sC" value="${st.contracts}" dir="ltr"></div>
          <div><label class="fl">${esc(t("set.docs"))}</label><input class="input" type="number" id="sD" value="${st.docs}" dir="ltr"></div>
          <div><label class="fl">${esc(t("set.ajeer"))}</label><input class="input" type="number" id="sA" value="${st.ajeer ?? 45}" dir="ltr"></div>
          <div><label class="fl">${esc(t("s.target.set"))}</label><input class="input" type="number" id="sT" value="${st.saudization_target ?? ""}" dir="ltr"></div>
          <div class="full"><label><input type="checkbox" id="sR" ${st.contract_autorenew ? "checked" : ""}> ${esc(t("set.autorenew"))}</label></div>
          ${isAdmin() ? `<div class="full"><label><input type="checkbox" id="s2fa" ${st.twofa_required ? "checked" : ""}> ${esc(t("set.2fa"))}</label></div>` : ""}
          <div><label class="fl">${esc(t("set.renewdays"))}</label><input class="input" type="number" id="sRD" value="${st.contract_renew_days ?? 75}" dir="ltr"></div>
          <div><label class="fl">${esc(t("set.hotel"))} (AR)</label><input class="input" id="sHA" value="${esc(st.hotel_name_ar)}"></div>
          <div><label class="fl">${esc(t("set.hotel"))} (EN)</label><input class="input" id="sHE" value="${esc(st.hotel_name_en)}" dir="ltr"></div>
        </div></div>
      <div class="card"><h3>✉ ${esc(t("set.emails"))}</h3>
        ${FEATURES.email ? `<p class="muted" style="margin-top:0">${esc(t("set.daily"))}</p>` : `<div class="note">${esc(t("set.email.off"))}</div>`}
        <label class="fl">${esc(t("set.owner"))}</label>
        <input class="input" type="email" id="sE" dir="ltr" placeholder="name@gmail.com" value="${esc(st.owner_email || "")}" ${isAdmin() ? "" : "disabled"}>
        <div class="note ok-note" style="margin-top:10px">🔒 ${esc(t("set.onlyme"))}</div>
        <div style="margin-top:10px"><button class="btn ghost" id="sTest" ${FEATURES.email ? "" : "disabled"}>${esc(t("set.test"))}</button> <span class="msg" id="sTm"></span></div></div>
    </div>
    <button class="btn" id="sSave">${esc(t("save"))}</button> <span class="msg" id="sm"></span>
    ${isAdmin() ? `<div class="card" style="margin-top:18px"><h3>💾 ${esc(t("sec.backup"))}</h3><p class="muted" style="margin-top:0">${esc(t("sec.backup.d"))}</p>
      <div class="key-in"><input class="input" id="bkCode" inputmode="numeric" maxlength="6" placeholder="${esc(t("sec.code"))}" dir="ltr" style="max-width:200px"><button class="btn" id="bkGo">⬇ ${esc(t("sec.backup.go"))}</button></div><p class="msg" id="bkMsg"></p>
      ${D.storage ? `<p class="muted small">${esc(t("sec.storage"))}: <b class="num">${(D.storage / 1048576).toFixed(0)} MB</b> / 512 MB ${D.storage > 400 * 1048576 ? `<span class="pill s-expired">${esc(t("sec.storage.warn"))}</span>` : ""}</p>` : ""}</div>` : ""}
    ${isAdmin() ? `<div class="card keys-card" style="margin-top:18px"><h3>🔑 ${esc(t("k.title"))}</h3><p class="muted" style="margin-top:0">${esc(t("k.desc"))}</p>
      <div class="key-row key-main"><div class="key-h"><b>✦ ${esc(t("k.gem"))}</b> <span id="kGeSt"></span></div>
        <ol class="key-steps"><li>${t("k.gem.1")}</li><li>${t("k.gem.2")}</li><li>${t("k.gem.3")}</li></ol>
        <div class="key-in"><input class="input" type="password" id="kGe" placeholder="AIza... / AQ...." dir="ltr" autocomplete="off"><button class="btn" id="kGeSave">${esc(t("k.save"))}</button><button class="btn ghost sm" id="kGeDel">${esc(t("k.remove"))}</button></div>
        <p class="muted small" style="margin:6px 0 0">🔒 ${esc(t("k.gem.priv"))}</p><p class="msg" id="kGeMsg"></p></div>
      <div class="key-row"><div class="key-h"><b>✦ ${esc(t("k.ai"))}</b> <span class="pill s-none">${esc(t("k.paid"))}</span> <span id="kAiSt"></span></div>
        <ol class="key-steps"><li>${t("k.ai.1")}</li><li>${t("k.ai.2")}</li><li>${t("k.ai.3")}</li></ol>
        <div class="key-in"><input class="input" type="password" id="kAi" placeholder="sk-ant-..." dir="ltr" autocomplete="off"><button class="btn" id="kAiSave">${esc(t("k.save"))}</button><button class="btn ghost sm" id="kAiDel">${esc(t("k.remove"))}</button></div><p class="msg" id="kAiMsg"></p></div>
      <div class="key-row"><div class="key-h"><b>✉ ${esc(t("k.email"))}</b> <span id="kReSt"></span></div>
        <ol class="key-steps"><li>${t("k.re.1")}</li><li>${t("k.re.2")}</li></ol>
        <div class="key-in"><input class="input" type="password" id="kRe" placeholder="re_..." dir="ltr" autocomplete="off"><button class="btn" id="kReSave">${esc(t("k.save"))}</button><button class="btn ghost sm" id="kReDel">${esc(t("k.remove"))}</button></div><p class="msg" id="kReMsg"></p></div>
    </div>` : ""}`;
  $("#bkGo")?.addEventListener("click", async () => {
    const m = $("#bkMsg"); m.className = "msg"; m.textContent = t("loading");
    try {
      const o = await api("/api/backup", { method: "POST", body: { code: $("#bkCode").value.trim() } });
      const wb = XLSX.utils.book_new();
      for (const [k, rows] of Object.entries(o.data)) {
        if (!Array.isArray(rows) || !rows.length) continue;
        const flat = rows.map((r) => Object.fromEntries(Object.entries(r).map(([a, v]) => [a, v && typeof v === "object" ? JSON.stringify(v) : v])));
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(flat), k.slice(0, 30));
      }
      XLSX.writeFile(wb, `HR-backup-${o.at.slice(0, 10)}.xlsx`);
      $("#bkCode").value = ""; m.className = "msg ok"; m.textContent = "✔ " + t("sec.backup.ok");
    } catch (e) { m.className = "msg err"; m.textContent = e.message; }
  });
  if (isAdmin()) {
    const pill = (src) => src ? `<span class="pill s-ok">✔ ${esc(t(src === "hosting" ? "k.on.host" : "k.on.site"))}</span>` : `<span class="pill s-expired">${esc(t("k.off"))}</span>`;
    api("/api/settings").then((o) => { $("#kGeSt").innerHTML = pill(o.keys?.gemini); $("#kAiSt").innerHTML = pill(o.keys?.ai); $("#kReSt").innerHTML = pill(o.keys?.email); }).catch(() => {});
    const saveKey = async (field, inp, msg, value) => {
      const m = $(msg); m.className = "msg"; m.textContent = t("k.checking");
      try {
        await api("/api/secrets", { method: "PUT", body: { [field]: value } });
        $(inp).value = ""; m.className = "msg ok"; m.textContent = value ? "✔ " + t("k.saved") : t("k.removed");
        const me = await api("/api/me"); FEATURES = me.features || FEATURES; route();
        toast(value ? "✔ " + t("k.saved") : t("k.removed"));
      } catch (e) { m.className = "msg err"; m.textContent = e.message; }
    };
    $("#kGeSave").onclick = () => $("#kGe").value.trim() && saveKey("gemini_key", "#kGe", "#kGeMsg", $("#kGe").value.trim());
    $("#kGeDel").onclick = () => confirm(t("confirm.delete")) && saveKey("gemini_key", "#kGe", "#kGeMsg", "");
    $("#kAiSave").onclick = () => $("#kAi").value.trim() && saveKey("anthropic_key", "#kAi", "#kAiMsg", $("#kAi").value.trim());
    $("#kReSave").onclick = () => $("#kRe").value.trim() && saveKey("resend_key", "#kRe", "#kReMsg", $("#kRe").value.trim());
    $("#kAiDel").onclick = () => confirm(t("confirm.delete")) && saveKey("anthropic_key", "#kAi", "#kAiMsg", "");
    $("#kReDel").onclick = () => confirm(t("confirm.delete")) && saveKey("resend_key", "#kRe", "#kReMsg", "");
  }
  $("#sSave").addEventListener("click", async () => {
    try {
      await api("/api/settings", { method: "PUT", body: { iqama: $("#sI").value, contracts: $("#sC").value, docs: $("#sD").value, ajeer: $("#sA").value, saudization_target: $("#sT").value, contract_autorenew: $("#sR").checked, ...($("#s2fa") ? { twofa_required: $("#s2fa").checked } : {}), contract_renew_days: $("#sRD").value, owner_email: $("#sE").value, hotel_name_ar: $("#sHA").value, hotel_name_en: $("#sHE").value } });
      toast(t("saved")); await refresh();
    } catch (e) { $("#sm").textContent = e.message; }
  });
  $("#sTest").addEventListener("click", async () => {
    const m = $("#sTm");
    try {
      await api("/api/settings", { method: "PUT", body: { owner_email: $("#sE").value } });
      const out = await api("/api/alerts", { method: "POST" });
      m.className = "msg ok"; m.textContent = `✔ ${out.count} → ${out.to.join(", ")}`;
    } catch (e) { m.className = "msg err"; m.textContent = e.message; }
  });
};

PAGES.users = async () => {
  $("#view").innerHTML = `${head(t("p.users"), "", `<button class="btn" id="uAdd">+ ${esc(t("u.add"))}</button>`)}<div class="card" id="tb"><div class="empty">${esc(t("loading"))}</div></div>`;
  const draw = (users) => dataTable($("#tb"), {
    id: "users", rows: users.map((u) => ({ ...u, id: u.id })), exportName: t("p.users"),
    cols: [{ k: "id", label: t("u.id"), num: true }, { k: "name", label: t("u.name") }, { k: "role", label: t("u.role"), get: (u) => t("role." + u.role) },
      { k: "hr_approver", label: t("u.hrapp"), get: (u) => (u.hr_approver ? "✔" : ""), render: (u) => (u.hr_approver ? `<span class="pill s-ok">✍️ ${esc(t("u.hrapp.y"))}</span>` : "") },
      { k: "twofa", label: t("sec.2fa"), get: (u) => (u.twofa ? "✔" : "✖"), render: (u) => `<span class="pill ${u.twofa ? "s-ok" : "s-near"}">${esc(u.twofa ? t("sec.on") : t("sec.pending"))}</span>${u.must_change ? ` <span class="pill s-none">${esc(t("sec.mustpw"))}</span>` : ""}` }],
    onRow: (u) => userForm(u, draw),
  });
  $("#uAdd").addEventListener("click", () => userForm(null, draw));
  draw((await api("/api/users")).users);
};

function userForm(u, draw) {
  const m = modal(`<header><h3>${esc(u ? t("edit") : t("u.add"))}</h3><button class="x" data-close>×</button></header>
    <div class="body"><div class="form-grid">
      <div><label class="fl">${esc(t("u.id"))}</label><input class="input" id="uid" value="${esc(u?.id || "")}" ${u ? "disabled" : ""} dir="ltr" inputmode="numeric"></div>
      <div><label class="fl">${esc(t("u.name"))}</label><input class="input" id="un" value="${esc(u?.name || "")}"></div>
      <div><label class="fl">${esc(t("u.role"))}</label><select class="input" id="ur">${["labor_viewer", "labor_editor", "apr_editor", "viewer", "editor", "admin"].map((r) => `<option value="${r}" ${u?.role === r ? "selected" : ""}>${esc(t("role." + r))}</option>`).join("")}</select></div>
      <div><label class="fl">${esc(t("u.pw"))}</label><input class="input" id="up" dir="ltr" autocomplete="new-password"></div>
      <label class="full" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="uhr" ${u?.hr_approver ? "checked" : ""}> ✍️ ${esc(t("u.hrapp.t"))}</label></div><p class="msg err" id="ue"></p></div>
    <footer>${u && u.id !== ME.id ? `<button class="btn danger sm" id="udel" style="margin-inline-end:auto">${esc(t("delete"))}</button>` : ""}${u?.twofa ? `<button class="btn ghost sm" id="u2fa">📱 ${esc(t("sec.reset2fa"))}</button>` : ""}${u && u.id !== ME.id ? `<button class="btn ghost sm" id="urel" title="${esc(t("sec.relogin.t"))}">🔄 ${esc(t("sec.relogin"))}</button>` : ""}<button class="btn ghost" data-close>${esc(t("cancel"))}</button><button class="btn" id="us">${esc(t("save"))}</button></footer>`, "sm");
  $("#uid", m.root).addEventListener("change", () => {
    const e = D.employees.find((x) => x.id_no === $("#uid", m.root).value.trim());
    if (e && !$("#un", m.root).value) $("#un", m.root).value = e.name_ar;
  });
  $("#us", m.root).addEventListener("click", async () => {
    try {
      const body = { id: u ? u.id : $("#uid", m.root).value.trim(), name: $("#un", m.root).value.trim(), role: $("#ur", m.root).value, hr_approver: $("#uhr", m.root).checked };
      if ($("#up", m.root).value) body.password = $("#up", m.root).value;
      draw((await api("/api/users", { method: "POST", body })).users);
      m.close(); toast(t("saved"));
    } catch (e) { $("#ue", m.root).textContent = e.message; }
  });
  $("#urel", m.root)?.addEventListener("click", async () => {
    if (!confirm(t("sec.relogin.q").replace("{n}", u.name))) return;
    try { draw((await api("/api/users", { method: "POST", body: { id: u.id, reset_login: true } })).users); m.close(); toast(t("saved")); } catch (e) { $("#ue", m.root).textContent = e.message; }
  });
  $("#u2fa", m.root)?.addEventListener("click", async () => {
    if (!confirm(t("sec.reset2fa.q"))) return;
    try { draw((await api("/api/users", { method: "POST", body: { id: u.id, reset2fa: true } })).users); m.close(); toast(t("saved")); } catch (e) { $("#ue", m.root).textContent = e.message; }
  });
  $("#udel", m.root)?.addEventListener("click", async () => {
    if (!confirm(t("confirm.delete"))) return;
    try { draw((await api("/api/users", { method: "DELETE", body: { id: u.id } })).users); m.close(); } catch (e) { $("#ue", m.root).textContent = e.message; }
  });
}

const TR_ENT = { employees: "p.employees", documents: "p.documents", dependents: "p.dependents", insurance: "p.insurance", tasks: "p.tasks", leaves: "p.leaves", movements: "p.movements", appraisals: "p.appraisals", attachments: "files", jobs: "r.jobs", applicants: "r.applicants", saud_rules: "s.rules" };
PAGES.trash = async () => {
  $("#view").innerHTML = `${head(t("p.trash"), t("tr.desc"))}<div class="card" id="tb"><div class="empty">${esc(t("loading"))}</div></div>`;
  const rows = (await api("/api/trash")).rows;
  if (!rows.length) { $("#tb").innerHTML = `<p class="muted">${esc(t("tr.none"))}</p>`; return; }
  if (isAdmin()) {
    $(".page-head .acts", $("#view"))?.insertAdjacentHTML("afterbegin", `<button class="btn danger" id="emptyTrash" title="${esc(t("tr.empty.t"))}">🗑 ${esc(t("tr.empty"))}</button>`);
    $("#emptyTrash")?.addEventListener("click", async () => {
      const n = rows.length >= 500 ? "500+" : rows.length;
      if (!confirm(t("tr.empty.q").replace("{n}", n))) return;
      try { const r = await api("/api/trash?all=1", { method: "DELETE", body: {} }); toast(t("tr.emptied").replace("{n}", r.purged)); await reload(); renderNav(); route(); } catch (e) { toast(e.message, true); }
    });
  }
  dataTable($("#tb"), {
    id: "trash", rows, exportName: t("p.trash"),
    cols: [
      { k: "deleted_at", label: t("a.at"), num: true, render: (r) => esc(new Date(r.deleted_at).toLocaleString(L() === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn")) },
      { k: "entity", label: t("tr.entity"), get: (r) => t(TR_ENT[r.entity] || r.entity) },
      { k: "label", label: f("name"), render: (r) => `<b>${esc(r.label || "#" + r.entity_id)}</b>${r.extra_count ? `<br><small class="muted">${esc(t("tr.with").replace("{n}", r.extra_count))}</small>` : ""}` },
      { k: "deleted_by", label: t("tr.by") },
      { k: "act", label: "", noExport: true, get: () => "", render: (r) => canEdit() ? `<span class="row-acts"><button class="btn success sm" data-rest="${r.id}">↩ ${esc(t("tr.restore"))}</button>${isAdmin() ? `<button class="btn ghost sm" data-purge="${r.id}">✕ ${esc(t("tr.purge"))}</button>` : ""}</span>` : "" },
    ],
    chipGet: (r) => t(TR_ENT[r.entity] || r.entity),
    afterDraw: (root) => {
      $$("[data-rest]", root).forEach((b) => b.addEventListener("click", async () => {
        try { await api("/api/trash", { method: "POST", body: { id: +b.dataset.rest } }); toast(t("tr.restored")); await reload(); renderNav(); route(); } catch (e) { toast(e.message, true, 6000); }
      }));
      $$("[data-purge]", root).forEach((b) => b.addEventListener("click", async () => {
        if (!confirm(t("confirm.delete"))) return;
        try { await api("/api/trash", { method: "DELETE", body: { id: +b.dataset.purge } }); toast(t("deleted")); route(); } catch (e) { toast(e.message, true); }
      }));
    },
  });
};

PAGES.audit = async () => {
  $("#view").innerHTML = `${head(t("p.audit"), "")}<div class="card" id="tb"><div class="empty">${esc(t("loading"))}</div></div>`;
  const rows = (await api("/api/audit")).rows;
  dataTable($("#tb"), {
    id: "audit", rows, exportName: t("p.audit"),
    cols: [
      { k: "at", label: t("a.at"), num: true, get: (r) => r.at, render: (r) => esc(new Date(r.at).toLocaleString(L() === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn")) },
      { k: "user_name", label: t("a.user") },
      { k: "action", label: t("a.action"), get: (r) => actLabel(r.action) },
      { k: "entity", label: t("a.entity"), get: (r) => [r.entity, r.entity_id].filter(Boolean).join(" #") },
      { k: "details", label: t("details"), wrap: true, get: (r) => (r.details ? JSON.stringify(r.details).slice(0, 200) : "") },
    ],
    chipGet: (r) => actLabel(r.action),
  });
};


// ================= WELCOME / QUICK ADD =================
function welcome() {
  const h = new Date().getHours();
  const first = String(ME.name || "").split(" ")[0];
  return `<div class="welcome"><div><h2>${esc(t(h < 12 ? "welcome.morning" : "welcome.evening"))}${L() === "en" ? "," : "،"} ${esc(first)} 👋</h2><p>${esc(t("welcome.sub"))}</p></div>
    <div class="welcome-date">${esc(new Date().toLocaleDateString(L() === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn", { weekday: "long", day: "numeric", month: "long", year: "numeric" }))}</div></div>`;
}

function setupQuickAdd() {
  if (!canEdit() || aprRole()) return;
  const wrap = document.createElement("div");
  wrap.className = "fab no-print";
  wrap.innerHTML = `<div class="fab-menu hidden">
      ${laborOnly() ? "" : `<button data-q="staff">👤 ${esc(t("p.employees"))}</button>`}
      <button data-q="labor">👷 ${esc(t("p.labor"))}</button>
      <button data-q="doc">📄 ${esc(t("doc.add"))}</button>
      ${laborOnly() ? "" : `<button data-q="move">↕ ${esc(t("mv.add"))}</button>
      <button data-q="app">🧑‍💼 ${esc(t("r.app.add"))}</button>`}
    </div><button class="fab-btn" title="${esc(t("quick.add"))}">+</button>`;
  document.body.appendChild(wrap);
  const menu = $(".fab-menu", wrap);
  $(".fab-btn", wrap).addEventListener("click", () => menu.classList.toggle("hidden"));
  document.addEventListener("click", (e) => { if (!e.target.closest(".fab")) menu.classList.add("hidden"); });
  const today = new Date().toISOString().slice(0, 10);
  const go = {
    staff: () => openForm("employees", null, { form: "staff", preset: { kind: "staff", status: "active" }, title: `${t("add")} — ${t("p.employees")}` }),
    labor: () => openForm("employees", null, { form: "labor", preset: { kind: "labor", status: "active" }, title: `${t("add")} — ${t("p.labor")}` }),
    doc: () => openForm("documents", null, { title: t("doc.add") }),
    move: () => openForm("movements", null, { preset: { move_date: today }, title: t("mv.add") }),
    app: () => openForm("applicants", null, { preset: { stage: "new" }, title: t("r.app.add") }),
  };
  $$("[data-q]", wrap).forEach((b) => b.addEventListener("click", () => { menu.classList.add("hidden"); go[b.dataset.q](); }));
}

// ================= MOVEMENTS =================
PAGES.movements = () => {
  $("#view").innerHTML = `${head(t("p.movements"), "", `${canEdit() ? `<button class="btn" id="addMv">+ ${esc(t("mv.add"))}</button>` : ""}<button class="btn ghost" data-act="print">${esc(t("print"))}</button>`)}<div class="card" id="tb"></div>`;
  $("#addMv")?.addEventListener("click", () => openForm("movements", null, { preset: { move_date: new Date().toISOString().slice(0, 10) }, title: t("mv.add") }));
  dataTable($("#tb"), {
    id: "moves", rows: D.movements.filter((x) => EMP.has(x.employee_id)), exportName: t("p.movements"),
    cols: [
      { k: "move_date", label: f("move_date"), num: true },
      { k: "emp", label: f("employee_id"), get: (x) => empName(EMP.get(x.employee_id)), render: (x) => `<b>${esc(empName(EMP.get(x.employee_id)))}</b>` },
      { k: "type", label: f("move_type"), get: (x) => t("mv." + x.move_type) },
      { k: "from_value", label: f("from_value") },
      { k: "to_value", label: f("to_value") },
      { k: "notes", label: f("notes"), wrap: true },
    ],
    chipGet: (x) => t("mv." + x.move_type),
    onRow: (x) => openForm("movements", D.movements.find((m) => m.id === x.id)),
  });
};

// ================= APPRAISALS (e-signature) =================
const signLink = (tok) => `${location.origin}/s/${encodeURIComponent(tok)}`;
const aprPill = (s) => `<span class="pill ${s === "completed" ? "s-ok" : s === "employee" ? "s-info" : "s-near"}">${esc(APR_STATUS[s]?.[L() === "en" ? 1 : 0] || s)}</span>`;
const bil = (m, k) => (m[k] ? m[k][L() === "en" ? 1 : 0] : "—");

function aprTable(rows, withEmp = true) {
  if (!rows.length) return `<p class="muted">${esc(t("apr.none"))}</p>`;
  const dec = rows.some((a) => a.purpose !== "performance");
  return `<div class="tbl compact apr-tbl"><table><thead><tr>${withEmp ? `<th>${esc(f("employee_id"))}</th>` : ""}<th>${esc(t("apr.period"))}</th><th>${esc(t("apr.manager"))}</th><th>${esc(f("status"))}</th><th class="num">${esc(t("apr.score"))}</th>${dec ? `<th>${esc(t("apr.decision"))}</th>` : ""}<th class="no-print"></th></tr></thead><tbody>
    ${rows.map((a) => {
      const perf = a.purpose === "performance", ackOpen = perf && a.status === "completed" && !a.employee_signed_at;
      const tok = a.status === "manager" ? a.token_mgr : a.status === "employee" || ackOpen ? a.token_emp : null;
      return `<tr>${withEmp ? `<td><b>${esc(empName(EMP.get(a.employee_id)))}</b><br><small class="muted">${esc(EMP.get(a.employee_id)?.job_title || "")}</small></td>` : ""}
      <td>${esc(a.period || "—")}</td><td>${esc(a.manager_name || "")}</td><td class="apr-st">${aprPill(a.status)}${perf && a.status === "completed" ? (a.employee_signed_at ? ` <span class="pill s-ok">✍️ ${esc(t("apr.ack.ok"))}</span>` : ` <span class="pill">${esc(t("apr.ack.opt"))}</span>`) : ""}${!perf && a.status === "completed" ? (a.hr_signed_at ? ` <span class="pill s-ok" title="${esc(a.hr_name || "")}">✍️ ${esc(t("apr.hr.ok"))}</span>` : ` <span class="pill s-near">${esc(t("apr.hr.wait"))}</span>`) : ""}</td>
      <td class="num">${a.total != null ? esc(a.total) + "%" : "—"}<br><small class="muted">${esc(a.grade ? bil(GRADES, a.grade) : "")}</small></td>
      ${dec ? `<td>${a.purpose === "performance" ? `<span class="pill">${esc(t("apr.perf"))}</span>` : `<span class="dec-t ${esc(a.decision || "")}">${esc(a.decision ? bil(DECISIONS, a.decision) : "—")}</span>`}</td>` : ""}
      <td class="no-print apr-acts"><span class="row-acts">
        ${tok ? `<button class="btn sm" data-aprlink="${a.id}" data-tok="${esc(tok)}" data-st="${a.status === "manager" ? "manager" : "employee"}">🔗 ${esc(t(a.status === "manager" ? "apr.sendmgr" : "apr.sendemp"))}</button>` : ""}
        ${a.status !== "manager" && canEdit() ? `<button class="btn ghost sm" data-aprrepeat="${a.id}" title="${esc(t("apr.repeat.t"))}" aria-label="${esc(t("apr.repeat"))}">↻</button>` : ""}
        ${a.status !== "manager" ? `<button class="btn ghost sm" data-aprview="${a.id}">📄 ${esc(t("apr.view"))}</button>` : ""}
        ${canEdit() ? `<button class="btn ghost sm" data-aprdel="${a.id}" title="${esc(t("delete"))}">✕</button>` : ""}</span></td></tr>`;
    }).join("")}</tbody></table></div>`;
}

function bindApr(root, before = () => {}) {
  $$("[data-aprlink]", root).forEach((b) => b.addEventListener("click", () => { before(); shareLink(+b.dataset.aprlink, b.dataset.tok, b.dataset.st); }));
  $$("[data-aprview]", root).forEach((b) => b.addEventListener("click", () => { before(); viewAppraisal(+b.dataset.aprview); }));
  $$("[data-aprrepeat]", root).forEach((b) => b.addEventListener("click", () => {
    const a = (D.appraisals || []).find((x) => x.id === +b.dataset.aprrepeat);
    // Same employee, type, manager, period and form; the earlier appraisal stays as it is.
    if (a) { before(); newAppraisal(a.employee_id, { purpose: a.purpose || "renewal", manager_name: a.manager_name, manager_title: a.manager_title, period: a.period, criteria_set: a.criteria_set }); }
  }));
  $$("[data-aprdel]", root).forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(t("confirm.delete"))) return;
    try { await api("/api/appraisals", { method: "DELETE", body: { id: +b.dataset.aprdel } }); before(); toast(t("deleted")); await refresh(); } catch (e) { toast(e.message, true); }
  }));
}

function shareLink(id, tok, stage) {
  const a = (D.appraisals || []).find((x) => x.id === id);
  const e = EMP.get(a?.employee_id);
  const link = signLink(tok);
  const who = stage === "manager" ? (a?.manager_name || "") : empName(e);
  const perf = a?.purpose === "performance", en = L() === "en";
  const to = stage === "manager" ? mgrRec(a?.manager_name) : e; // WhatsApp / e-mail straight to that person when known
  const num = waNum(to?.mobile), mail = String(to?.email || "").trim();
  const msg = stage === "manager" ? aprMgrMsg([a], to, who, perf, en, [link]) : perf ? perfEmpMsg(a, e, link, en) : empSignMsg(e, link);
  const m = modal(`<header><h3>🔗 ${esc(t(stage === "manager" ? "apr.sendmgr" : "apr.sendemp"))} — ${esc(who)}</h3><button class="x" data-close>×</button></header>
    <div class="body"><p class="muted" style="margin-top:0">${esc(t("apr.linkhelp"))}</p>
      <input class="input" readonly value="${esc(link)}" style="direction:ltr" id="lnk">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
        <button class="btn" id="lcp">📋 ${esc(t("apr.copy"))}</button>
        <a class="btn ghost" target="_blank" rel="noopener" href="https://wa.me/${num}?text=${encodeURIComponent(msg)}">💬 WhatsApp${num ? ` <bdi dir="ltr">${esc(to.mobile)}</bdi>` : ""}</a>
        ${num ? `<a class="btn ghost" href="sms:+${num}?&body=${encodeURIComponent(msg)}">✉️ SMS</a>` : ""}
        <a class="btn ghost" href="mailto:${encodeURIComponent(mail)}?subject=${encodeURIComponent((perf ? (en ? "Performance Appraisal — " : "تقييم الأداء الدوري — ") : en ? "Performance appraisal & contract renewal — " : "تقييم الأداء وتجديد العقد — ") + empName(e))}&body=${encodeURIComponent(msg)}"${mail ? ` title="${esc(mail)}"` : ""}>✉️ ${esc(t("apr.email"))}</a>
        <a class="btn ghost" target="_blank" rel="noopener" href="${esc(link)}">↗ ${esc(t("apr.open"))}</a>
        ${canEdit() ? `<button class="btn ghost" id="lnew">↻ ${esc(t("apr.renew"))}</button>` : ""}
      </div><p class="muted small">${esc(t("apr.expires"))}: ${esc(fmtDate(a?.expires_at))}</p></div>`);
  $("#lcp", m.root).onclick = () => { navigator.clipboard?.writeText(link); $("#lnk", m.root).select(); toast("✔ " + t("apr.copied")); };
  $("#lnew", m.root)?.addEventListener("click", async () => {
    try { const o = await api("/api/appraisals", { method: "PUT", body: { id } }); m.close(); await refresh(); shareLink(id, o.token_mgr || o.token_emp, stage); } catch (err) { toast(err.message, true); }
  });
}

// Saudi mobile → international digits for wa.me / sms: (05XXXXXXXX, 5XXXXXXXX, 9665XXXXXXXX → 9665XXXXXXXX).
const waNum = (m) => { const d = String(m || "").replace(/\D/g, "").replace(/^00/, "").replace(/^966/, "").replace(/^0/, ""); return /^5\d{8}$/.test(d) ? "966" + d : ""; };
// The manager's own record (by the name on the appraisal), for their mobile / e-mail / title.
const mgrRec = (name) => { const n = String(name || "").trim(); return n ? (D.employees || []).find((e) => e.status !== "left" && [e.name_ar, e.name_en].some((x) => x && x.trim() === n)) || null : null; };
// Salutation: Eng. / Chef by job title, Ms. / Mr. by gender (Arabic: م. / الشيف / أ.).
const salute = (p, name, en) => {
  const title = String(p?.job_title || "").toLowerCase(), first = String((en && p?.name_en) || name || "").trim().split(/\s+/)[0];
  if (!p) return en ? name : `أ. ${name}`;
  if (/engineer/.test(title)) return en ? `Eng. ${first}` : `م. ${name}`;
  if (/chef/.test(title)) return en ? `Chef ${first}` : `الشيف ${name}`;
  return en ? `${p.gender === "أنثى" ? "Ms." : "Mr."} ${first}` : `أ. ${name}`;
};
// Department in the message language (departments are stored in Arabic; a few came in English).
const DEPT_EN = { "الصيانة": "Engineering", "المطبخ الرئيسي": "Main Kitchen", "المكتب الأمامي": "Front Office", "التدبير الفندقي": "Housekeeping", "الأغذية والمشروبات": "Food & Beverage",
  "المالية": "Finance", "المالية والمشتريات": "Finance & Procurement", "المبيعات والتسويق": "Sales & Marketing", "الموارد البشرية": "Human Resources", "الحجوزات": "Reservations",
  "تقنية المعلومات": "IT", "الإدارة العليا": "Executive Office", "الأمن والسلامة": "Security & Safety", "مغسلة النزلاء": "Guest Laundry", "الستيوارد": "Stewarding",
  "مطعم الموظفين": "Staff Dining", "سكن الموظفين": "Staff Housing" };
const deptIn = (d, en) => {
  d = String(d || "").trim();
  if (en) { const x = DEPT_EN[d] || d; return /[؀-ۿ]/.test(x) ? "" : x; }
  return Object.keys(DEPT_EN).find((k) => DEPT_EN[k].toLowerCase() === d.toLowerCase()) || d;
};
// Appraisal & renewal messages (WhatsApp / SMS / e-mail): short and formal, in the site language.
// Every manager message asks for a face-to-face talk with the employee about the result.
const perfDear = (p, name, en) => (en ? `Dear ${salute(p, name, true)},` : `السلام عليكم ورحمة الله وبركاته،\n${salute(p, name, false)} ${p?.gender === "أنثى" ? "المحترمة" : "المحترم"}،`);
const perfSign = (en) => (en ? "Best regards,\nTalent & Culture — Novotel Al Madinah" : "مع الشكر والتقدير،\nإدارة الموارد البشرية — نوفوتيل المدينة المنورة");
const perfUntil = (list) => { const d = list.map((a) => a?.expires_at).filter(Boolean).sort()[0]; return d ? fmtDate(d) : ""; };
const aprUntil = (list, en) => {
  const d = perfUntil(list), many = list.length > 1;
  return d ? (en ? `The link${many ? "s are" : " is"} valid until ${d}.` : `${many ? "الروابط صالحة" : "الرابط صالح"} حتى ${d}.`) : "";
};
const aprTask = (perf, en) => (perf
  ? (en ? "the regular performance appraisal (no contract-renewal decision)" : "تقييم الأداء الدوري (دون قرار تجديد العقد)")
  : (en ? "the performance appraisal and contract-renewal decision" : "تقييم الأداء وقرار تجديد العقد"));
// The face-to-face talk; many = several employees, f = the one employee is female.
const aprMeet = (perf, en, many, f) => {
  if (en) {
    const o = many ? "them" : f ? "her" : "him";
    return `After the appraisal, please meet ${many ? "each employee" : o} face to face to discuss the result, the criteria, and ${many ? "their" : f ? "her" : "his"} strengths and areas for improvement, then ${perf ? `share the appraisal link with ${o}` : `have ${o} sign the appraisal`}.`;
  }
  const h = !many && f ? "ها" : "ه";
  return `وبعد التقييم، نأمل الجلوس مع ${many ? "كل موظف" : f ? "الموظفة" : "الموظف"} وجهًا لوجه لمناقشة النتيجة والمعايير ونقاط القوة والضعف، ثم ${perf ? `مشاركت${h} رابط التقييم للاطلاع` : `توقيع${h} على التقييم`}.`;
};
// To a manager: one or several employees, each with their link.
const aprMgrMsg = (list, boss, name, perf, en, links = []) => {
  const many = list.length > 1, e0 = EMP.get(list[0]?.employee_id), f = !many && e0?.gender === "أنثى";
  const per = perf && !many && list[0]?.period ? (en ? ` for the period ${list[0].period}` : ` لفترة ${list[0].period}`) : "";
  const items = list.map((a, i) => { const e = EMP.get(a.employee_id); return `${many ? `${i + 1}. ` : ""}${empName(e)}${e?.job_title ? ` — ${e.job_title}` : ""}\n${links[i] || signLink(a.token_mgr)}`; }).join("\n\n");
  const intro = en
    ? `Kindly complete ${aprTask(perf, true)}${per}${per ? "," : ""} ${many ? "for the following team members, using each employee's link" : "for the following team member"}:`
    : `نأمل إكمال ${aprTask(perf, false)}${per} ${many ? "لأعضاء فريقكم التالية أسماؤهم، عبر رابط كل موظف" : f ? "للموظفة التالية" : "للموظف التالي"}:`;
  return [perfDear(boss, name, en), `${intro}\n${items}`, [aprMeet(perf, en, many, f), aprUntil(list, en)].filter(Boolean).join("\n"), perfSign(en)].join("\n\n");
};
// To the employee (regular appraisal): view it; comments and signature are optional.
const perfEmpMsg = (a, e, link, en) => {
  const per = a?.period ? (en ? ` for ${a.period}` : ` لفترة ${a.period}`) : "";
  const body = en
    ? `Your regular performance appraisal${per} is complete, and your line manager will discuss it with you face to face. You can view it and add your comments (optional) here:\n${link}`
    : `اكتمل تقييم أدائك الدوري${per}، وسيناقشه معك مديرك المباشر وجهًا لوجه. يمكنك الاطلاع عليه وإضافة ملاحظاتك (اختياري) عبر الرابط:\n${link}`;
  return [perfDear(e, (en ? e?.name_en : e?.name_ar) || empName(e), en), [body, aprUntil([a], en)].filter(Boolean).join("\n"), perfSign(en)].join("\n\n");
};
// To the employee (renewal): bilingual and short; review and sign after the talk with the manager.
const empSignMsg = (e, link) => {
  const ar = e?.name_ar || e?.name_en || "", en = e?.name_en || e?.name_ar || "";
  return `السلام عليكم ${salute(e, ar, false)}،\nتقييم أدائك وقرار تجديد عقدك جاهزان للاطلاع والتوقيع، بعد مناقشتهما مع مديرك المباشر وجهًا لوجه.\n\nDear ${salute(e, en, true)},\nYour performance appraisal and contract-renewal decision are ready to review and sign, after you discuss them face to face with your line manager.\n\n${link}\n\nإدارة الموارد البشرية — نوفوتيل المدينة المنورة\nTalent & Culture — Novotel Al Madinah`;
};
// Every appraisal waiting for the employee: name, mobile, link, and WhatsApp / SMS straight to their number.
function employeeMessages(kind = "renewal") {
  const want = (a) => (kind === "performance" ? a.purpose === "performance" && a.status === "completed" && !a.employee_signed_at : a.purpose !== "performance" && a.status === "employee");
  const list = (D.appraisals || []).filter((a) => want(a) && a.token_emp && EMP.has(a.employee_id))
    .sort((x, y) => String(x.manager_name || "").localeCompare(String(y.manager_name || "")) || empName(EMP.get(x.employee_id)).localeCompare(empName(EMP.get(y.employee_id))));
  if (!list.length) return toast(t("apr.none"), true);
  const rows = list.map((a) => { const e = EMP.get(a.employee_id), link = signLink(a.token_emp); return { a, e, link, num: waNum(e?.mobile), msg: kind === "performance" ? perfEmpMsg(a, e, link, L() === "en") : empSignMsg(e, link) }; });
  const all = rows.map((r, i) => `${i + 1}. ${empName(r.e)} — ${r.e?.mobile || "—"}\n${r.link}`).join("\n\n");
  let group = "";
  const m = modal(`<header><h3>📱 ${esc(t(kind === "performance" ? "apr.empmsg.opt" : "apr.empmsg"))} (${rows.length})</h3><button class="x" data-close>×</button></header>
    <div class="body"><p class="muted" style="margin-top:0">${esc(t("apr.empmsg.t"))}</p>
      <div style="margin-bottom:10px"><button class="btn" id="emAll">📋 ${esc(t("apr.empmsg.all"))}</button></div>
      <div class="tbl compact"><table class="em-tbl"><thead><tr><th>${esc(f("employee_id"))}</th><th>${esc(t("apr.mobile"))}</th><th></th></tr></thead><tbody>
      ${rows.map((r, i) => {
        const g = r.a.manager_name !== group ? `<tr class="em-grp"><td colspan="3">${esc(r.a.manager_name || "")}</td></tr>` : "";
        group = r.a.manager_name;
        return `${g}<tr><td><b>${esc(empName(r.e))}</b><br><small class="muted">${esc(r.e?.job_title || "")}</small></td>
          <td><bdi dir="ltr">${esc(r.e?.mobile || "—")}</bdi></td>
          <td style="white-space:nowrap">${r.num ? `<a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/${r.num}?text=${encodeURIComponent(r.msg)}">💬 WhatsApp</a>
            <a class="btn ghost sm" href="sms:+${r.num}?&body=${encodeURIComponent(r.msg)}">✉️ SMS</a>` : `<span class="pill s-near">${esc(t("apr.nomobile"))}</span>`}
            <button class="btn ghost sm" data-cp="${i}">📋</button></td></tr>`;
      }).join("")}</tbody></table></div></div>`, "wide");
  $("#emAll", m.root).onclick = () => { navigator.clipboard?.writeText(all); toast("✔ " + t("apr.copied")); };
  m.root.querySelectorAll("[data-cp]").forEach((b) => (b.onclick = () => { navigator.clipboard?.writeText(rows[+b.dataset.cp].msg); toast("✔ " + t("apr.copied")); }));
}

// One message to a manager with every appraisal link waiting for him (email, WhatsApp or copy).
function managerMail(kind = "renewal") {
  const pending = (D.appraisals || []).filter((a) => a.status === "manager" && a.token_mgr && EMP.has(a.employee_id) && (kind === "performance") === (a.purpose === "performance"));
  const byMgr = {};
  for (const a of pending) (byMgr[(a.manager_name || "").trim()] ||= []).push(a);
  const names = Object.keys(byMgr).sort((x, y) => byMgr[y].length - byMgr[x].length);
  if (!names.length) return toast(t("apr.none"), true);
  const m = modal(`<header><h3>✉️ ${esc(t("apr.mgrmail"))}</h3><button class="x" data-close>×</button></header>
    <div class="body"><label class="fl">${esc(t("apr.manager"))}</label>
      <select class="input" id="mmSel">${names.map((n) => `<option value="${esc(n)}">${esc(n)} (${byMgr[n].length})</option>`).join("")}</select>
      <textarea class="input" id="mmTxt" rows="14" style="margin-top:10px;font-size:13px"></textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <button class="btn" id="mmCp">📋 ${esc(t("apr.copy"))}</button>
        <a class="btn ghost" id="mmMail" href="#">✉️ ${esc(t("apr.email"))}</a>
        <a class="btn ghost" id="mmWa" target="_blank" rel="noopener" href="#">💬 WhatsApp</a></div>
      <p class="muted small" id="mmTo"></p></div>`, "wide");
  const draw = () => {
    const name = $("#mmSel", m.root).value, list = byMgr[name] || [];
    const boss = mgrRec(name), perf = kind === "performance";
    const en = L() === "en";
    const msg = aprMgrMsg(list, boss, name, perf, en);
    const subject = perf ? (list.length === 1 ? (en ? "Performance Appraisal — " : "تقييم الأداء الدوري — ") + empName(EMP.get(list[0].employee_id)) : en ? `Performance Appraisals — ${list.length} team members` : `تقييم الأداء الدوري لأعضاء فريقكم (${list.length})`) : en ? "Performance appraisal & contract renewal" : "تقييم الأداء وتجديد العقود";
    $("#mmTxt", m.root).value = msg;
    $("#mmMail", m.root).href = `mailto:${encodeURIComponent(boss?.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(msg)}`;
    $("#mmWa", m.root).href = `https://wa.me/${waNum(boss?.mobile)}?text=${encodeURIComponent(msg)}`;
    const dest = [boss?.email, waNum(boss?.mobile) ? boss.mobile : ""].filter(Boolean).join(" • ");
    $("#mmTo", m.root).textContent = dest ? `${t("apr.mgrmail.to")}: ${dest}` : "";
  };
  $("#mmSel", m.root).onchange = draw;
  $("#mmCp", m.root).onclick = () => { navigator.clipboard?.writeText($("#mmTxt", m.root).value); toast("✔ " + t("apr.copied")); };
  draw();
}

async function viewAppraisal(id) {
  try {
    const v = await api("/api/appraisals?id=" + id);
    const canHr = v.status === "completed" && !v.hr_signed_at && !!ME?.hr_approver;
    const m = modal(`<header><h3>📄 ${esc(t("p.appraisals"))} — ${esc(v.employee.name_ar)}</h3><div style="display:flex;gap:6px"><button class="btn sm" id="aprPr">🖨 ${esc(t("apr.pdf"))}</button><button class="x" data-close>×</button></div></header>
      <div class="body">${renderDoc(v)}
      ${v.status === "completed" && !v.hr_signed_at && !canHr ? `<p class="muted small no-print">✍️ ${esc(t("apr.hr.only"))}</p>` : ""}
      ${canHr ? `<div class="card no-print hr-sign"><h3>✍️ ${esc(t("apr.hr.title"))}</h3><p class="muted small">${esc(t("apr.hr.desc").replace("{n}", ME?.name || ""))}</p>
        <div class="sig-area"><canvas id="hrSig"></canvas><span class="sig-ph" id="hrPh">${esc(t("apr.hr.here"))}</span></div>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><button class="btn ghost sm" id="hrClr">${esc(t("apr.hr.clear"))}</button><label class="btn ghost sm" for="hrUpl" style="cursor:pointer">📷 ${esc(t("apr.upload"))}</label><input type="file" id="hrUpl" accept="image/*" hidden><button class="btn" id="hrGo">✔ ${esc(t("apr.hr.go"))}</button></div></div>` : ""}</div>`, "wide");
    $("#aprPr", m.root).onclick = () => printModal(m);
    if (canHr) {
      const pad = sigPad($("#hrSig", m.root), (has) => { $("#hrPh", m.root).style.display = has ? "none" : ""; });
      $("#hrClr", m.root).onclick = () => pad.clear();
      $("#hrUpl", m.root).onchange = async (ev) => { const f = ev.target.files?.[0]; ev.target.value = ""; try { if (f) await pad.load(f); } catch { toast(t("apr.upload.bad"), true); } };
      $("#hrGo", m.root).onclick = async () => {
        if (pad.empty()) return toast(t("apr.hr.need"), true);
        try {
          await api("/api/appraisals", { method: "PATCH", body: { id, sig: pad.get() } });
          toast("✔ " + t("apr.hr.done")); m.close(); await refresh(); viewAppraisal(id);
        } catch (e) { toast(e.message, true); }
      };
    }
  } catch (e) { toast(e.message, true); }
}

function newAppraisal(empId, pre = {}) {
  const y = new Date().getFullYear();
  const m = modal(`<header><h3>+ ${esc(t("apr.new"))}</h3><button class="x" data-close>×</button></header>
    <div class="body"><form id="afrm" class="form-grid">
      <label>${esc(f("employee_id"))} *<select class="input" name="employee_id" required><option value=""></option>${OPTS.employee_id().map(([v, l]) => `<option value="${v}" ${String(empId) === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
      <label>${esc(t("apr.period"))}<input class="input" name="period" value="${esc(pre.period || y)}"></label>
      <label>${esc(t("apr.kind"))}<select class="input" name="purpose"><option value="renewal">${esc(t("apr.renewal"))}</option><option value="performance" ${pre.purpose === "performance" ? "selected" : ""}>${esc(t("apr.perf"))}</option></select></label>
      <label>${esc(t("apr.manager"))} *<input class="input" name="manager_name" required value="${esc(pre.manager_name || "")}"></label>
      <label>${esc(t("apr.mtitle"))}<input class="input" name="manager_title" value="${esc(pre.manager_title || "")}"></label>
      <label class="full">${esc(t("apr.set"))}<select class="input" name="criteria_set">${Object.entries(CRITERIA_SETS).map(([k, s]) => `<option value="${k}">${esc(L() === "en" ? s.en : s.ar)}</option>`).join("")}</select></label>
      <div class="full apr-crit" id="aCrit"></div>
    </form><p class="muted small">${esc(t("apr.flow"))}</p><p class="msg err" id="aerr"></p></div>
    <footer><button class="btn ghost" data-close>${esc(t("cancel"))}</button><button class="btn" id="asave">${esc(t("apr.create"))}</button></footer>`);
  // Accor «Future Leaders» + the employee's department criteria by default; HR can pick another set.
  const sel = $('[name="criteria_set"]', m.root), empSel = $('[name="employee_id"]', m.root);
  const showCrit = () => {
    const s = CRITERIA_SETS[sel.value];
    const extra = (c) => (s.accor ? ` <span class="muted small">— ${esc(ACCOR_GROUPS[c.group]?.[L() === "en" ? 1 : 0] || "")} • ★1–4</span>` : ` <span class="muted small">(${c.w})</span>`);
    $("#aCrit", m.root).innerHTML = `<b>${esc(t("apr.crit"))}</b><ol>${s.criteria.map((c) => `<li>${esc(L() === "en" ? c.en : c.ar)}${extra(c)}</li>`).join("")}</ol>`;
  };
  // The manager (and title) of the department's latest appraisal is filled in, unless HR typed their own.
  const mIn = $('[name="manager_name"]', m.root), tIn = $('[name="manager_title"]', m.root);
  let autoM = "", autoT = "";
  const deptMgr = (dept) => (D.appraisals || []).filter((a) => a.manager_name && dept && EMP.get(a.employee_id)?.department === dept)
    .sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || "")) || y.id - x.id)[0];
  const autoMgr = (e) => {
    const last = e && deptMgr(e.department);
    if (!last || (mIn.value.trim() && mIn.value !== autoM)) return;
    mIn.value = autoM = last.manager_name;
    if (!tIn.value.trim() || tIn.value === autoT) tIn.value = autoT = last.manager_title || "";
  };
  const autoSet = () => { const e = EMP.get(+empSel.value); sel.value = e ? defaultSetFor(e.department, e.job_title) : "accor"; showCrit(); autoMgr(e); };
  empSel.addEventListener("change", autoSet);
  sel.addEventListener("change", showCrit);
  autoSet();
  if (CRITERIA_SETS[pre.criteria_set]) { sel.value = pre.criteria_set; showCrit(); }
  $("#asave", m.root).onclick = async () => {
    const frm = $("#afrm", m.root);
    if (!frm.reportValidity()) return;
    try {
      const o = await api("/api/appraisals", { method: "POST", body: Object.fromEntries(new FormData(frm).entries()) });
      m.close(); await refresh(); shareLink(o.id, o.token_mgr, "manager");
    } catch (e) { $("#aerr", m.root).textContent = e.message; }
  };
}

// Every finished appraisal approved by HR → one PDF per employee (the same document as 🖨), in one ZIP:
// «تجديد العقود/<القسم>/<الاسم - الرقم>.pdf» and «التقييم العادي/…», plus a CSV summary of all appraisals
// (including the ones not finished or not approved yet, which get no PDF). Runs in the browser only.
async function appraisalsZip() {
  const en = L() === "en";
  const all = (D.appraisals || []).filter((a) => EMP.has(a.employee_id));
  // Only finished (manager + employee where needed) and approved by HR — nothing half-done goes into a personnel file.
  const filled = (a) => a.status === "completed" && !!a.hr_signed_at;
  const ready = all.filter(filled);
  if (!ready.length) return toast(t("zip.none"), "warn");
  const perfOf = (a) => a.purpose === "performance";
  const nm = (e) => (en ? e.name_en || e.name_ar : e.name_ar || e.name_en) || "";
  const X = await import("./bulk-export.js");
  const dirOf = (a) => X.safeName(t(perfOf(a) ? "apr.k.perf" : "apr.k.renewal"));
  const deptOf = (e) => X.safeName(e.department, t("zip.nodept"));
  const baseOf = (e) => X.safeName([nm(e), e.emp_no].filter(Boolean).join(" - "), "AP");
  const sortKey = (a) => { const e = EMP.get(a.employee_id); return `${perfOf(a) ? 1 : 0}|${deptOf(e)}|${nm(e)}|${String(a.id).padStart(8, "0")}`; };
  all.sort((x, y) => sortKey(x).localeCompare(sortKey(y), "ar"));
  // One file per appraisal; when an employee has more than one of the same kind, the AP number tells them apart.
  const key = (a) => { const e = EMP.get(a.employee_id); return `${dirOf(a)}/${deptOf(e)}/${baseOf(e)}`; };
  const seen = {};
  for (const a of all.filter(filled)) seen[key(a)] = (seen[key(a)] || 0) + 1;
  const pathOf = (a) => `${key(a)}${seen[key(a)] > 1 ? ` (AP-${a.id})` : ""}.pdf`;
  const nRen = ready.filter((a) => !perfOf(a)).length, nPerf = ready.length - nRen, nWait = all.length - ready.length;
  // «New only»: approved appraisals that were not in an earlier downloaded ZIP (the server remembers zipped_at).
  const fresh = ready.filter((a) => !a.zipped_at);

  const m = modal(`<header><h3>⬇️ ${esc(t("zip.title"))}</h3><button class="x" data-close>×</button></header>
    <div class="body">
      <p id="zMsg">${esc(t("zip.intro").replace("{n}", ready.length).replace("{r}", nRen).replace("{p}", nPerf))}${nWait ? `<br><span class="muted">${esc(t("zip.wait").replace("{n}", nWait))}</span>` : ""}</p>
      <div class="muted small" dir="auto">📁 ${esc(t("apr.k.renewal"))} / ${esc(f("department"))} / ${esc(t("zip.tree.name"))}.pdf<br>📁 ${esc(t("apr.k.perf"))} / ${esc(f("department"))} / ${esc(t("zip.tree.name"))}.pdf<br>📄 ${esc(t("zip.summary"))}.csv</div>
      <div id="zPick" style="margin-top:12px;display:grid;gap:6px">
        <label><input type="radio" name="zWhich" value="new" checked> ${esc(t("zip.new").replace("{n}", fresh.length))}</label>
        <div class="small muted" style="margin-inline-start:22px">${esc(t("zip.from"))} <input class="input" type="date" id="zFrom" style="width:auto;display:inline-block;padding:2px 6px"> ${esc(t("zip.from2"))}</div>
        <label><input type="radio" name="zWhich" value="all"> ${esc(t("zip.all").replace("{n}", ready.length))}</label>
      </div>
      <div class="zip-prog" hidden id="zBarW"><i id="zBar"></i></div>
      <div class="small muted" id="zCur"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button class="btn" id="zGo">⬇️ ${esc(t("zip.start"))}</button><button class="btn ghost" id="zX" data-close>${esc(t("cancel"))}</button></div>
    </div>`);
  const $m = (s) => $(s, m.root);
  $m("#zGo").onclick = async () => {
    const onlyNew = $m('[name="zWhich"]:checked').value === "new", from = $m("#zFrom").value;
    // With a date: approved before it are already with HR (an older ZIP) — skipped now and marked as had.
    const had = onlyNew && from ? fresh.filter((a) => (a.hr_signed_at || "").slice(0, 10) < from) : [];
    const list = onlyNew ? fresh.filter((a) => !had.includes(a)) : ready.slice();
    if (!list.length) {
      if (had.length) await api("/api/appraisals", { method: "POST", body: { zipped: had.map((a) => a.id) } }).then(refresh).catch(() => null);
      return toast(t("zip.nonew"), "warn");
    }
    $m("#zPick").remove();
    $m("#zGo").remove();
    $m("#zBarW").hidden = false;
    $m("#zMsg").textContent = t("zip.working");
    const host = document.createElement("div");
    host.className = "pdf-host pdf-shot";
    host.dir = "rtl"; host.lang = "ar";
    host.setAttribute("aria-hidden", "true");
    document.body.appendChild(host);
    const files = [], status = new Map();
    try {
      for (let i = 0; i < list.length; i++) {
        if (!m.root.isConnected) break; // closed → cancelled
        const a = list[i], e = EMP.get(a.employee_id);
        $m("#zCur").textContent = `${i + 1} / ${list.length} — ${nm(e)}`;
        $m("#zBar").style.width = `${Math.round((i / list.length) * 100)}%`;
        try {
          const v = await api("/api/appraisals?id=" + a.id);
          host.innerHTML = renderDoc({ ...v, id: a.id });
          await Promise.all([...host.querySelectorAll("img")].map((im) => (im.complete ? null : im.decode().catch(() => null))));
          const pdf = await X.elementToPdf(host, { title: `${nm(e)} — AP-${a.id}`, footer: `AP-${a.id}${e.emp_no ? `  -  ID ${e.emp_no}` : ""}` });
          files.push({ name: pathOf(a), data: pdf });
          status.set(a.id, "ok");
        } catch (err) {
          console.error("appraisal pdf", a.id, err);
          status.set(a.id, "err");
        }
      }
    } finally {
      host.remove();
    }
    if (!m.root.isConnected) return toast(t("zip.cancelled"), "warn");
    const yes = t("zip.in");
    const no = (a, s) => t(s === "err" ? "zip.out.err" : filled(a) ? "zip.out.prev" : a.status === "manager" ? "zip.out.mgr" : a.status === "employee" ? "zip.out.emp" : "zip.out.hr");
    const rows = [t("zip.cols").split("|")];
    for (const a of all) {
      const e = EMP.get(a.employee_id), s = status.get(a.id);
      rows.push([nm(e), e.emp_no || "", e.department || "", t(perfOf(a) ? "apr.k.perf" : "apr.k.renewal"), bil(APR_STATUS, a.status),
        a.total ?? "", bil(GRADES, a.grade) === "—" ? "" : bil(GRADES, a.grade), a.decision ? bil(DECISIONS, a.decision) : "", a.period || "", `AP-${a.id}`,
        s === "ok" ? yes : no(a, s), s === "ok" ? pathOf(a) : ""]);
    }
    files.push({ name: `${X.safeName(t("zip.summary"))}.csv`, data: X.csv(rows) });
    const blob = X.zipStore(files);
    const fname = `appraisals-${onlyNew ? "new-" : ""}${new Date().toISOString().slice(0, 10)}.zip`; // ASCII: some browsers drop non-Latin download names
    const failed = list.filter((a) => status.get(a.id) === "err");
    $m("#zBar").style.width = "100%";
    $m("#zCur").textContent = "";
    $m("#zMsg").innerHTML = `✅ ${esc(t("zip.done").replace("{n}", files.length - 1))} <span class="muted">(${(blob.size / 1048576).toFixed(1)} MB)</span>${failed.length ? `<br><span style="color:#d64545">${esc(t("zip.failed"))}: ${failed.map((a) => esc(nm(EMP.get(a.employee_id)))).join("، ")}</span>` : ""}`;
    const again = document.createElement("button");
    again.className = "btn"; again.textContent = "⬇️ " + t("zip.again");
    again.onclick = () => X.saveBlob(blob, fname);
    $m("#zBarW").after(again);
    $m("#zX").textContent = t("close");
    X.saveBlob(blob, fname);
    // Remember what HR now has, so the next «new only» ZIP holds only appraisals approved after this one.
    const got = [...list.filter((a) => status.get(a.id) === "ok"), ...had].map((a) => a.id);
    if (got.length) api("/api/appraisals", { method: "POST", body: { zipped: got } })
      .then(() => { const at = new Date().toISOString(); for (const a of D.appraisals || []) if (got.includes(a.id) && !a.zipped_at) a.zipped_at = at; })
      .catch((e) => toast(e.message, true));
  };
}

// ================= APPRAISALS PAGE: statistics, contracts to appraise, list, Excel, print =================
// One stage per appraisal: waiting for the manager / the employee, finished but not approved by HR yet, approved.
const APR_STAGES = ["manager", "employee", "hrwait", "approved"];
const aprStage = (a) => (a.status === "completed" ? (a.hr_signed_at ? "approved" : "hrwait") : a.status === "employee" ? "employee" : "manager");
const stageLabel = (s) => (s === "hrwait" || s === "approved" ? t("as.l." + s) : APR_STATUS[s][L() === "en" ? 1 : 0]);
const aprColors = () => (isDark()
  ? { manager: "#ffb35c", employee: "#8fb1ff", hrwait: "#e3bf6b", approved: "#5ed492", bad: "#ff7b6e", none: "#7d8296", main: "#9ea3ff" }
  : { manager: "#e8892a", employee: "#2f62c9", hrwait: "#b8902f", approved: "#1d8048", bad: "#c4372a", none: "#b4b8c7", main: "#23234f" });
const SCORE_BANDS = [["< 60", 0, 60], ["60–69", 60, 70], ["70–79", 70, 80], ["80–89", 80, 90], ["90+", 90, Infinity]];
const aprDept = (a) => EMP.get(a.employee_id)?.department || "";
const scored = (list) => list.filter((a) => a.total !== null && a.total !== undefined && a.total !== "");
const avgScore = (list) => { const s = scored(list); return s.length ? Math.round((s.reduce((x, a) => x + Number(a.total), 0) / s.length) * 10) / 10 : null; };
const dayStr = (v) => (v ? fmtDate(String(v).slice(0, 10)) : "");

// Staff contracts ending within the alert window (or ended) with no signed renewal decision and not leaving.
function contractsToAppraise(dept = "") {
  const st = settings();
  return D.documents.filter((d) => d.doc_type === "contract")
    .map((d) => ({ d, e: EMP.get(d.employee_id), s: docStatus(d, st) }))
    .filter((x) => x.e && x.e.status !== "left" && x.e.kind === "staff" && ["near", "expired"].includes(x.s.status) && (!dept || (x.e.department || "") === dept))
    .map((x) => ({ ...x, aprs: (D.appraisals || []).filter((a) => a.employee_id === x.e.id) }))
    .filter((x) => !renewalReady(x.d, x.aprs, D.attachments || []) && !leavingReason(x.d, x.aprs))
    .map((x) => ({ ...x, open: x.aprs.find((a) => a.purpose !== "performance" && a.status !== "completed") }))
    .sort((a, b) => (a.s.days ?? 0) - (b.s.days ?? 0));
}

// Per department: counts by stage, decisions, completion and average score (largest first) + a total row.
function aprByDept(list) {
  const m = new Map();
  for (const a of list) { const k = aprDept(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); }
  const row = (k, l) => ({
    k, n: l.length, ...Object.fromEntries(APR_STAGES.map((s) => [s, l.filter((a) => aprStage(a) === s).length])),
    renew: l.filter((a) => a.decision === "renew").length, cond: l.filter((a) => a.decision === "renew_conditional").length, not: l.filter((a) => a.decision === "not_renew").length,
    ack: l.filter((a) => a.employee_signed_at).length,
    rate: l.length ? Math.round((l.filter((a) => a.status === "completed").length / l.length) * 100) : 0, avg: avgScore(l),
  });
  return { rows: [...m].map(([k, l]) => row(k, l)).sort((a, b) => b.n - a.n || a.k.localeCompare(b.k, "ar")), total: row("", list) };
}

PAGES.appraisals = () => {
  const en = L() === "en";
  const kind = tableState.aprKind || "renewal";
  const perf = kind === "performance";
  const every = (D.appraisals || []).filter((a) => EMP.has(a.employee_id));
  const ofKind = every.filter((a) => perf === (a.purpose === "performance"));
  const depts = [...new Set(ofKind.map(aprDept).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ar"));
  const pers = [...new Set(ofKind.map((a) => String(a.period || "")).filter(Boolean))].sort().reverse();
  const dept = depts.includes(tableState.aprDept) ? tableState.aprDept : "";
  const per = pers.includes(tableState.aprPer) ? tableState.aprPer : "";
  const all = ofKind.filter((a) => (!dept || aprDept(a) === dept) && (!per || String(a.period || "") === per));
  const tab = tableState.aprTab || "all";
  const inTab = all.filter((a) => tab === "all" || (tab === "open" ? a.status !== "completed" : a.status === "completed"));
  const n = (fn) => all.filter(fn).length;
  const stageN = (s) => n((a) => aprStage(a) === s);
  const done = n((a) => a.status === "completed");
  const rate = all.length ? Math.round((done / all.length) * 100) : 0;
  const avg = avgScore(all);
  const need = perf ? [] : contractsToAppraise(dept);
  const byDept = aprByDept(all);
  const kindName = t(perf ? "apr.k.perf" : "apr.k.renewal");
  const psub = [kindName, dept && deptLabel(dept), per].filter(Boolean).join(" • ");
  const kpi = (l, v, h = "", cls = "") => `<div class="card kpi ${cls}"><div class="l">${esc(l)}</div><div class="v num">${v}</div><div class="h">${esc(h)}</div></div>`;
  const pctTxt = (v) => (v === null ? "—" : `${v}%`);
  const sel = (id, label, vals, cur, fmt = (v) => v) => `<select class="input" id="${id}"><option value="">${esc(label)}</option>${vals.map((v) => `<option value="${esc(v)}" ${cur === v ? "selected" : ""}>${esc(fmt(v))}</option>`).join("")}</select>`;
  const bar = (p) => `<span class="as-bar" title="${p}%"><i style="width:${p}%"></i></span><span class="num">${p}%</span>`;
  const deptCols = perf ? ["manager", "hrwait", "approved"] : ["manager", "employee", "hrwait", "approved"];
  const deptTable = byDept.rows.length ? `<div class="tbl compact as-dept"><table><thead><tr><th>${esc(t("as.dept"))}</th><th class="num">${esc(t("as.count"))}</th>${deptCols.map((s) => `<th class="num">${esc(t("as.s." + s))}</th>`).join("")}<th>${esc(t("as.rate"))}</th><th class="num">${esc(t("as.avg"))}</th></tr></thead>
    <tbody>${byDept.rows.map((r) => `<tr><td>${esc(r.k ? deptLabel(r.k) : t("as.nodept"))}</td><td class="num"><b>${r.n}</b></td>${deptCols.map((s) => `<td class="num">${r[s] || `<span class="muted">0</span>`}</td>`).join("")}<td class="as-rate">${bar(r.rate)}</td><td class="num">${pctTxt(r.avg)}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td>${esc(t("as.totalrow"))}</td><td class="num">${byDept.total.n}</td>${deptCols.map((s) => `<td class="num">${byDept.total[s]}</td>`).join("")}<td class="as-rate">${bar(byDept.total.rate)}</td><td class="num">${pctTxt(byDept.total.avg)}</td></tr></tfoot></table></div>`
    : `<p class="muted">${esc(t("apr.none"))}</p>`;
  const needCard = perf ? "" : `<div class="card as-need as-gap"><h3>📅 ${esc(t("as.need"))} <span class="pill ${need.length ? "s-near" : "s-ok"}">${need.length}</span></h3>
    <p class="muted small" style="margin:-6px 0 10px">${esc(t("as.need.d").replace("{d}", settings().contracts))}</p>
    ${need.length ? `<div class="tbl compact"><table><thead><tr><th>${esc(f("employee_id"))}</th><th>${esc(t("as.dept"))}</th><th>${esc(t("as.end"))}</th><th class="num">${esc(t("as.days"))}</th><th>${esc(t("as.aprst"))}</th><th class="no-print"></th></tr></thead><tbody>
      ${need.map((x) => `<tr><td><b>${esc(empName(x.e))}</b><br><small class="muted">${esc(x.e.job_title || "")}${x.e.emp_no ? ` • ${esc(x.e.emp_no)}` : ""}</small></td><td>${esc(deptLabel(x.e.department))}</td>
        <td class="num">${esc(fmtDate(x.s.expiry))}</td><td class="num"><b class="${x.s.days < 0 ? "d-exp" : x.s.days <= 30 ? "d-near" : ""}">${x.s.days < 0 ? esc(t("as.ended").replace("{n}", -x.s.days)) : x.s.days}</b></td>
        <td>${x.open ? `${aprPill(x.open.status)}<br><small class="muted">${esc(x.open.manager_name || "")}</small>` : `<span class="pill s-expired">${esc(t("as.noapr"))}</span>`}</td>
        <td class="no-print">${!x.open && canEdit() ? `<span class="row-acts"><button class="btn sm" data-asnew="${x.e.id}">+ ${esc(t("as.start"))}</button></span>` : ""}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="muted">✔ ${esc(t("as.need.none"))}</p>`}</div>`;

  $("#view").innerHTML = `${head(t("p.appraisals"), t("apr.desc"), `${canEdit() ? `<button class="btn" id="addApr">+ ${esc(t("apr.new"))}</button><button class="btn ghost" id="aprZip" title="${esc(t("zip.btn.t"))}">⬇️ ${esc(t("zip.btn"))}</button>` : ""}<button class="btn ghost" id="aprXl" title="${esc(t("as.xl.t"))}">📊 ${esc(t("export"))}</button><button class="btn ghost" data-act="print">🖨 ${esc(t("print"))}</button>`)}
    <span hidden data-psub="${esc(psub)}"></span>
    <div class="tabs apr-kind no-print">${[["renewal", "🔁 " + t("apr.k.renewal"), every.filter((a) => a.purpose !== "performance").length], ["performance", "📋 " + t("apr.k.perf"), every.filter((a) => a.purpose === "performance").length]]
      .map(([k, l, c]) => `<button data-akind="${k}" class="${kind === k ? "on" : ""}">${esc(l)} <span class="muted">(${c})</span></button>`).join("")}</div>
    <div class="toolbar no-print as-filters">
      ${sel("asDept", t("as.alldept"), depts, dept, deptLabel)}
      ${pers.length > 1 ? sel("asPer", t("as.allper"), pers, per) : ""}
      ${dept || per ? `<button class="btn ghost sm" id="asReset">✕ ${esc(t("as.reset"))}</button>` : ""}
      <span class="count">${esc(psub)}</span>
    </div>
    <div class="grid kpis">${perf
      ? `${kpi(t("as.total"), all.length, `${t("as.rate")}: ${rate}%`)}
        ${kpi(stageLabel("manager"), stageN("manager"), "", "orange")}
        ${kpi(t("apr.k.done"), done, `${t("as.hrwait")}: ${stageN("hrwait")}`, "blue")}
        ${kpi(t("as.hr"), stageN("approved"), "", "green")}
        ${kpi(t("apr.k.avg"), pctTxt(avg), `${scored(all).length} ${t("as.scored")}`)}
        ${kpi(t("apr.ack.ok"), n((a) => !!a.employee_signed_at), t("apr.ack.opt"))}`
      : `${kpi(t("as.total"), all.length, `${t("as.rate")}: ${rate}%`)}
        ${kpi(stageLabel("manager"), stageN("manager"), "", "orange")}
        ${kpi(stageLabel("employee"), stageN("employee"), "", "blue")}
        ${kpi(t("as.hr"), stageN("approved"), `${t("as.hrwait")}: ${stageN("hrwait")}`, "green")}
        ${kpi(bil(DECISIONS, "renew"), n((a) => a.decision === "renew"), `${bil(DECISIONS, "renew_conditional")}: ${n((a) => a.decision === "renew_conditional")}`, "green")}
        ${kpi(bil(DECISIONS, "not_renew"), n((a) => a.decision === "not_renew"), "", "red")}
        ${kpi(t("apr.k.avg"), pctTxt(avg), `${scored(all).length} ${t("as.scored")}`)}
        ${kpi(t("as.need.k"), need.length, t("as.need.h").replace("{d}", settings().contracts), need.length ? "orange" : "")}`}
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("as.c.status"))}</h3><div class="chart" id="asSt"></div></div>
      <div class="card"><h3>${esc(t(perf ? "as.c.grade" : "as.c.decision"))}</h3><div class="chart" id="asDec"></div></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>${esc(t("as.c.score"))}</h3><div class="chart" id="asSc" style="height:${Math.max(300, Math.min(byDept.rows.length, 14) * 30 + 80)}px"></div></div>
      <div class="card"><h3>${esc(t("as.c.dept"))}</h3><div class="chart" id="asDp" style="height:${Math.max(300, Math.min(byDept.rows.length, 14) * 30 + 80)}px"></div></div>
    </div>
    <div class="card as-gap"><h3>${esc(t("as.t.dept"))}</h3>${deptTable}</div>
    ${needCard}
    ${(() => {
      const mgr = all.some((a) => a.status === "manager" && a.token_mgr);
      const emp = all.some((a) => a.token_emp && (perf ? a.status === "completed" && !a.employee_signed_at : a.status === "employee"));
      return canEdit() && (mgr || emp) ? `<div class="no-print" style="margin:4px 0 12px;display:flex;gap:8px;flex-wrap:wrap">${mgr ? `<button class="btn ghost" id="mgrMail" title="${esc(t("apr.mgrmail.t"))}">✉️ ${esc(t("apr.mgrmail"))}</button>` : ""}${emp ? `<button class="btn ghost" id="empMsg" title="${esc(t("apr.empmsg.t"))}">📱 ${esc(t(perf ? "apr.empmsg.opt" : "apr.empmsg"))}</button>` : ""}</div>` : "";
    })()}
    <div class="tabs no-print">${["all", "open", "done"].map((k) => `<button data-t="${k}" class="${tab === k ? "on" : ""}">${esc(t("apr.t." + k))} <span class="muted">(${all.filter((a) => k === "all" || (k === "open" ? a.status !== "completed" : a.status === "completed")).length})</span></button>`).join("")}</div>
    <div class="card"><h3>${esc(t("as.list"))} — ${esc(t("apr.t." + tab))}</h3>
      <div class="toolbar no-print"><input class="input" id="asQ" placeholder="${esc(t("as.search"))}" value="${esc(tableState.aprQ || "")}"><span class="count" id="asCnt"></span></div>
      <div id="aprList"></div></div>`;

  // The list follows the search box without redrawing the page (the box keeps focus).
  const match = (a) => {
    const q = norm(tableState.aprQ || "");
    if (!q) return true;
    const e = EMP.get(a.employee_id) || {};
    return [e.name_ar, e.name_en, e.id_no, e.emp_no, e.job_title, a.manager_name, `ap-${a.id}`].some((v) => v && norm(v).includes(q));
  };
  const listRows = () => inTab.filter(match);
  const drawList = () => {
    const rows = listRows();
    $("#aprList").innerHTML = aprTable(rows);
    $("#asCnt").textContent = `${rows.length} / ${inTab.length}`;
    bindApr($("#aprList"));
  };
  drawList();
  let qT;
  $("#asQ").addEventListener("input", (ev) => { clearTimeout(qT); qT = setTimeout(() => { tableState.aprQ = ev.target.value; drawList(); }, 150); });
  $("#asDept").addEventListener("change", (ev) => { tableState.aprDept = ev.target.value; route(); });
  $("#asPer")?.addEventListener("change", (ev) => { tableState.aprPer = ev.target.value; route(); });
  $("#asReset")?.addEventListener("click", () => { tableState.aprDept = ""; tableState.aprPer = ""; route(); });
  $("#addApr")?.addEventListener("click", () => newAppraisal(""));
  $("#aprZip")?.addEventListener("click", () => appraisalsZip().catch((e) => toast(e.message, true)));
  $("#aprXl").addEventListener("click", () => aprExcel({ perf, kindName, psub, all, list: listRows(), byDept, need, rate, avg }));
  $("#mgrMail")?.addEventListener("click", () => managerMail(kind));
  $("#empMsg")?.addEventListener("click", () => employeeMessages(kind));
  $$("[data-asnew]").forEach((b) => b.addEventListener("click", () => newAppraisal(b.dataset.asnew, { purpose: "renewal" })));
  $$("[data-t]").forEach((b) => b.addEventListener("click", () => { tableState.aprTab = b.dataset.t; route(); }));
  $$("[data-akind]", $("#view")).forEach((b) => b.addEventListener("click", () => { tableState.aprKind = b.dataset.akind; tableState.aprTab = "all"; tableState.aprDept = ""; tableState.aprPer = ""; route(); }));

  // ---- charts ----
  const C = aprColors();
  const label = { color: isDark() ? "#e8e9f3" : "#191a2c" };
  const muted = isDark() ? "#9a9db5" : "#6a6d82";
  const ring = isDark() ? "#171a2e" : "#ffffff";
  const center = (big, small) => ({ show: true, position: "center", formatter: () => `{b|${big}}\n{s|${small}}`, rich: { b: { fontSize: 26, fontWeight: 800, color: label.color, lineHeight: 32 }, s: { fontSize: 11.5, color: muted, lineHeight: 16 } } });
  const donut = (el, data, big, small) => chart(el, {
    tooltip: { trigger: "item", formatter: (p) => `${esc(p.name)}: <b>${p.value}</b> (${p.percent}%)` },
    legend: { bottom: 0, textStyle: label, itemWidth: 12, itemHeight: 12 },
    series: [{ type: "pie", radius: ["54%", "76%"], center: ["50%", "43%"], label: center(big, small), labelLine: { show: false }, emphasis: { scale: false, label: center(big, small) },
      itemStyle: { borderColor: ring, borderWidth: 2 }, data: data.filter((d) => d.value > 0).length ? data : [{ name: t("none"), value: 0, itemStyle: { color: C.none } }] }],
  });
  donut($("#asSt"), APR_STAGES.filter((s) => !(perf && s === "employee")).map((s) => ({ name: stageLabel(s), value: stageN(s), itemStyle: { color: C[s] } })), `${rate}%`, t("as.rate"));
  if (perf) {
    const g = Object.keys(GRADES);
    const gc = [C.approved, isDark() ? "#4fd1d1" : "#16a3a3", C.employee, C.manager, C.bad];
    chart($("#asDec"), { tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, grid: { top: 18, left: 8, right: 8, bottom: 8, containLabel: true },
      xAxis: { type: "category", data: g.map((k) => bil(GRADES, k)), axisLabel: { ...label, interval: 0 }, axisTick: { show: false } }, yAxis: { type: "value", minInterval: 1, axisLabel: { color: muted }, splitLine: { lineStyle: { opacity: 0.35 } } },
      series: [{ type: "bar", barMaxWidth: 34, itemStyle: { borderRadius: [4, 4, 0, 0] }, label: { show: true, position: "top", color: label.color }, data: g.map((k, i) => ({ value: n((a) => a.grade === k), itemStyle: { color: gc[i] } })) }] });
  } else {
    const dec = n((a) => !!a.decision), yes = n((a) => a.decision === "renew" || a.decision === "renew_conditional");
    donut($("#asDec"), [
      { name: bil(DECISIONS, "renew"), value: n((a) => a.decision === "renew"), itemStyle: { color: C.approved } },
      { name: bil(DECISIONS, "renew_conditional"), value: n((a) => a.decision === "renew_conditional"), itemStyle: { color: C.hrwait } },
      { name: bil(DECISIONS, "not_renew"), value: n((a) => a.decision === "not_renew"), itemStyle: { color: C.bad } },
      { name: t("as.nodec"), value: all.length - dec, itemStyle: { color: C.none } },
    ], dec ? `${Math.round((yes / dec) * 100)}%` : "—", t("as.renewrate"));
  }
  chart($("#asSc"), { tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, grid: { top: 18, left: 8, right: 8, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: SCORE_BANDS.map((b) => b[0]), axisLabel: { ...label, interval: 0 }, axisTick: { show: false } }, yAxis: { type: "value", minInterval: 1, axisLabel: { color: muted }, splitLine: { lineStyle: { opacity: 0.35 } } },
    series: [{ name: t("as.count"), type: "bar", barMaxWidth: 38, itemStyle: { color: C.main, borderRadius: [4, 4, 0, 0] }, label: { show: true, position: "top", color: label.color, formatter: (p) => (p.value ? p.value : "") },
      data: SCORE_BANDS.map(([, lo, hi]) => scored(all).filter((a) => Number(a.total) >= lo && Number(a.total) < hi).length) }] });
  const top = byDept.rows.slice(0, 14).reverse();
  chart($("#asDp"), { tooltip: { trigger: "axis", axisPointer: { type: "shadow" } }, legend: { bottom: 0, textStyle: label, itemWidth: 12, itemHeight: 12 }, grid: { top: 8, left: 8, right: 16, bottom: innerWidth < 640 ? 64 : 40, containLabel: true },
    xAxis: { type: "value", minInterval: 1, axisLabel: { color: muted }, splitLine: { lineStyle: { opacity: 0.35 } } }, yAxis: { type: "category", data: top.map((r) => (r.k ? deptLabel(r.k) : t("as.nodept"))), axisLabel: label, axisTick: { show: false } },
    series: deptCols.map((s) => ({ name: stageLabel(s), type: "bar", stack: "d", barMaxWidth: 20, itemStyle: { color: C[s], borderColor: ring, borderWidth: 1 }, data: top.map((r) => r[s]) })) });
};

// Excel workbook of the page as filtered: summary, the appraisals list, by department and (renewals) contracts to appraise.
function aprExcel({ perf, kindName, psub, all, list, byDept, need, rate, avg }) {
  if (!window.XLSX) return toast("Excel library is still loading", true);
  const en = L() === "en";
  const wb = XLSX.utils.book_new();
  const add = (name, aoa, widths, filter = true) => {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = widths.map((w) => ({ wch: w }));
    if (!en) ws["!views"] = [{ RTL: true }];
    if (filter && aoa.length > 1) ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: aoa[0].length - 1 } }) };
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  };
  const cnt = (fn) => all.filter(fn).length;
  const stage = (s) => cnt((a) => aprStage(a) === s);
  add(t("as.sh.sum"), [
    [t("as.x.item"), t("as.x.value")],
    [t("p.appraisals"), kindName], [t("as.x.filter"), psub], [t("rep.date"), fmtDate(new Date().toISOString())], [t("rep.prepared"), ME?.name || ""],
    [t("as.total"), all.length], [stageLabel("manager"), stage("manager")], ...(perf ? [] : [[stageLabel("employee"), stage("employee")]]),
    [t("as.hrwait"), stage("hrwait")], [t("as.hr"), stage("approved")], [t("as.rate"), `${rate}%`], [t("apr.k.avg"), avg === null ? "" : `${avg}%`],
    ...(perf ? [[t("apr.ack.ok"), cnt((a) => !!a.employee_signed_at)], ...Object.keys(GRADES).map((k) => [bil(GRADES, k), cnt((a) => a.grade === k)])]
      : [[bil(DECISIONS, "renew"), cnt((a) => a.decision === "renew")], [bil(DECISIONS, "renew_conditional"), cnt((a) => a.decision === "renew_conditional")], [bil(DECISIONS, "not_renew"), cnt((a) => a.decision === "not_renew")], [t("as.need.k"), need.length]]),
  ], [34, 40], false);
  const wish = (w) => (w === "renew" ? t("as.wish.y") : w === "not_renew" ? t("as.wish.n") : "");
  add(t("as.sh.list"), [
    t(perf ? "as.x.cols.p" : "as.x.cols").split("|"),
    ...list.map((a, i) => {
      const e = EMP.get(a.employee_id) || {};
      return [i + 1, `AP-${a.id}`, empName(e), e.emp_no || "", e.id_no || "", e.department ? deptLabel(e.department) : "", e.job_title || "", a.period || "", a.manager_name || "", a.manager_title || "",
        stageLabel(aprStage(a)), a.total === null || a.total === undefined || a.total === "" ? "" : Number(a.total), a.grade ? bil(GRADES, a.grade) : "",
        ...(perf ? [] : [a.decision ? bil(DECISIONS, a.decision) : "", wish(a.employee_wish), a.decision_note || ""]),
        dayStr(a.manager_signed_at), dayStr(a.employee_signed_at), dayStr(a.hr_signed_at), a.hr_name || "", dayStr(a.created_at)];
    }),
  ], perf ? [5, 10, 30, 12, 13, 22, 26, 10, 24, 22, 22, 10, 12, 14, 14, 14, 22, 13] : [5, 10, 30, 12, 13, 22, 26, 10, 24, 22, 22, 10, 12, 16, 18, 30, 14, 14, 14, 22, 13]);
  const dc = perf ? ["manager", "hrwait", "approved"] : ["manager", "employee", "hrwait", "approved"];
  const drow = (r) => [r.k ? deptLabel(r.k) : t("as.nodept"), r.n, ...dc.map((s) => r[s]), ...(perf ? [r.ack] : [r.renew, r.cond, r.not]), `${r.rate}%`, r.avg === null ? "" : r.avg];
  add(t("as.sh.dept"), [
    [t("as.dept"), t("as.count"), ...dc.map((s) => stageLabel(s)), ...(perf ? [t("apr.ack.ok")] : [bil(DECISIONS, "renew"), bil(DECISIONS, "renew_conditional"), bil(DECISIONS, "not_renew")]), t("as.rate"), t("as.avg") + " %"],
    ...byDept.rows.map(drow), drow({ ...byDept.total, k: "" }).map((v, i) => (i === 0 ? t("as.totalrow") : v)),
  ], [26, 8, ...dc.map(() => 16), ...(perf ? [14] : [12, 14, 12]), 10, 12], false);
  if (!perf) add(t("as.sh.need"), [
    t("as.n.cols").split("|"),
    ...need.map((x, i) => [i + 1, empName(x.e), x.e.emp_no || "", x.e.id_no || "", x.e.department ? deptLabel(x.e.department) : "", x.e.job_title || "", fmtDate(x.s.expiry), x.s.days,
      x.open ? stageLabel(aprStage(x.open)) : t("as.noapr"), x.open?.manager_name || ""]),
  ], [5, 30, 12, 13, 22, 26, 13, 10, 20, 24]);
  XLSX.writeFile(wb, `appraisals-${perf ? "performance" : "renewal"}-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// ================= REPORTS =================
const REPORTS = ["quality", "leavers", "saud", "docs", "staff", "payroll", "labor"];
const REP_ICON = { quality: "🩺", leavers: "🚪", saud: "📊", docs: "⏰", staff: "👥", payroll: "💰", labor: "👷" };

// Data quality: everything that still needs a person to complete or correct, grouped by problem.
function qualityChecks() {
  const st = settings();
  const active = D.employees.filter((e) => e.status !== "left");
  const AR = /[\u0600-\u06FF]/;
  const idCount = new Map();
  for (const e of D.employees) if (e.id_no) idCount.set(e.id_no, (idCount.get(e.id_no) || 0) + 1);
  const docsOf = (e) => D.documents.filter((d) => d.employee_id === e.id);
  return [
    ["q.idbad", active.filter((e) => !/^[12]\d{9}$/.test(String(e.id_no || ""))), (e) => e.id_no || "—"],
    ["q.iddup", active.filter((e) => e.id_no && idCount.get(e.id_no) > 1), (e) => e.id_no],
    ["q.noar", active.filter((e) => groupOf(e) === "staff" && !AR.test(e.name_ar || "")), (e) => e.name_ar || "—"],
    ["q.nodept", active.filter((e) => groupOf(e) === "staff" && !e.department), () => ""],
    ["q.nocomp", active.filter((e) => e.kind === "labor" && !e.company), () => ""],
    ["q.nojob", active.filter((e) => !e.job_title), () => ""],
    ["q.nonat", active.filter((e) => !e.nationality), () => ""],
    ["q.nomob", active.filter((e) => !/^0?5\d{8}$/.test(String(e.mobile || "").replace(/\D/g, "").replace(/^966/, ""))), (e) => e.mobile || "—"],
    ["q.nocontract", active.filter((e) => e.kind === "staff" && !isMoved(e) && !docsOf(e).some((d) => d.doc_type === "contract")), () => ""],
    ["q.noiqama", active.filter((e) => groupOf(e) === "staff" && !isSaudi(e.nationality) && !/^1/.test(String(e.id_no || "")) && !docsOf(e).some((d) => d.doc_type === "iqama")), () => ""],
    ["q.nodate", active.filter((e) => docsOf(e).some((d) => docStatus(d, st).status === "none")), (e) => docsOf(e).filter((d) => docStatus(d, st).status === "none").map((d) => docLabel(d.doc_type)).join(L() === "en" ? ", " : "، ")],
    ["q.expired", active.filter((e) => docsOf(e).some((d) => docStatus(d, st).status === "expired")), (e) => docsOf(e).filter((d) => docStatus(d, st).status === "expired").map((d) => `${docLabel(d.doc_type)} ${fmtDate(d.expiry_date)}`).join(L() === "en" ? ", " : "، ")],
  ];
}
function qualityReport() {
  const active = D.employees.filter((e) => e.status !== "left");
  const where = (e) => (groupOf(e) === "labor" ? e.company : e.department) || "—";
  const checks = qualityChecks();
  const total = checks.reduce((s, [, list]) => s + list.length, 0);
  const n = (v) => `<span class="num">${esc(v)}</span>`;
  return `<div class="rsum"><div><span>${esc(t("q.people"))}</span><b>${active.length}</b></div><div><span>${esc(t("q.issues"))}</span><b>${total}</b></div><div><span>${esc(t("q.ok"))}</span><b>${checks.filter(([, l]) => !l.length).length} / ${checks.length}</b></div></div>
    ${reportTable([t("q.check"), t("q.count")], checks.map(([k, list]) => [esc(t(k)), list.length ? `<b class="d-exp">${list.length}</b>` : `<span class="pill s-ok">✔</span>`]))}
    ${checks.filter(([, list]) => list.length).map(([k, list, detail]) => `<h3 class="rsec">${esc(t(k))} (${list.length})</h3>
      ${reportTable(["#", f("name"), f("id_no"), `${f("department")} / ${f("company")}`, t("details")], list.map((e, i) => [n(i + 1), esc(empName(e)), n(e.id_no || ""), esc(where(e)), esc(detail(e) || "")]))}`).join("")}`;
}

PAGES.reports = () => {
  const which = tableState.report;
  if (which && REPORTS.includes(which)) return showReport(which);
  $("#view").innerHTML = `${head(t("rep.title"), t("rep.desc"))}
    <div class="grid g3">${REPORTS.map((k) => `<div class="card report-card" data-rep="${k}"><div class="ri">${REP_ICON[k]}</div><h3>${esc(t("rep." + k))}</h3><p class="muted">${esc(t("rep." + k + ".d"))}</p><button class="btn sm">${esc(t("rep.open"))}</button></div>`).join("")}</div>`;
  $$("[data-rep]").forEach((c) => c.addEventListener("click", () => { tableState.report = c.dataset.rep; route(); }));
};

function reportTable(headers, rows, foot) {
  return `<table class="rtable"><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${headers.length}" class="empty">${esc(t("none"))}</td></tr>`}</tbody>${foot ? `<tfoot><tr>${foot.map((c) => `<td>${c}</td>`).join("")}</tr></tfoot>` : ""}</table>`;
}

function buildReport(k) {
  if (k === "quality") return qualityReport();
  const st = settings();
  const staff = D.employees.filter((e) => e.kind === "staff" && e.status !== "left");
  const labor = D.employees.filter((e) => groupOf(e) === "labor" && e.status !== "left");
  const n = (v) => `<span class="num">${esc(v)}</span>`;
  if (k === "saud") {
    const r = ratio(staff);
    const tgt = st.saudization_target;
    const rows = groupRatio(staff, "department").map((g) => [esc(g.key), n(g.total), n(g.saudi), n(g.non_saudi), n(pct(g.pct)), ...(tgt ? [n(saudisNeeded(g, tgt))] : [])]);
    return `<div class="rsum"><div><span>${esc(t("k.staff"))}</span><b>${r.total}</b></div><div><span>${esc(t("k.saudi"))}</span><b>${r.saudi}</b></div><div><span>${esc(t("k.nonsaudi"))}</span><b>${r.non_saudi}</b></div><div><span>${esc(t("k.ratio"))}</span><b>${pct(r.pct)}</b></div>${tgt ? `<div><span>${esc(t("k.target"))}</span><b>${tgt}%</b></div><div><span>${esc(t("k.needed"))}</span><b>${saudisNeeded(r, tgt)}</b></div>` : ""}</div>
      ${reportTable([f("department"), t("total"), t("k.saudi"), t("k.nonsaudi"), t("k.ratio"), ...(tgt ? [t("s.need")] : [])], rows, [esc(t("rep.total")), n(r.total), n(r.saudi), n(r.non_saudi), n(pct(r.pct)), ...(tgt ? [n(saudisNeeded(r, tgt))] : [])])}
      <p class="muted small">${esc(t("s.note"))}</p>`;
  }
  if (k === "docs") {
    const al = buildAlerts(D.employees, D.documents, st, undefined, { appraisals: D.appraisals || [], attachments: D.attachments || [] });
    const sec = (s) => {
      const list = al.filter((a) => a.status === s);
      return `<h3 class="rsec">${esc(t("st." + s))} (${list.length})</h3>` + reportTable([f("name"), f("id_no"), `${f("department")} / ${f("company")}`, t("doc.type"), t("doc.expiry"), t("doc.days")],
        list.map((a) => [esc(empName(a.employee)), n(a.employee.id_no || ""), esc(a.employee.kind === "labor" ? a.employee.company || "" : a.employee.department || ""), esc(docLabel(a.doc.doc_type)), n(fmtDate(a.expiry)), `<span class="num ${a.days < 0 ? "d-exp" : "d-near"}">${a.days}</span>`]));
    };
    return sec("expired") + sec("near");
  }
  if (k === "staff") {
    const groups = groupRatio(staff, "department");
    return groups.map((g) => {
      const list = staff.filter((e) => ((e.department && String(e.department).trim()) || "—") === g.key);
      return `<h3 class="rsec">${esc(g.key)} (${list.length})</h3>` + reportTable([f("emp_no"), f("name"), f("job_title"), f("nationality"), f("join_date")],
        list.map((e) => [n(e.emp_no || ""), esc(empName(e)), esc(e.job_title || ""), esc(e.nationality || ""), n(fmtDate(e.join_date))]));
    }).join("");
  }
  if (k === "payroll") {
    const sum = (key) => staff.reduce((a, e) => a + (Number(e[key]) || 0), 0);
    return reportTable([f("emp_no"), f("name"), f("department"), f("basic_salary"), f("housing"), f("transport"), f("total_salary"), f("bank"), f("iban")],
      staff.map((e) => [n(e.emp_no || ""), esc(empName(e)), esc(e.department || ""), n(fmtNum(e.basic_salary)), n(fmtNum(e.housing) || e.housing || ""), n(fmtNum(e.transport) || e.transport || ""), n(fmtNum(e.total_salary)), esc(e.bank || ""), n(e.iban || "")]),
      [esc(t("rep.total")), "", "", n(fmtNum(sum("basic_salary"))), "", "", n(fmtNum(sum("total_salary"))), "", ""]);
  }
  if (k === "leavers") {
    const list = D.documents.filter((d) => d.doc_type === "contract" && EMP.get(d.employee_id)?.status !== "left")
      .map((d) => ({ d, e: EMP.get(d.employee_id), why: leavingReason(d, (D.appraisals || []).filter((a) => a.employee_id === d.employee_id && a.status !== "manager")) }))
      .filter((x) => x.why).sort((a, b) => String(a.d.expiry_date).localeCompare(String(b.d.expiry_date)));
    return `<div class="rsum"><div><span>${esc(t("rep.leavers.n"))}</span><b>${list.length}</b></div></div>` +
      (list.length ? list.map(({ d, e, why }) => `<h3 class="rsec">${esc(empName(e))} — ${esc(e.job_title || "")}</h3>
        <table class="rtable"><tbody>
          <tr><th>${esc(f("emp_no"))}</th><td class="num">${esc(e.emp_no || "")}</td><th>${esc(f("id_no"))}</th><td class="num">${esc(e.id_no || "")}</td></tr>
          <tr><th>${esc(f("department"))}</th><td>${esc(e.department || "")}</td><th>${esc(f("nationality"))}</th><td>${esc(e.nationality || "")}</td></tr>
          <tr><th>${esc(f("join_date"))}</th><td class="num">${esc(fmtDate(e.join_date))}</td><th>${esc(t("rep.leavers.end"))}</th><td class="num"><b>${esc(fmtDate(d.expiry_date))}</b></td></tr>
          <tr><th>${esc(t("rep.leavers.why"))}</th><td colspan="3">${esc(why)}</td></tr>
          <tr><th>${esc(t("p.documents"))}</th><td colspan="3">${D.documents.filter((x) => x.employee_id === e.id).map((x) => `${esc(docLabel(x.doc_type))}: <span class="num">${esc(fmtDate(x.expiry_date) || "—")}</span>`).join(" • ")}</td></tr>
        </tbody></table>`).join("") : `<p class="muted">${esc(t("rep.leavers.none"))}</p>`);
  }
  if (k === "labor") {
    const stOf = (e, type) => { const d = D.documents.find((x) => x.employee_id === e.id && x.doc_type === type); return d ? docStatus(d, st) : { status: "none", expiry: null }; };
    return groupRatio(labor, "company").map((g) => {
      const list = labor.filter((e) => ((e.company && String(e.company).trim()) || "—") === g.key);
      // Ajeer only (the iqama is the company's business); the nearest Ajeer expiry first.
      const aj = (e) => stOf(e, "ajeer");
      list.sort((x, y) => String(aj(x).expiry || "9999").localeCompare(String(aj(y).expiry || "9999")));
      return `<h3 class="rsec">${esc(g.key)} (${list.length})</h3>` + reportTable([f("name"), f("id_no"), f("job_title"), DOC_TYPES.ajeer[L()], t("doc.days")],
        list.map((e) => { const a = aj(e); return [esc(empName(e)), n(e.id_no || ""), esc(e.job_title || ""), `${n(fmtDate(a.expiry) || "")} ${stPill(a.status)}`, a.days == null ? "" : `<span class="num ${a.days < 0 ? "d-exp" : a.status === "near" ? "d-near" : ""}">${a.days}</span>`]; }));
    }).join("");
  }
  return "";
}

function showReport(k) {
  const st = settings();
  const today = fmtDate(new Date().toISOString());
  $("#printTitle").textContent = t("rep." + k);
  $("#view").innerHTML = `${head(t("rep." + k), t("rep." + k + ".d"), `<button class="btn ghost" id="repBack">← ${esc(t("rep.back"))}</button><button class="btn" data-act="print">🖨 ${esc(t("print"))} / PDF</button>`)}
    <div class="report-doc">
      <div class="report-head"><img src="/logo-navy.png" alt="Novotel"><div><b>${esc(t("rep." + k))}</b><span>${esc(st[L() === "en" ? "hotel_name_en" : "hotel_name_ar"])} — ${esc(t("hr"))}</span></div><div class="rmeta">${esc(t("rep.date"))}: <span class="num">${esc(today)}</span><br>${esc(t("rep.prepared"))}: ${esc(ME.name)}</div></div>
      ${buildReport(k)}
      <div class="report-sign"><div>${esc(t("rep.prepared"))}: ${esc(ME.name)}</div><div>${esc(t("rep.sign"))}: ____________________</div><div>${esc(t("rep.date"))}: <span class="num">${esc(today)}</span></div></div>
    </div>`;
  $("#repBack").addEventListener("click", () => { tableState.report = null; route(); });
}

// ================= global search =================
function setupSearch() {
  const q = $("#gq"), res = $("#gres");
  // Appraisals-only account: no employee files to open — the appraisals page has its own search.
  if (aprRole()) { q.closest(".gsearch")?.classList.add("hidden"); return; }
  const run = () => {
    const s = norm(q.value);
    if (s.length < 2) return res.classList.add("hidden");
    const out = D.employees.filter((e) => [e.name_ar, e.name_en, e.id_no, e.emp_no].some((v) => v && norm(v).includes(s))).slice(0, 20);
    res.innerHTML = out.length
      ? out.map((e) => `<button data-id="${e.id}">${esc(empName(e))}<small>${esc(t(groupOf(e) === "labor" ? "p.labor" : "p.employees"))} • ${esc(e.id_no || "")} • ${esc(e.kind === "labor" ? e.company || "" : e.department || "")}</small></button>`).join("")
      : `<div class="empty" style="padding:12px">${esc(t("none"))}</div>`;
    res.classList.remove("hidden");
    $$("button", res).forEach((b) => b.addEventListener("click", () => { res.classList.add("hidden"); q.value = ""; openProfile(+b.dataset.id); }));
  };
  q.addEventListener("input", run);
  q.addEventListener("focus", run);
  document.addEventListener("click", (e) => { if (!e.target.closest(".gsearch")) res.classList.add("hidden"); });
}

// ================= password =================
function openPassword() {
  const m = modal(`<header><h3>${esc(t("change.password"))}</h3><button class="x" data-close>×</button></header>
    <form class="body" id="pf"><div class="form-grid">
      <div class="full"><label class="fl">${L() === "en" ? "Current password" : "كلمة المرور الحالية"}</label><input class="input" type="password" id="pc" required dir="ltr" autocomplete="current-password"></div>
      <div class="full"><label class="fl">${esc(t("lg.pw.new"))}</label><input class="input" type="password" id="pn" required minlength="10" dir="ltr" autocomplete="new-password"><p class="muted small" style="margin:4px 0 0">${esc(t("lg.r1"))} • ${esc(t("lg.r2"))} • ${esc(t("lg.r3"))}</p></div>
    </div><p class="msg" id="pm"></p></form>
    <footer><button class="btn ghost sm" id="pall" style="margin-inline-end:auto">🚪 ${esc(t("sec.logoutall"))}</button><button class="btn ghost" data-close>${esc(t("cancel"))}</button><button class="btn" id="ps">${esc(t("save"))}</button></footer>`, "sm");
  $("#pall", m.root).addEventListener("click", async () => {
    if (!confirm(t("sec.logoutall.q"))) return;
    try { await api("/api/password", { method: "POST", body: { logout_all: true } }); location.replace("/"); } catch (e) { $("#pm", m.root).className = "msg err"; $("#pm", m.root).textContent = e.message; }
  });
  $("#ps", m.root).addEventListener("click", async () => {
    try {
      await api("/api/password", { method: "POST", body: { current: $("#pc", m.root).value, next: $("#pn", m.root).value } });
      m.close(); toast(t("saved")); setTimeout(() => location.reload(), 800);
    } catch (e) { $("#pm", m.root).className = "msg err"; $("#pm", m.root).textContent = e.message; }
  });
}

// ================= idle lock (30 minutes) =================
const IDLE_MS = 30 * 60e3, PING_MS = 5 * 60e3, LS_KEY = "hr_last_activity";
let lastActivity = Date.now(), lastPing = Date.now();
const readShared = () => { try { return +localStorage.getItem(LS_KEY) || 0; } catch { return 0; } };
const writeShared = (v) => { try { localStorage.setItem(LS_KEY, String(v)); } catch {} };
function setupIdleLock() {
  const touch = () => {
    lastActivity = Date.now();
    writeShared(lastActivity);
    if (lastActivity - lastPing > PING_MS) {
      lastPing = lastActivity;
      fetch("/api/me").then((r) => { if (r.status === 401) location.replace("/?idle=1"); }).catch(() => {});
    }
  };
  ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "wheel"].forEach((ev) => window.addEventListener(ev, touch, { passive: true }));
  writeShared(lastActivity);
  setInterval(async () => {
    if (Date.now() - Math.max(lastActivity, readShared()) >= IDLE_MS) {
      try { await fetch("/api/logout", { method: "POST" }); } catch {}
      location.replace("/?idle=1");
    }
  }, 20e3);
}

// ================= boot =================
(async () => {
  try {
    const me = await api("/api/me");
    if (me.stage && me.stage !== "full") { location.replace("/"); return; }
    ME = me.user;
    FEATURES = me.features || FEATURES;
    await reload();
  } catch (e) {
    if (e.message !== "401") $("#view").innerHTML = `<div class="card empty">⚠ ${esc(e.message)}</div>`;
    return;
  }
  paintChrome();
  renderNav();
  setupSearch();
  setupIdleLock();
  setupQuickAdd();
  $("#menuBtn").onclick = () => $("#side").classList.toggle("open");
  $("#langBtn").onclick = () => { setLang(L() === "ar" ? "en" : "ar"); paintChrome(); renderNav(); route(); };
  $("#themeBtn").onclick = () => {
    const n = isDark() ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", n);
    try { localStorage.setItem("hr_theme", n); } catch {}
    route();
  };
  $("#printBtn").onclick = () => { buildPagePrint(); setTimeout(() => window.print(), 60); };
  document.addEventListener("click", (e) => { if (e.target.closest('[data-act="print"]')) { buildPagePrint(); setTimeout(() => window.print(), 60); } });
  window.addEventListener("hashchange", route);
  route();
})();
