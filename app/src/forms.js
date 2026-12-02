import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';

export function loadForm(key) {
  if (!key || !/^[\w-]+$/.test(key)) return null;
  const file = path.join(config.formsDir, `${key}.json`);
  if (!fs.existsSync(file)) return null;
  const form = JSON.parse(fs.readFileSync(file, 'utf8'));
  // resolve dynamic option lists
  for (const f of form.fields) {
    if (f.optionsSource === 'departments') {
      f.options = db.prepare('SELECT id AS value, name AS label FROM departments ORDER BY name').all();
    }
  }
  return form;
}

const matches = (cond, values) => !cond || Object.entries(cond).every(([k, v]) => (Array.isArray(v) ? v.includes(values[k]) : values[k] === v));

/**
 * Validate submitted values against a form definition.
 * Returns process variables, document metadata, comment text, the file field (if any) and errors.
 */
export function validateForm(form, raw, { hasFile = false } = {}) {
  const errors = {};
  const variables = {};
  const documentFields = {};
  let comment = null;
  const notes = []; // free-text decisions (e.g. return reason) that belong in the audit trail
  let fileField = null;

  for (const f of form.fields) {
    const visible = matches(f.showIf, raw);
    let v = raw[f.name];
    if (typeof v === 'string') v = v.trim();
    if (f.type === 'checkbox') v = v === true || v === 'true' || v === 'on';

    if (f.type === 'file') {
      if (visible && f.required && !hasFile) errors[f.name] = 'Please attach a file';
      if (f.replacesDocument) fileField = f;
      continue;
    }
    if (!visible) continue;
    const required = f.required || (f.requiredIf && matches(f.requiredIf, raw));
    if (required && (v === undefined || v === null || v === '')) { errors[f.name] = 'Required'; continue; }
    if (v !== undefined && v !== '' && f.options && !f.options.some((o) => String(o.value) === String(v))) {
      errors[f.name] = 'Invalid choice'; continue;
    }
    if (f.type === 'date' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) { errors[f.name] = 'Invalid date'; continue; }
    if (v === undefined) continue;

    if (f.comment) { comment = v || null; continue; }
    variables[f.name] = v;
    if (f.type === 'textarea' && !f.document && v) notes.push(`${f.label}: ${v}`);
    if (f.document) documentFields[f.name] = v;
    // routing fields become one boolean per option, used by gateway conditions: route_handle, route_archive …
    if (f.route) for (const o of f.options) variables[`${f.name}_${o.value}`] = String(o.value) === String(v);
  }
  return { errors, variables, documentFields, comment, notes, fileField };
}
