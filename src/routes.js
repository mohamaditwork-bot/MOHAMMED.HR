// API routes. Every request is `/api/<route>`; the hosting adapter passes
// `env` (secrets + the key-value store in env.HR).
import {
  json, sameOrigin, requireUser, getUsers, saveUsers, hashPassword, verifyPassword,
  isLocked, recordFail, clearFails, sessionCookie, clearCookie, ROLES, roleAtLeast, APR_EDIT,
} from "./auth.js";
import { getDb } from "./db.js";
import { TABLES, coerce } from "./schema.js";
import { importWorkbook } from "./importer.js";
import { detectWorkbook, applyUpdateFile, natAr, addLeftIds, closeDone } from "./updates.js";
import { signRoute, appraisalsRoute } from "./appraisals.js";
import { toTrash, trashRoute } from "./trash.js";
import { renewContracts, generalManager, RENEW_BASIS } from "./renewals.js";
import { CRITERIA_SETS, setFor, defaultSetFor } from "../public/js/appraisal-criteria.js";
import { withSecrets, saveSecrets } from "./secrets.js";
import { loginRoutes, rateLimited } from "./login.js";
import { verifyTotp } from "./totp.js";
import { askClaude, aiConfigured, aiProvider, buildContext } from "./ai.js";
import { sendAlertEmail, emailConfigured } from "./alerts.js";
import { DEFAULT_SETTINGS, platformVerdict } from "../public/js/logic.js";

const MAX_UPLOAD = 4 * 1024 * 1024;
const ID_RE = /^\d{5,15}$/;
const readJson = (req) => req.json().catch(() => null);

const SECURITY_HEADERS = {
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "strict-transport-security": "max-age=31536000",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

// Dates come back from Postgres as Date objects (or full timestamps): send plain YYYY-MM-DD.
const DATE_COLS = new Set(["birth_date", "join_date", "start_date", "end_date", "move_date", "issue_date", "expiry_date", "passport_expiry", "due_date", "effective_date", "last_day", "period_from", "period_to", "as_of"]);
function clean(rows) {
  return rows.map((r) => {
    const o = {};
    for (const [k, v] of Object.entries(r)) {
      if (v instanceof Date) o[k] = DATE_COLS.has(k) ? v.toISOString().slice(0, 10) : v.toISOString();
      else if (typeof v === "string" && DATE_COLS.has(k)) o[k] = v.slice(0, 10);
      else o[k] = v;
    }
    return o;
  });
}

async function audit(env, user, action, entity, entityId, details) {
  try {
    const db = await getDb(env);
    await db.query(
      "INSERT INTO audit (user_id, user_name, action, entity, entity_id, details, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [user?.id ?? null, user?.name ?? null, action, entity, entityId == null ? null : String(entityId), details ? JSON.stringify(details) : null, user?.ip ?? null]
    );
  } catch (e) {
    console.error("audit failed", e);
  }
}

export async function getSettings(env) {
  let s = (await env.HR.get("settings", "json")) || {};
  // One-time update (rev 2): 35 days for iqama and all documents, 75 days for contracts.
  if ((s.settings_rev || 0) < 2) {
    s = { ...s, iqama: 35, docs: 35, contracts: 75, contract_renew_days: 75, settings_rev: 2 };
    await env.HR.put("settings", JSON.stringify(s));
  }
  // rev 4: no file archive any more (owner request) — delete every uploaded file once,
  // including copies kept in the recycle bin, to free the database space.
  if ((s.settings_rev || 0) < 4) {
    try {
      const db = await getDb(env);
      await db.query("DELETE FROM attachments");
      await db.query("DROP TABLE IF EXISTS upload_chunks");
      await db.query("UPDATE employees SET photo_id = NULL WHERE photo_id IS NOT NULL");
      await db.query("DELETE FROM trash WHERE entity = 'attachments'");
      await db.query("UPDATE trash SET data = jsonb_set(data, '{related,attachments}', '[]'::jsonb) WHERE data->'related' ? 'attachments'");
      s = { ...s, settings_rev: 4, twofa_required: (s.settings_rev || 0) < 3 ? true : s.twofa_required };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("file cleanup failed", e); }
  }
  // rev 3: two-step verification back on (owner request).
  if ((s.settings_rev || 0) < 3) {
    s = { ...s, twofa_required: true, settings_rev: 3 };
    await env.HR.put("settings", JSON.stringify(s));
  }
  // rev 5 (owner request): exit/re-entry visas are not tracked any more — move them all to the recycle bin;
  // Ajeer (the key document for contractor labor) is flagged earlier: 45 days.
  if ((s.settings_rev || 0) < 5) {
    try {
      const db = await getDb(env);
      for (const d of await db.query("SELECT id FROM documents WHERE doc_type = 'exit_reentry'")) {
        await toTrash(db, "documents", d.id, { name: "إلغاء تتبع تأشيرات الخروج والعودة" });
        await db.query("DELETE FROM documents WHERE id = $1", [d.id]);
      }
      // "Third party" employees are the ones transferred to an outside company: label them منقولين.
      await db.query("UPDATE employees SET company = regexp_replace(company, '^طرف ثالث \\(Third Party\\)', 'منقولين') WHERE company LIKE 'طرف ثالث%'");
      s = { ...s, ajeer: s.ajeer || 45, settings_rev: 5 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("visa cleanup failed", e); }
  }
  // rev 6 (owner request, follow-ups): finished follow-ups from before are removed (kept in the recycle bin),
  // every insurance follow-up is marked done, and actions done with a login account that no longer exists
  // are shown under the current administrator's name (that old admin login was the owner's).
  if ((s.settings_rev || 0) < 6) {
    try {
      const db = await getDb(env);
      for (const r of await db.query("SELECT id FROM tasks WHERE status = 'done'")) {
        await toTrash(db, "tasks", r.id, { name: "تنظيف المتابعات المنجزة" });
        await db.query("DELETE FROM tasks WHERE id = $1", [r.id]);
      }
      await db.query("UPDATE tasks SET status = 'done' WHERE category = 'insurance' AND status = 'open'");
      const users = await getUsers(env);
      const owner = Object.values(users).find((u) => u.role === "admin")?.name;
      const gone = owner ? (await db.query("SELECT DISTINCT user_id, user_name FROM audit WHERE action IN ('renew_contracts', 'renew_contract', 'login') AND user_name IS NOT NULL"))
        .filter((r) => r.user_id && /^\d{10}$/.test(r.user_id) && !users[r.user_id] && r.user_name !== owner) : [];
      for (const { user_id, user_name } of gone) {
        await db.query("UPDATE movements SET notes = replace(notes, $1, $2) WHERE move_type = 'contract' AND notes LIKE '%' || $1 || '%'", [user_name, owner]);
        await db.query(
          `UPDATE documents SET details = jsonb_set(details, '{renewals}',
             (SELECT jsonb_agg(CASE WHEN x->>'by' = $1 THEN jsonb_set(x, '{by}', to_jsonb($2::text)) ELSE x END) FROM jsonb_array_elements(details->'renewals') x))
           WHERE doc_type = 'contract' AND jsonb_typeof(details->'renewals') = 'array' AND details::text LIKE '%' || $1 || '%'`, [user_name, owner]);
        await db.query("UPDATE audit SET user_name = $1 WHERE user_id = $2", [owner, user_id]);
      }
      s = { ...s, settings_rev: 6 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("follow-up cleanup failed", e); }
  }
  // rev 7 (owner request, before publishing): fresh start.
  //  - people removed by hand stay out even after the recycle bin is emptied
  //  - insurance follow-ups removed completely
  //  - contract renewals shown in the general manager's name (looked up by job title)
  //  - safe clean-up of nationalities, mobiles and IBANs
  //  - recycle bin emptied and the activity log cleared (last)
  if ((s.settings_rev || 0) < 7) {
    try {
      const db = await getDb(env);
      const left = await db.query("SELECT DISTINCT data->'row'->>'id_no' AS id FROM trash WHERE entity = 'employees' AND deleted_by = 'تصحيحات'");
      await addLeftIds(db, left.map((r) => r.id));
      await db.query("DELETE FROM tasks WHERE category = 'insurance'");

      const gm = await generalManager(db);
      if (gm?.name_ar) {
        const users = await getUsers(env);
        const admins = Object.values(users).filter((u) => u.role === "admin").map((u) => u.name);
        const gone = (await db.query("SELECT DISTINCT user_id, user_name FROM audit WHERE user_name IS NOT NULL"))
          .filter((r) => r.user_id && /^\d{10}$/.test(r.user_id) && !users[r.user_id]).map((r) => r.user_name);
        for (const name of new Set([...admins, ...gone].filter((n) => n && n !== gm.name_ar))) {
          await db.query("UPDATE movements SET notes = replace(notes, $1, $2) WHERE move_type = 'contract' AND notes LIKE 'تجديد عقد%' AND notes LIKE '%' || $1 || '%'", [name, gm.name_ar]);
          await db.query(
            `UPDATE documents SET details = jsonb_set(details, '{renewals}',
               (SELECT jsonb_agg(CASE WHEN x->>'by' = $1 THEN jsonb_set(x, '{by}', to_jsonb($2::text)) ELSE x END) FROM jsonb_array_elements(details->'renewals') x))
             WHERE doc_type = 'contract' AND jsonb_typeof(details->'renewals') = 'array' AND details::text LIKE '%' || $1 || '%'`, [name, gm.name_ar]);
        }
      }

      for (const e of await db.query("SELECT id, nationality, mobile, iban, name_ar, name_en FROM employees")) {
        const nat = e.nationality ? natAr(e.nationality) : null;
        let mob = e.mobile ? String(e.mobile).replace(/\D/g, "").replace(/^(00966|966)/, "") : null;
        if (mob && mob.length >= 9 && !mob.startsWith("0")) mob = "0" + mob;
        if (mob && (mob.length < 9 || /^0+$/.test(mob))) mob = e.mobile;
        const iban = e.iban ? String(e.iban).replace(/\s+/g, "").toUpperCase() : null;
        const na = e.name_ar ? String(e.name_ar).replace(/\s+/g, " ").trim() : e.name_ar;
        const ne = e.name_en ? String(e.name_en).replace(/\s+/g, " ").trim() : e.name_en;
        if (nat !== e.nationality || mob !== e.mobile || iban !== e.iban || na !== e.name_ar || ne !== e.name_en) {
          await db.query("UPDATE employees SET nationality = $1, mobile = $2, iban = $3, name_ar = $4, name_en = $5 WHERE id = $6", [nat, mob, iban, na, ne, e.id]);
        }
      }

      await db.query("DELETE FROM trash");
      await db.query("DELETE FROM audit");
      s = { ...s, settings_rev: 7 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("publish clean-up failed", e); }
  }
  // rev 8 (owner request): renewals were made because each employee's direct manager filled the renewal
  // form — the history says so instead of naming anyone.
  if ((s.settings_rev || 0) < 8) {
    try {
      const db = await getDb(env);
      await db.query(
        "UPDATE movements SET notes = $1 WHERE move_type = 'contract' AND notes LIKE 'تجديد عقد تلقائي (سنة) —%'",
        [`تجديد عقد تلقائي (سنة) — ${RENEW_BASIS.form}`]);
      await db.query(
        `UPDATE documents SET details = jsonb_set(details, '{renewals}',
           (SELECT jsonb_agg(jsonb_set(x, '{by}', to_jsonb(CASE x->>'basis' WHEN 'appraisal' THEN $2::text WHEN 'file' THEN $3::text ELSE $1::text END)))
              FROM jsonb_array_elements(details->'renewals') x))
         WHERE doc_type = 'contract' AND jsonb_typeof(details->'renewals') = 'array' AND jsonb_array_length(details->'renewals') > 0`,
        [RENEW_BASIS.form, RENEW_BASIS.appraisal, RENEW_BASIS.file]);
      s = { ...s, settings_rev: 8 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("renewal wording update failed", e); }
  }
  // rev 9 (owner request): contract renewals carry no note; appraisals still waiting for the manager
  // get the criteria of the employee's department.
  if ((s.settings_rev || 0) < 9) {
    try {
      const db = await getDb(env);
      await db.query("UPDATE movements SET notes = NULL WHERE move_type = 'contract' AND notes LIKE 'تجديد عقد تلقائي%'");
      const open = await db.query(
        "SELECT a.id, e.department, e.job_title FROM appraisals a JOIN employees e ON e.id = a.employee_id WHERE a.status = 'manager' AND a.criteria IS NULL");
      for (const a of open) {
        const key = setFor(a.department, a.job_title);
        await db.query("UPDATE appraisals SET criteria = $1, criteria_set = $2 WHERE id = $3", [JSON.stringify(CRITERIA_SETS[key].criteria), key, a.id]);
      }
      s = { ...s, settings_rev: 9 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 9 update failed", e); }
  }
  // rev 10 (owner request): platform rows that are matched (مطابق) carry no note.
  if ((s.settings_rev || 0) < 10) {
    try {
      const db = await getDb(env);
      await db.query("UPDATE employees SET platform = platform - 'note' WHERE platform->>'result' = 'مطابق' AND platform ? 'note'");
      s = { ...s, settings_rev: 10 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 10 update failed", e); }
  }
  // rev 11 (owner request): read-only accounts for the General Manager (everything) and the housing
  // supervisor (contractor labour only). Username = ID number, first password = ID number, which must be
  // changed at first sign-in, then two-step verification is set up. A deleted account is never re-created.
  if ((s.settings_rev || 0) < 11) {
    try {
      const db = await getDb(env);
      const gm = await generalManager(db);
      const hs = await db.query(
        "SELECT id_no, name_ar, name_en FROM employees WHERE status <> 'left' AND kind = 'staff' AND job_title ~* 'housing\\s*supervisor'");
      const want = [];
      if (gm) want.push({ ...gm, role: "viewer" });
      if (hs.length === 1) want.push({ ...hs[0], role: "labor_viewer" });
      const users = await getUsers(env);
      const removed = new Set((await env.HR.get("users_removed", "json")) || []);
      let changed = false;
      for (const p of want) {
        const id = String(p.id_no || "");
        if (!/^[12]\d{9}$/.test(id) || users[id] || removed.has(id)) continue;
        const name = p.name_ar || p.name_en || id;
        users[id] = { name, role: p.role, hash: await hashPassword(id), must_change: true, sv: 1 };
        changed = true;
        await audit(env, { name: "النظام" }, "create", "user", id, { name, role: p.role });
      }
      if (changed) await saveUsers(env, users);
      s = { ...s, settings_rev: 11 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 11 update failed", e); }
  }
  // rev 12 (owner request): the HR editors sign in from scratch (ID number, new password, new two-step).
  if ((s.settings_rev || 0) < 12) {
    try {
      const db = await getDb(env);
      const hr = new Set((await db.query(
        "SELECT id_no FROM employees WHERE status <> 'left' AND department ~* '(الموارد البشرية|human|people)'")).map((r) => String(r.id_no)));
      const users = await getUsers(env);
      let changed = false;
      for (const [id, rec] of Object.entries(users)) {
        if (rec.role !== "editor" || !hr.has(id)) continue;
        await resetLogin(env, rec, id);
        changed = true;
        await audit(env, { name: "النظام" }, "reset_login", "user", id, { name: rec.name });
      }
      if (changed) await saveUsers(env, users);
      s = { ...s, settings_rev: 12 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 12 update failed", e); }
  }
  // rev 13 (owner request): the housing supervisor's account may add/edit contractor labour (still labour only).
  if ((s.settings_rev || 0) < 13) {
    try {
      const db = await getDb(env);
      const hs = await db.query("SELECT id_no FROM employees WHERE status <> 'left' AND kind = 'staff' AND job_title ~* 'housing\\s*supervisor'");
      const users = await getUsers(env);
      let changed = false;
      for (const h of hs) {
        const rec = users[String(h.id_no)];
        if (rec && rec.role === "labor_viewer") {
          rec.role = "labor_editor";
          changed = true;
          await audit(env, { name: "النظام" }, "update", "user", String(h.id_no), { name: rec.name, role: "labor_editor" });
        }
      }
      if (changed) await saveUsers(env, users);
      s = { ...s, settings_rev: 13 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 13 update failed", e); }
  }
  // rev 14 (owner request): the People & Culture supervisor signs in from scratch again.
  if ((s.settings_rev || 0) < 14) {
    try {
      const db = await getDb(env);
      const ps = await db.query("SELECT id_no FROM employees WHERE status <> 'left' AND kind = 'staff' AND job_title ~* 'people\\s*&\\s*culture\\s*supervisor'");
      const users = await getUsers(env);
      let changed = false;
      for (const p of ps) {
        const id = String(p.id_no), rec = users[id];
        if (rec && rec.role === "editor") {
          await resetLogin(env, rec, id);
          changed = true;
          await audit(env, { name: "النظام" }, "reset_login", "user", id, { name: rec.name });
        }
      }
      if (changed) await saveUsers(env, users);
      s = { ...s, settings_rev: 14 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 14 update failed", e); }
  }
  // rev 15 (owner request): appraisals still waiting for the manager on the plain Accor form get Accor + their
  // department's job criteria (internal customer focus for back-of-house). The signing links stay the same.
  if ((s.settings_rev || 0) < 15) {
    try {
      const db = await getDb(env);
      const rows = await db.query(
        "SELECT a.id, e.department, e.job_title FROM appraisals a JOIN employees e ON e.id = a.employee_id WHERE a.status = 'manager' AND a.criteria_set = 'accor'");
      for (const a of rows) {
        const key = defaultSetFor(a.department, a.job_title);
        if (!CRITERIA_SETS[key]) continue;
        await db.query("UPDATE appraisals SET criteria = $1, criteria_set = $2 WHERE id = $3 AND status = 'manager'", [JSON.stringify(CRITERIA_SETS[key].criteria), key, a.id]);
      }
      s = { ...s, settings_rev: 15 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 15 update failed", e); }
  }
  // rev 16 (owner request): a read-only account for the Director of Operations (looked up by job title, as for
  // the GM in rev 11). Username = ID number, first password = ID number, changed at first sign-in, then two-step
  // verification. An existing or deleted account is left alone.
  if ((s.settings_rev || 0) < 16) {
    try {
      const db = await getDb(env);
      const ops = await db.query(
        "SELECT id_no, name_ar, name_en FROM employees WHERE status <> 'left' AND kind = 'staff' AND job_title ~* 'di?e?r?e?c?tor\\s+of\\s+operation'");
      const users = await getUsers(env);
      const removed = new Set((await env.HR.get("users_removed", "json")) || []);
      const p = ops.length === 1 ? ops[0] : null, id = String(p?.id_no || "");
      if (p && /^[12]\d{9}$/.test(id) && !users[id] && !removed.has(id)) {
        const name = p.name_ar || p.name_en || id;
        users[id] = { name, role: "viewer", hash: await hashPassword(id), must_change: true, sv: 1 };
        await saveUsers(env, users);
        await audit(env, { name: "النظام" }, "create", "user", id, { name, role: "viewer" });
      }
      s = { ...s, settings_rev: 16 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 16 update failed", e); }
  }
  // rev 17 (owner request): the leaves feature is removed. Every current leave record moves to the recycle
  // bin (restorable from there) in one statement, so a record is never lost or binned twice. The table stays.
  if ((s.settings_rev || 0) < 17) {
    try {
      const db = await getDb(env);
      await db.query(`WITH gone AS (DELETE FROM leaves RETURNING *)
        INSERT INTO trash (entity, entity_id, label, data, extra_count, deleted_by)
        SELECT 'leaves', g.id::text, COALESCE(e.name_ar, e.name_en, '—') || ' — ' || to_char(g.start_date, 'YYYY-MM-DD'),
               jsonb_build_object('row', to_jsonb(g), 'related', '{}'::jsonb), 0, 'النظام'
        FROM gone g LEFT JOIN employees e ON e.id = g.employee_id`);
      s = { ...s, settings_rev: 17 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 17 update failed", e); }
  }
  // rev 18 (owner request): the platform matching result + note are worked out from the marks (update files used
  // to change the marks only, so a result could stay «مطابق» after a contract ended, or keep a note that no longer
  // applied). Recompute them once for every current staff member; later uploads keep them in step.
  if ((s.settings_rev || 0) < 18) {
    try {
      const db = await getDb(env);
      const rows = await db.query("SELECT id, id_no, nationality, platform FROM employees WHERE kind = 'staff' AND status <> 'left' AND platform IS NOT NULL");
      for (const r of rows) {
        const p = (typeof r.platform === "string" ? JSON.parse(r.platform || "{}") : r.platform) || {};
        const v = platformVerdict(p, r);
        if (p.result === v.result && (p.note || null) === v.note) continue;
        const np = { ...p, result: v.result };
        if (v.note) np.note = v.note; else delete np.note;
        await db.query("UPDATE employees SET platform = $1 WHERE id = $2", [JSON.stringify(np), r.id]);
      }
      s = { ...s, settings_rev: 18 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 18 update failed", e); }
  }
  // rev 19 (owner request): an appraisals-only account for the Training Manager (training & development runs the
  // appraisals and contract renewals), looked up by job title as in rev 16. Username = ID number, first password =
  // ID number, changed at first sign-in, then two-step verification. A read-only account for that person becomes
  // appraisals-only; a deleted account or one with more access is left alone.
  if ((s.settings_rev || 0) < 19) {
    try {
      const db = await getDb(env);
      const tm = await db.query("SELECT id_no, name_ar, name_en FROM employees WHERE status <> 'left' AND kind = 'staff' AND job_title ~* 'training'");
      const users = await getUsers(env);
      const removed = new Set((await env.HR.get("users_removed", "json")) || []);
      const p = tm.length === 1 ? tm[0] : null, id = String(p?.id_no || "");
      if (p && /^[12]\d{9}$/.test(id) && !removed.has(id)) {
        const name = p.name_ar || p.name_en || id;
        if (!users[id]) {
          users[id] = { name, role: "apr_editor", hash: await hashPassword(id), must_change: true, sv: 1 };
          await saveUsers(env, users);
          await audit(env, { name: "النظام" }, "create", "user", id, { name, role: "apr_editor" });
        } else if (users[id].role === "viewer") {
          users[id] = { ...users[id], role: "apr_editor" };
          await saveUsers(env, users);
          await audit(env, { name: "النظام" }, "update", "user", id, { name: users[id].name, role: "apr_editor" });
        }
      }
      s = { ...s, settings_rev: 19 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 19 update failed", e); }
  }
  // rev 20 (owner request): only the HR & GR Supervisor and the People & Culture Manager approve appraisals as HR
  // (looked up by job title). Every other account — editors and the appraisals-only role included — loses it.
  // The admin can change it per account on the users page afterwards.
  if ((s.settings_rev || 0) < 20) {
    try {
      const db = await getDb(env);
      const ok = new Set((await db.query(
        "SELECT id_no FROM employees WHERE status <> 'left' AND kind = 'staff' AND (job_title ~* 'hr\\s*&\\s*gr\\s*supervisor' OR job_title ~* 'people\\s*&\\s*culture\\s*manager')")).map((r) => String(r.id_no)));
      const users = await getUsers(env);
      for (const [id, rec] of Object.entries(users)) {
        const want = ok.has(id);
        if (want === !!rec.hr_approver) continue;
        if (want) rec.hr_approver = true; else delete rec.hr_approver;
        await audit(env, { name: "النظام" }, "update", "user", id, { name: rec.name, hr_approver: want });
      }
      await saveUsers(env, users);
      s = { ...s, settings_rev: 20 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 20 update failed", e); }
  }
  // rev 21 (owner request): engineering job forms (HSE, shift engineer, maintenance supervisor). Appraisals still
  // waiting for the manager, not rated yet, move to the employee's job form; the signing links stay the same.
  if ((s.settings_rev || 0) < 21) {
    try {
      const db = await getDb(env);
      const NEW = new Set(["accor_hse", "accor_shift_engineer", "accor_maint_supervisor"]);
      const rows = await db.query(
        `SELECT a.id, e.department, e.job_title FROM appraisals a JOIN employees e ON e.id = a.employee_id
          WHERE a.status = 'manager' AND a.scores IS NULL AND a.criteria_set IN ('accor_engineering', 'accor_security', 'accor_general')`);
      let moved = 0;
      for (const a of rows) {
        const key = defaultSetFor(a.department, a.job_title);
        if (!NEW.has(key)) continue;
        await db.query("UPDATE appraisals SET criteria = $1, criteria_set = $2 WHERE id = $3 AND status = 'manager' AND scores IS NULL",
          [JSON.stringify(CRITERIA_SETS[key].criteria), key, a.id]);
        moved++;
      }
      if (moved) await audit(env, { name: "النظام" }, "apr_forms", "appraisals", null, { moved });
      s = { ...s, settings_rev: 21 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 21 update failed", e); }
  }
  // rev 22 (owner request): safety titles in engineering («Safety Agent», «Safety Supervisor») use the HSE form.
  // Their appraisals still waiting for the manager, not rated yet, move to it; the signing links stay the same.
  if ((s.settings_rev || 0) < 22) {
    try {
      const db = await getDb(env);
      const rows = await db.query(
        `SELECT a.id, e.department, e.job_title FROM appraisals a JOIN employees e ON e.id = a.employee_id
          WHERE a.status = 'manager' AND a.scores IS NULL AND a.criteria_set IN ('accor_engineering', 'accor_maint_supervisor')`);
      let moved = 0;
      for (const a of rows) {
        if (defaultSetFor(a.department, a.job_title) !== "accor_hse") continue;
        await db.query("UPDATE appraisals SET criteria = $1, criteria_set = 'accor_hse' WHERE id = $2 AND status = 'manager' AND scores IS NULL",
          [JSON.stringify(CRITERIA_SETS.accor_hse.criteria), a.id]);
        moved++;
      }
      if (moved) await audit(env, { name: "النظام" }, "apr_forms", "appraisals", null, { moved });
      s = { ...s, settings_rev: 22 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 22 update failed", e); }
  }
  // rev 23 (owner request): the Director of Operations signs in from scratch (ID number, new password, new
  // two-step, signed out everywhere). Without an account he gets a read-only one, like the General Manager's.
  if ((s.settings_rev || 0) < 23) {
    try {
      const db = await getDb(env);
      const ds = await db.query(
        "SELECT id_no, name_ar, name_en FROM employees WHERE status <> 'left' AND kind = 'staff' AND job_title ~* 'di[er]{1,3}ctor\\s*of\\s*operation'");
      if (ds.length === 1 && /^[12]\d{9}$/.test(String(ds[0].id_no || ""))) {
        const id = String(ds[0].id_no), users = await getUsers(env);
        if (users[id]) {
          await resetLogin(env, users[id], id);
          await audit(env, { name: "النظام" }, "reset_login", "user", id, { name: users[id].name });
        } else {
          const name = ds[0].name_ar || ds[0].name_en || id;
          users[id] = { name, role: "viewer", hash: await hashPassword(id), must_change: true, sv: 1 };
          const removed = new Set((await env.HR.get("users_removed", "json")) || []);
          if (removed.delete(id)) await env.HR.put("users_removed", JSON.stringify([...removed]));
          await audit(env, { name: "النظام" }, "create", "user", id, { name, role: "viewer" });
        }
        await saveUsers(env, users);
      }
      s = { ...s, settings_rev: 23 };
      await env.HR.put("settings", JSON.stringify(s));
    } catch (e) { console.error("rev 23 update failed", e); }
  }
  return { ...DEFAULT_SETTINGS, ...s };
}

async function loadAll(env) {
  const db = await getDb(env);
  const out = {};
  for (const [t, cfg] of Object.entries(TABLES)) out[t] = clean(await db.query(`SELECT * FROM ${t} ORDER BY ${cfg.order}`));
  out.attachments = []; // the system keeps data only — no uploaded files
  out.housing = clean(await db.query("SELECT id, room, room_type, name, department, position, mobile, nationality, employee_id, empty, note FROM housing ORDER BY id"));
  out.storage = (await db.query("SELECT pg_database_size(current_database()) AS bytes"))[0]?.bytes ?? null;
  out.appraisals = clean(await db.query(
    `SELECT id, employee_id, period, manager_name, manager_title, status, total, grade, decision, decision_note, employee_wish, purpose, criteria_set,
            manager_signed_at, employee_signed_at, hr_name, hr_signed_at, zipped_at, token_mgr, token_emp, expires_at, created_by, created_at FROM appraisals ORDER BY created_at DESC`));
  // Read-only history for the dashboard, filled by the Master and attendance uploads.
  out.leavers = clean(await db.query("SELECT id, id_no, name, kind, department, company, position, join_date, last_day, reason, source FROM leavers ORDER BY last_day DESC NULLS LAST, id"));
  out.attendance = clean(await db.query("SELECT id, period, period_from, period_to, as_of, emp_no, employee_id, name, department, counts, days FROM attendance ORDER BY period, emp_no"));
  return out;
}

// ---------- auth ----------



// Back to first sign-in: username and password = ID number, new password required, two-step set up
// again from scratch, and every open session signed out.
async function resetLogin(env, rec, id) {
  rec.hash = await hashPassword(id);
  rec.must_change = true;
  delete rec.totp; delete rec.backup; delete rec.totp_pending;
  rec.sv = (rec.sv || 0) + 1;
  await clearFails(env, id);
  await clearFails(env, `2fa:${id}`);
}

async function users(req, env) {
  const me = await requireUser(env, req, { admin: true });
  if (me instanceof Response) return me;
  const all = await getUsers(env);
  const list = () => json({ users: Object.entries(all).map(([id, u]) => ({ id, name: u.name, role: u.role, hr_approver: !!u.hr_approver, twofa: !!u.totp?.on, must_change: !!u.must_change })) });
  if (req.method === "GET") return list();
  const body = await readJson(req);
  if (!body) return json({ error: "بيانات غير صحيحة" }, 400);
  const id = String(body.id || "").trim();
  if (!ID_RE.test(id)) return json({ error: "رقم الهوية غير صحيح" }, 400);
  if (req.method === "DELETE") {
    if (id === me.id) return json({ error: "ما تقدر تحذف حسابك" }, 400);
    delete all[id];
    await saveUsers(env, all);
    // Remember it so the hosting seed list does not bring it back.
    const removed = new Set((await env.HR.get("users_removed", "json")) || []);
    removed.add(id);
    await env.HR.put("users_removed", JSON.stringify([...removed]));
    await audit(env, me, "delete", "user", id);
    return list();
  }
  if (body.reset_login && all[id]) {
    if (id === me.id) return json({ error: "ما تقدر تعيد ضبط حسابك من هنا" }, 400);
    await resetLogin(env, all[id], id);
    await saveUsers(env, all);
    await audit(env, me, "reset_login", "user", id);
    return list();
  }
  if (body.reset2fa && all[id]) {
    delete all[id].totp; delete all[id].backup; delete all[id].totp_pending;
    all[id].sv = (all[id].sv || 0) + 1;
    await saveUsers(env, all);
    await clearFails(env, `2fa:${id}`);
    await audit(env, me, "reset_2fa", "user", id);
    return list();
  }
  const name = String(body.name || all[id]?.name || "").trim();
  if (!name) return json({ error: "اكتب الاسم" }, 400);
  const role = ROLES.includes(body.role) ? body.role : "viewer";
  // New users get their ID number as password unless one is given.
  const pw = body.password ? String(body.password) : all[id] ? null : id;
  if (pw && pw.length < 6) return json({ error: "كلمة المرور 6 خانات على الأقل" }, 400);
  if (id === me.id && role !== "admin") return json({ error: "ما تقدر تشيل صلاحية المدير عن نفسك" }, 400);
  const existed = Boolean(all[id]);
  const removedList = (await env.HR.get("users_removed", "json")) || [];
  if (removedList.includes(id)) await env.HR.put("users_removed", JSON.stringify(removedList.filter((x) => x !== id)));
  const weak = pw && (pw === id || pw.length < 10 || !/[A-Za-z\u0600-\u06FF]/.test(pw) || !/\d/.test(pw));
  // Appraisal approval (HR signature) is a separate yes/no per account; it stays as it is unless sent.
  const hrApprover = typeof body.hr_approver === "boolean" ? body.hr_approver : !!all[id]?.hr_approver;
  all[id] = { ...(all[id] || {}), name, role, hash: pw ? await hashPassword(pw) : all[id].hash, ...(pw ? { must_change: !!weak, sv: (all[id]?.sv || 0) + 1 } : {}) };
  if (hrApprover) all[id].hr_approver = true; else delete all[id].hr_approver;
  await saveUsers(env, all);
  await clearFails(env, id);
  await audit(env, me, existed ? "update" : "create", "user", id, { name, role, hr_approver: hrApprover });
  return list();
}

// ---------- data ----------
// Labour only (contractor labour and the transferred «منقولين» who work here on Ajeer), and only rows linked to them.
// Anything not tied to a labourer (recruitment, Saudization rules, appraisals, storage...) is left out.
// A labour editor may still change contractor labour only (see laborScope): the transferred are view-only there.
const MOVED_CO = /^(منقولين|طرف ثالث)/;
function laborOnly(data) {
  const emps = (data.employees || []).filter((e) => e.kind === "labor");
  const ids = new Set(emps.map((e) => e.id)), idNos = new Set(emps.map((e) => String(e.id_no)));
  const out = { employees: emps, attachments: [], appraisals: [], storage: null };
  for (const [t, rows] of Object.entries(data)) {
    if (t in out || !Array.isArray(rows)) continue;
    if (t === "housing") out[t] = rows; // the housing supervisor looks after every room
    else if (["documents", "dependents", "insurance", "movements"].includes(t)) out[t] = rows.filter((r) => ids.has(r.employee_id));
    else if (t === "tasks") out[t] = rows.filter((r) => r.id_no && idNos.has(String(r.id_no)));
    else out[t] = [];
  }
  return out;
}
const LABOR_ROLES = new Set(["labor_viewer", "labor_editor"]);
const LABOR_TABLES = new Set(["employees", "documents", "dependents", "insurance", "movements"]);
const LABOR_ONLY = "هذي الصلاحية للعمالة فقط";
async function isLaborEmp(db, empId) {
  const id = parseInt(empId, 10);
  if (!id) return false;
  const e = (await db.query("SELECT kind, company FROM employees WHERE id = $1", [id]))[0];
  return !!e && e.kind === "labor" && !MOVED_CO.test(String(e.company || "").trim());
}
// What a labour editor may change: contractor labour (not staff, not transferred) and rows linked to them.
async function laborScope(db, table, method, body, data) {
  if (!LABOR_TABLES.has(table)) return LABOR_ONLY;
  if (table === "employees") {
    if (data && "company" in data && MOVED_CO.test(String(data.company || "").trim())) return LABOR_ONLY;
    if (method === "POST") { data.kind = "labor"; return null; }
    if (!(await isLaborEmp(db, body.id))) return LABOR_ONLY;
    if (data && "kind" in data && data.kind !== "labor") return LABOR_ONLY;
    return null;
  }
  if (method !== "POST") {
    const row = (await db.query(`SELECT employee_id FROM ${table} WHERE id = $1`, [parseInt(body.id, 10) || 0]))[0];
    if (!row || !(await isLaborEmp(db, row.employee_id))) return LABOR_ONLY;
  }
  if (method === "POST" || (data && "employee_id" in data)) {
    if (!(await isLaborEmp(db, data?.employee_id))) return LABOR_ONLY;
  }
  return null;
}
// Appraisals & renewals only (training & development): current staff with the fields an appraisal needs, their
// contracts (renewal dates) and every appraisal with its signing links. No salaries, no other records.
const APR_EMP_COLS = ["id", "kind", "status", "emp_no", "name_ar", "name_en", "id_no", "nationality", "gender", "mobile", "email", "department", "job_title", "join_date", "start_date", "company"];
function aprOnly(data) {
  const withApr = new Set((data.appraisals || []).map((a) => a.employee_id));
  const emps = (data.employees || []).filter((e) => (e.kind === "staff" && e.status !== "left") || withApr.has(e.id))
    .map((e) => Object.fromEntries(APR_EMP_COLS.map((k) => [k, e[k] ?? null])));
  const ids = new Set(emps.map((e) => e.id));
  const out = { employees: emps, appraisals: data.appraisals || [], attachments: [], storage: null };
  for (const [t, rows] of Object.entries(data)) {
    if (t in out || !Array.isArray(rows)) continue;
    out[t] = t === "documents" ? rows.filter((d) => d.doc_type === "contract" && ids.has(d.employee_id)) : [];
  }
  return out;
}
const publicSettings = (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !/email|key|secret|token/i.test(k)));

async function all(req, env) {
  const u = await requireUser(env, req, { role: "labor_viewer" });
  if (u instanceof Response) return u;
  if (LABOR_ROLES.has(u.role)) return json({ ...laborOnly(await loadAll(env)), settings: publicSettings(await getSettings(env)) });
  if (u.role === "apr_editor") return json({ ...aprOnly(await loadAll(env)), settings: publicSettings(await getSettings(env)) });
  const data = await loadAll(env);
  // Signing links act as signatures — only people who may edit get them.
  if (!APR_EDIT.has(u.role)) for (const a of data.appraisals || []) { a.token_mgr = null; a.token_emp = null; }
  return json({ ...data, settings: await getSettings(env) });
}

async function rows(req, env) {
  const url = new URL(req.url);
  const table = url.searchParams.get("table");
  const cfg = TABLES[table];
  if (!cfg) return json({ error: "جدول غير معروف" }, 400);
  const write = req.method !== "GET";
  const u = await requireUser(env, req, { role: write ? "labor_viewer" : "viewer" });
  if (u instanceof Response) return u;
  const laborEd = write && u.role === "labor_editor";
  if (write && !laborEd && !roleAtLeast(u.role, "editor")) return json({ error: "ما عندك صلاحية تعديل" }, 403);
  if (write && table === "leaves" && req.method !== "DELETE") return json({ error: "خيار الإجازات محذوف من النظام" }, 410);
  const db = await getDb(env);

  if (req.method === "GET") return json({ rows: clean(await db.query(`SELECT * FROM ${table} ORDER BY ${cfg.order}`)) });

  const body = await readJson(req);
  if (!body) return json({ error: "بيانات غير صحيحة" }, 400);

  if (req.method === "DELETE") {
    const id = parseInt(body.id, 10);
    if (!id) return json({ error: "رقم السجل مفقود" }, 400);
    if (laborEd) { const no = await laborScope(db, table, "DELETE", body, null); if (no) return json({ error: no }, 403); }
    const snap = await toTrash(db, table, id, u);
    const before = snap ? [snap.row] : [];
    await db.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
    await audit(env, u, "delete", table, id, before[0] ? { name: before[0].name_ar || before[0].name || before[0].title || before[0].member_name } : null);
    return json({ ok: true });
  }

  const data = {};
  for (const [col, type] of Object.entries(cfg.cols)) {
    if (col in body) data[col] = coerce(type, body[col]);
  }
  // Leave length: inclusive days between the two dates when not given.
  if (table === "leaves" && data.start_date && data.end_date && (data.days === null || data.days === undefined)) {
    const d = Math.round((Date.parse(data.end_date) - Date.parse(data.start_date)) / 864e5) + 1;
    if (d < 1) return json({ error: "تاريخ النهاية قبل البداية" }, 400);
    data.days = d;
  }
  if (laborEd) { const no = await laborScope(db, table, req.method, body, data); if (no) return json({ error: no }, 403); }
  if (req.method === "POST") {
    for (const r of cfg.required) if (data[r] === null || data[r] === undefined) return json({ error: `الحقل مطلوب: ${r}` }, 400);
    const cols = Object.keys(data);
    try {
      const out = await db.query(
        `INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map((_, i) => "$" + (i + 1)).join(",")}) RETURNING *`,
        cols.map((c) => data[c])
      );
      await audit(env, u, "create", table, out[0].id, data);
      const warning = table === "leaves" ? await syncLeaveVisa(db, out[0]) : null;
      return json({ row: clean(out)[0], warning });
    } catch (e) {
      return json({ error: dbError(e) }, 400);
    }
  }
  if (req.method === "PUT") {
    const id = parseInt(body.id, 10);
    if (!id) return json({ error: "رقم السجل مفقود" }, 400);
    for (const r of cfg.required) if (r in data && (data[r] === null || data[r] === "")) return json({ error: `الحقل مطلوب: ${r}` }, 400);
    const cols = Object.keys(data);
    if (!cols.length) return json({ error: "لا يوجد تعديل" }, 400);
    const sets = cols.map((c, i) => `${c} = $${i + 1}`);
    if (cfg.touch) sets.push("updated_at = now()");
    try {
      const out = await db.query(
        `UPDATE ${table} SET ${sets.join(", ")} WHERE id = $${cols.length + 1} RETURNING *`,
        [...cols.map((c) => data[c]), id]
      );
      if (!out.length) return json({ error: "السجل غير موجود" }, 404);
      await audit(env, u, "update", table, id, data);
      const warning = table === "leaves" ? await syncLeaveVisa(db, out[0]) : null;
      return json({ row: clean(out)[0], warning });
    } catch (e) {
      return json({ error: dbError(e) }, 400);
    }
  }
  return json({ error: "طريقة غير مسموحة" }, 405);
}

function dbError(e) {
  const m = String(e && e.message || e);
  if (/unique|duplicate/i.test(m)) return "القيمة موجودة مسبقًا (رقم هوية أو وثيقة مكررة)";
  if (/foreign key/i.test(m)) return "السجل المرتبط غير موجود";
  console.error(e);
  return "تعذر الحفظ";
}

// ---------- attachments (stored in Postgres, max 4 MB each) ----------

// Exit/re-entry visas are no longer tracked: a leave outside the Kingdom just keeps its flag.
async function syncLeaveVisa() {
  return null;
}

async function importXlsx(req, env) {
  const u = await requireUser(env, req, { role: "editor" });
  if (u instanceof Response) return u;
  const buf = new Uint8Array(await req.arrayBuffer());
  if (!buf.length) return json({ error: "الملف فاضي" }, 400);
  if (buf.length > MAX_UPLOAD) return json({ error: "الملف أكبر من 4 ميجا" }, 413);
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) return json({ error: "الملف لازم يكون Excel بصيغة xlsx" }, 400);
  const db = await getDb(env);
  let result;
  try {
    const { wb, type } = detectWorkbook(buf);
    if (!type) return json({ error: "ما قدرت أتعرف على نوع الملف — تأكد إنه من قوى/مقيم/Casual أو ملف الموظفين الرئيسي" }, 400);
    if (type.key !== "main") {
      const rep = await applyUpdateFile(db, wb, type);
      await audit(env, u, "import", type.key, null, { summary: rep.summary, changes: rep.changes.length });
      return json({ ok: true, update: rep });
    }
    result = await importWorkbook(db, buf);
  } catch (e) {
    console.error(e);
    return json({ error: "تعذر قراءة الملف: " + e.message }, 400);
  }
  // Keep the workbook's alert thresholds the first time.
  const current = (await env.HR.get("settings", "json")) || {};
  if (!current.imported_thresholds && result.settings) {
    await env.HR.put("settings", JSON.stringify({ ...current, ...result.settings, imported_thresholds: true }));
  }
  await audit(env, u, "import", "workbook", null, result.stats);
  return json({ ok: true, stats: result.stats });
}

async function settings(req, env) {
  if (req.method === "GET") {
    const u = await requireUser(env, req);
    if (u instanceof Response) return u;
    return json({ settings: await getSettings(env), keys: env.KEY_SOURCE || {} });
  }
  const u = await requireUser(env, req, { admin: true });
  if (u instanceof Response) return u;
  const body = (await readJson(req)) || {};
  const current = await getSettings(env);
  const next = { ...current };
  for (const k of ["iqama", "contracts", "docs", "ajeer"]) if (k in body) next[k] = Math.max(1, Math.min(365, parseInt(body[k], 10) || current[k]));
  if ("saudization_target" in body) {
    const t = body.saudization_target === "" || body.saudization_target === null ? null : Number(body.saudization_target);
    next.saudization_target = t === null || (t >= 0 && t <= 100) ? t : current.saudization_target;
  }
  if ("contract_autorenew" in body) next.contract_autorenew = Boolean(body.contract_autorenew);
  if ("twofa_required" in body) next.twofa_required = Boolean(body.twofa_required);
  if ("contract_renew_days" in body) next.contract_renew_days = Math.max(1, Math.min(180, parseInt(body.contract_renew_days, 10) || 75));
  if ("owner_email" in body) {
    const e = String(body.owner_email || "").trim().toLowerCase();
    if (e && !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(e)) return json({ error: "اكتب بريد واحد صحيح" }, 400);
    next.owner_email = e || null;
  }
  delete next.alert_emails;
  for (const k of ["hotel_name_ar", "hotel_name_en"]) if (body[k]) next[k] = String(body[k]).slice(0, 120);
  await env.HR.put("settings", JSON.stringify(next));
  await audit(env, u, "update", "settings", null, body);
  return json({ settings: next });
}

async function auditLog(req, env) {
  const u = await requireUser(env, req, { admin: true });
  if (u instanceof Response) return u;
  const db = await getDb(env);
  return json({ rows: clean(await db.query("SELECT * FROM audit ORDER BY id DESC LIMIT 500")) });
}

async function ai(req, env) {
  const u = await requireUser(env, req);
  if (u instanceof Response) return u;
  const body = (await readJson(req)) || {};
  const mode = ["chat", "insights", "saudization", "screen"].includes(body.mode) ? body.mode : "chat";
  const lang = body.lang === "en" ? "en" : "ar";
  const data = await loadAll(env);
  const st = await getSettings(env);
  let messages = Array.isArray(body.messages) ? body.messages : [];
  messages = messages
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (mode === "screen") {
    const a = data.applicants.find((x) => x.id === parseInt(body.applicant_id, 10));
    if (!a) return json({ error: "المتقدم غير موجود" }, 404);
    const job = data.jobs.find((j) => j.id === a.job_id);
    messages = [{
      role: "user",
      content: `Job: ${job ? `${job.title} — ${job.department || ""}${job.saudi_only ? " (Saudi only)" : ""}\n${job.description || ""}` : "not linked"}\n\nApplicant: ${a.name}, nationality ${a.nationality || "-"}, expected salary ${a.expected_salary ?? "-"}, source ${a.source || "-"}\nNotes: ${a.notes || "-"}\nCV:\n${(a.cv_text || "").slice(0, 12000)}`,
    }];
  }
  if (mode === "chat" && (!messages.length || messages[messages.length - 1].role !== "user")) {
    return json({ error: "اكتب سؤالك" }, 400);
  }
  try {
    const out = await askClaude(env, { messages, context: buildContext({ ...data, rules: data.saud_rules, appraisals: data.appraisals }, st, { strict: aiProvider(env) === "gemini" }), mode, lang });
    if (mode === "screen" && out.text) {
      const db = await getDb(env);
      await db.query("UPDATE applicants SET ai_summary = $1 WHERE id = $2", [out.text.slice(0, 8000), parseInt(body.applicant_id, 10)]);
    }
    return json(out);
  } catch (e) {
    console.error("AI error", e?.status, e?.message);
    if (e.notConfigured) return json({ error: "الذكاء الاصطناعي غير مفعّل — المدير يضيف مفتاح Google Gemini من الإعدادات ← مفاتيح الخدمات" }, 503);
    if (e.empty) return json({ error: e.message }, 502);
    if (e.status >= 500) return json({ error: `خدمة الذكاء الاصطناعي (${e.upstream ? "Google Gemini" : "Claude"}) مشغولة الحين — حاول بعد دقيقة` }, 503);
    if (e.status === 429) return json({ error: e.free ? "انتهى الحد المسموح من Gemini لهذي الدقيقة أو اليوم — حاول بعد شوي أو بكرة" : "ضغط على خدمة الذكاء، حاول بعد قليل" }, 429);
    // Show the provider's own reason (never contains the key) so a bad/restricted key is easy to spot.
    const why = String(e?.message || "").replace(/AIza[\w-]+|AQ\.[\w.-]+|sk-ant-[\w-]+/g, "•••").slice(0, 300);
    const hint = e.status === 400 || e.status === 401 || e.status === 403 ? " — تأكد إن مفتاح Gemini صحيح ومفعّل (أنشئ مفتاح جديد من aistudio.google.com/apikey واحفظه من الإعدادات)" : "";
    return json({ error: `تعذر الاتصال بخدمة الذكاء الاصطناعي${why ? ` (${why})` : ""}${hint}` }, 502);
  }
}

async function alertsNow(req, env) {
  const u = await requireUser(env, req, { admin: true });
  if (u instanceof Response) return u;
  const data = await loadAll(env);
  const out = await sendAlertEmail(env, await getSettings(env), data, { force: true });
  await audit(env, u, "send_alerts", null, null, out);
  return json(out, out.sent ? 200 : 400);
}

// Called daily by Vercel Cron (Authorization: Bearer CRON_SECRET).
async function cron(req, env) {
  const auth = new TextEncoder().encode(req.headers.get("authorization") || "");
  const want = new TextEncoder().encode(`Bearer ${env.CRON_SECRET || ""}`);
  let diff = auth.length ^ want.length;
  for (let i = 0; i < want.length; i++) diff |= (auth[i] || 0) ^ want[i];
  if (!env.CRON_SECRET || diff !== 0) return json({ error: "unauthorized" }, 401);
  const st = await getSettings(env);
  let renew = null;
  if (st.contract_autorenew) {
    renew = await renewContracts(env, st, { name: "التجديد التلقائي" });
    if (renew.renewed.length) await audit(env, { id: "cron", name: "cron" }, "auto_renew", "documents", null, { renewed: renew.renewed.length, skipped: renew.skipped.length });
  }
  const closed = await closeDone(await getDb(env));
  if (closed.length) await audit(env, { id: "cron", name: "cron" }, "close_done", "tasks", null, { closed: closed.length });
  const data = await loadAll(env);
  const out = await sendAlertEmail(env, st, data);
  await audit(env, { id: "cron", name: "cron" }, "send_alerts", null, null, out);
  return json({ ...out, renewed: renew?.renewed.length ?? 0, closed: closed.length });
}

const LR = loginRoutes({ audit, getSettings });
const featureFlags = (env) => ({ features: { ai: aiConfigured(env), ai_provider: aiProvider(env), email: emailConfigured(env) } });
const me = (req, env) => LR.me(req, env, featureFlags);

// Full backup (admin + a fresh two-factor code): every table except file contents.
async function backup(req, env) {
  const u = await requireUser(env, req, { admin: true });
  if (u instanceof Response) return u;
  if (await rateLimited(env, req, "backup", 10)) return json({ error: "محاولات كثيرة" }, 429);
  const { code } = (await readJson(req)) || {};
  const all = await getUsers(env);
  const rec = all[u.id];
  const step = await verifyTotp(rec.totp?.secret, code, rec.totp?.last ?? -1);
  if (step < 0) return json({ error: "رمز التحقق غير صحيح" }, 400);
  rec.totp.last = step;
  await saveUsers(env, all);
  const data = await loadAll(env);
  delete data.storage;
  await audit(env, u, "backup_download");
  return json({ ok: true, at: new Date().toISOString(), data });
}

async function appraisals(req, env) {
  const u = await requireUser(env, req, { role: "apr_editor" });
  if (u instanceof Response) return u;
  if (req.method !== "GET" && !APR_EDIT.has(u.role)) return json({ error: "ما عندك صلاحية تعديل" }, 403);
  return appraisalsRoute(req, env, u, audit);
}
const sign = async (req, env) => ((await rateLimited(env, req, "sign", 60)) ? json({ error: "محاولات كثيرة — حاول لاحقًا" }, 429) : signRoute(req, env, audit));
async function secrets(req, env) {
  const u = await requireUser(env, req, { admin: true });
  if (u instanceof Response) return u;
  const body = (await readJson(req)) || {};
  const out = await saveSecrets(env, body);
  if (out.error) return json(out, 400);
  await audit(env, u, "update", "api_keys", null, { ai: "anthropic_key" in body, gemini: "gemini_key" in body, email: "resend_key" in body });
  return json(out);
}
async function renewNow(req, env) {
  const u = await requireUser(env, req, { role: "editor" });
  if (u instanceof Response) return u;
  const body = (await readJson(req)) || {};
  const out = await renewContracts(env, await getSettings(env), u, { dryRun: !!body.dry_run, force: Array.isArray(body.force) ? body.force : [] });
  if (!body.dry_run) await audit(env, u, "renew_contracts", "documents", null, { renewed: out.renewed.length, skipped: out.skipped.length });
  return json(out);
}
// Close every follow-up the data already shows as done (also runs after uploads and daily).
async function closeDoneNow(req, env) {
  const u = await requireUser(env, req, { role: "editor" });
  if (u instanceof Response) return u;
  const closed = await closeDone(await getDb(env));
  await audit(env, u, "close_done", "tasks", null, { closed: closed.length });
  return json({ closed });
}
// Clear the follow-ups marked done, for good (admin). New follow-ups only check open ones, so nothing comes back.
async function purgeDone(req, env) {
  const u = await requireUser(env, req, { admin: true });
  if (u instanceof Response) return u;
  const gone = await (await getDb(env)).query("DELETE FROM tasks WHERE status = 'done' RETURNING id");
  await audit(env, u, "purge_done", "tasks", null, { count: gone.length });
  return json({ purged: gone.length });
}
async function trash(req, env) {
  const u = await requireUser(env, req, { role: req.method === "GET" ? "viewer" : "editor" });
  if (u instanceof Response) return u;
  if (req.method === "DELETE" && new URL(req.url).searchParams.get("all") === "1") return emptyTrash(env, u);
  return trashRoute(req, env, u, audit);
}
// Empty the whole bin for good (admin). People in it stay out of later imports, as after rev 7:
// their ID numbers go to the «left» list first («إرجاع» in a corrections file still brings one back).
async function emptyTrash(env, u) {
  if (u.role !== "admin") return json({ error: "إفراغ السلة للمدير فقط" }, 403);
  const db = await getDb(env);
  const left = await db.query("SELECT DISTINCT data->'row'->>'id_no' AS id FROM trash WHERE entity = 'employees'");
  await addLeftIds(db, left.map((r) => r.id).filter(Boolean));
  const gone = await db.query("DELETE FROM trash RETURNING id");
  await audit(env, u, "purge_all", "trash", null, { count: gone.length });
  return json({ purged: gone.length });
}

const ROUTES = {
  "/api/login": { POST: LR.login },
  "/api/twofa": { GET: LR.twofa, POST: LR.twofa },
  "/api/backup": { POST: backup },
  "/api/logout": { POST: async () => json({ ok: true }, 200, { "set-cookie": clearCookie() }) },
  "/api/me": { GET: me },
  "/api/password": { POST: LR.password },
  "/api/users": { GET: users, POST: users, DELETE: users },
  "/api/all": { GET: all },
  "/api/rows": { GET: rows, POST: rows, PUT: rows, DELETE: rows },
  "/api/import": { POST: importXlsx },
  "/api/settings": { GET: settings, PUT: settings },
  "/api/audit": { GET: auditLog },
  "/api/ai": { POST: ai },
  "/api/alerts": { POST: alertsNow },
  "/api/cron": { GET: cron },
  "/api/appraisals": { GET: appraisals, POST: appraisals, PUT: appraisals, PATCH: appraisals, DELETE: appraisals },
  "/api/sign": { GET: sign, POST: sign },
  "/api/trash": { GET: trash, POST: trash, DELETE: trash },
  "/api/renew": { POST: renewNow },
  "/api/closedone": { POST: closeDoneNow, DELETE: purgeDone },
  "/api/secrets": { PUT: secrets },
};

// Handle one API request. `path` is the API path such as "/api/login".
export async function handle(req, rawEnv, path) {
  const env = await withSecrets(rawEnv);
  const authed = !["/api/login", "/api/logout", "/api/cron", "/api/sign"].includes(path);
  const route = ROUTES[path];
  let res;
  if (!route) res = json({ error: "غير موجود" }, 404);
  else if (!route[req.method]) res = json({ error: "طريقة غير مسموحة" }, 405);
  else if (req.method !== "GET" && !sameOrigin(req)) res = json({ error: "طلب غير مسموح" }, 403);
  else {
    try {
      res = await route[req.method](req, env);
    } catch (e) {
      console.error(e);
      res = json({ error: "خطأ في الخادم" }, 500);
    }
  }
  // Activity keeps the session alive: refresh the cookie on every successful signed-in request.
  if (authed && res.status < 400 && req.sessionUser && req.sessionUser.st === "full" && !res.headers.get("set-cookie")) {
    res.headers.append("set-cookie", await sessionCookie(env, req.sessionUser.id, req.sessionUser.iat, { st: "full", sv: req.sessionUser.sv, ua: req.sessionUser.ua }));
  }
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  return res;
}
