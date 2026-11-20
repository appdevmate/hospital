'use strict';
// ─────────────────────────────────────────────────────────────────────────────
// akwadona-forms — consent and other patient forms: versioned templates,
// signing, refusal, withdrawal, tamper check.
// Built on the module kit (ADR-017). Behaviour: AKW-FS-03 §12a.
//
// Real-life picture: a pad of printed consent forms. The hospital approves
// the wording (a template version). For each patient one sheet is torn off
// (a copy of the wording as it was that day), signed, witnessed and filed.
// Changing the wording later does not change sheets already signed, and a
// signed sheet is never edited — consent can only be withdrawn.
//
// Entities
//   templates  FORM_TEMPLATE  wording; draft → published → retired; new wording = new version
//   signed     SIGNED_FORM    one sheet for one patient; pending → signed | declined; signed → revoked
//
// (Scanned paper documents live in the Documents module, §12. A form signed
// on paper is recorded here with the reference of its scan.)
// ─────────────────────────────────────────────────────────────────────────────
const crypto = require('crypto');
const kit = require('./module-kit');

const ADMINS = kit.ADMINS_ONLY;
const CLINICAL = ['Doctors', 'Nurses', 'Reception'];          // + Admin/Developers implicitly
const MAX_SIGNATURE_CHARS = 150000;                            // a drawn signature as a PNG data URL (about 110 kB)

const PATIENT_REF = { label: 'Patient', entityType: 'PATIENT', prefix: 'PATIENT', idField: 'patientId', phi: [] };

/**
 * Fingerprint of a signed sheet. If any of these values is changed afterwards
 * (even directly in the database) the fingerprint no longer matches.
 * KEEP IDENTICAL to formHash() in akwadona-portal/index.js.
 */
function formHash(f) {
    return crypto.createHash('sha256').update([
        f.templateKey, f.templateVersion, f.body, kit.bareId(f.patientId), f.signerName, f.signerRelation, f.signatureMethod, f.signedAt, f.signatureData || f.paperReference || ''
    ].join('\u001f')).digest('hex');
}

// ── Templates ────────────────────────────────────────────────────────────────
const TEMPLATE = {
    label: 'Form template', entityType: 'FORM_TEMPLATE', prefix: 'FORMTPL', idField: 'templateId', dataClass: 'SYSTEM',
    // Version, key and status are managed by the server.
    fields: ['name', 'category', 'language', 'body'],
    phi: [],
    required: ['name', 'body'],
    enums: { category: ['consent', 'admission', 'discharge', 'privacy', 'financial', 'other'], language: ['en', 'ar', 'fr', 'es', 'de', 'nl'], status: ['draft', 'published', 'retired'] },
    rules: { name: { maxLength: 200 }, body: { maxLength: 20000 } },
    defaults: { category: 'consent', language: 'en', status: 'draft' },
    transitions: { status: { draft: ['published'], published: ['retired'], retired: [] } },
    filters: ['status', 'category', 'language', 'templateKey'],
    sort: (a, b) => String(a.name).localeCompare(String(b.name)) || (b.version || 0) - (a.version || 0),
    roles: { read: CLINICAL, write: ADMINS },
    beforeCreate: async (item, ctx) => { item.templateKey = ctx.tools.randomUUID(); item.version = 1; },
    beforeUpdate: async (row) => {
        if (row.status !== 'draft') throw kit.httpError(409, 'Published wording cannot be edited. Create a new version instead.');
    },
    beforeDelete: async (row) => { if (row.status !== 'draft') throw kit.httpError(409, 'Only a draft can be deleted. Retire a published template instead.'); },
    actions: {
        // Make this wording the one in use. The version that was in use before is retired.
        publish: { roles: ADMINS, handler: async (row, body, ctx) => {
            if (row.status !== 'draft') throw kit.httpError(409, 'Only a draft can be published');
            const older = (await ctx.tools.listEntity(ctx.tenantId, TEMPLATE)).filter(x => x.templateKey === row.templateKey && x.status === 'published');
            for (const o of older) await ctx.tools.setPlain(ctx.tenantId, `${TEMPLATE.prefix}#${o.templateId}`, { status: 'retired', retiredAt: kit.nowIso() }, 'status', 'published');
            return { status: 'published', publishedAt: kit.nowIso(), publishedBy: ctx.actor.email };
        } },
        retire: { roles: ADMINS, handler: async (row, body, ctx) => {
            if (row.status !== 'published') throw kit.httpError(409, 'Only a published template can be retired');
            return { status: 'retired', retiredAt: kit.nowIso(), retiredBy: ctx.actor.email };
        } },
        // Start new wording from this one. The copy is a draft with the next version number.
        'new-version': { roles: ADMINS, repeatable: true, handler: async (row, body, ctx) => {
            if (row.status === 'draft') throw kit.httpError(409, 'This is still a draft — edit it directly');
            const family = (await ctx.tools.listEntity(ctx.tenantId, TEMPLATE)).filter(x => x.templateKey === row.templateKey);
            if (family.some(x => x.status === 'draft')) throw kit.httpError(409, 'A draft of the next version already exists');
            const id = ctx.tools.randomUUID(); const ts = kit.nowIso();
            await ctx.tools.putEntity(ctx.tenantId, TEMPLATE, {
                PK: `${TEMPLATE.prefix}#${id}`, SK: 'PROFILE', EntityType: TEMPLATE.entityType, tenantId: ctx.tenantId, templateId: id, dataClass: 'SYSTEM',
                templateKey: row.templateKey, version: Math.max.apply(null, family.map(x => x.version || 1)) + 1, status: 'draft',
                name: row.name, category: row.category, language: row.language, body: row.body, copiedFrom: row.templateId,
                createdAt: ts, updatedAt: ts, createdBy: ctx.actor.email, lastModifiedBy: ctx.actor.email
            }, null, true);
            return null;                                           // nothing changes on the version that was copied
        } }
    }
};

// ── Signed forms ─────────────────────────────────────────────────────────────
/** Checks the signing details and returns the patch. Shared by the staff button here and the patient portal. */
function signaturePatch(row, body, witness) {
    if (row.status !== 'pending') throw kit.httpError(409, `This form is already ${row.status}`);
    if (body.readConfirmed !== true) throw kit.httpError(400, 'Confirm that the form was read and understood');
    if (kit.isBlank(body.signerName) || String(body.signerName).trim().length < 3) throw kit.httpError(400, 'signerName is required');
    const relation = body.signerRelation || 'self';
    if (!['self', 'guardian', 'next-of-kin', 'legal-representative'].includes(relation)) throw kit.httpError(400, 'signerRelation must be one of: self, guardian, next-of-kin, legal-representative');
    const method = body.signatureMethod || 'typed';
    const patch = { status: 'signed', signerName: String(body.signerName).trim().slice(0, 150), signerRelation: relation, signatureMethod: method, signedAt: kit.nowIso(),
                    signatureData: null, paperReference: null };
    if (method === 'drawn') {
        const data = String(body.signatureData || '');
        if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data)) throw kit.httpError(400, 'Draw the signature in the box');
        if (data.length > MAX_SIGNATURE_CHARS) throw kit.httpError(400, 'The signature image is too large');
        patch.signatureData = data;
    } else if (method === 'paper') {
        if (kit.isBlank(body.paperReference)) throw kit.httpError(400, 'paperReference (the scan of the signed paper) is required');
        patch.paperReference = String(body.paperReference).slice(0, 200);
    } else if (method !== 'typed') {
        throw kit.httpError(400, 'signatureMethod must be one of: drawn, typed, paper');
    }
    Object.assign(patch, witness);
    patch.documentHash = formHash(Object.assign({}, row, patch));
    return patch;
}

const SIGNED = {
    label: 'Form', entityType: 'SIGNED_FORM', prefix: 'SIGNEDFORM', idField: 'formId',
    // The wording, the signature and the status come from the server and the buttons only.
    fields: ['templateId', 'patientId', 'patientName', 'relatedType', 'relatedId', 'notes'],
    phi: ['patientName', 'signerName', 'signatureData', 'notes', 'declineReason', 'revokeReason'],
    required: ['templateId', 'patientId', 'patientName'],
    enums: { relatedType: ['surgery', 'admission', 'procedure', 'radiology', 'other'], status: ['pending', 'signed', 'declined', 'revoked'] },
    rules: { relatedId: { maxLength: 100 }, notes: { maxLength: 1000 }, declineReason: { maxLength: 500 }, revokeReason: { maxLength: 500 } },
    defaults: { status: 'pending' },
    immutable: ['templateId', 'patientId'],
    transitions: { status: { pending: ['signed', 'declined'], signed: ['revoked'], declined: [], revoked: [] } },
    filters: ['status', 'patientId', 'category', 'relatedType', 'relatedId', 'templateKey'],
    dateField: 'signedAt', sortField: 'createdAt', sortDir: 'desc',
    roles: { read: CLINICAL, write: CLINICAL },
    lockedWhen: (row) => row.status !== 'pending',
    beforeCreate: async (item, ctx) => {
        const t = ctx.tools;
        await t.getEntity(ctx.tenantId, PATIENT_REF, kit.bareId(item.patientId)).catch(() => { throw kit.httpError(400, 'Patient not found'); });
        const { row: tpl } = await t.getEntity(ctx.tenantId, TEMPLATE, kit.bareId(item.templateId)).catch(() => { throw kit.httpError(400, 'Template not found'); });
        if (tpl.status !== 'published') throw kit.httpError(409, 'Only a published template can be given to a patient');
        // The sheet keeps its own copy of the wording: later versions do not change what this patient was shown.
        Object.assign(item, { templateId: tpl.templateId, templateKey: tpl.templateKey, templateName: tpl.name, templateVersion: tpl.version,
            category: tpl.category, language: tpl.language, body: tpl.body, preparedBy: ctx.actor.email, preparedByName: ctx.actor.name });
    },
    // A drawn signature is a large picture: leave it out of lists, keep it in the single-form answer.
    afterList: async (rows) => { if (rows.length > 1) rows.forEach(r => { if (r.signatureData) { r.hasSignatureImage = true; delete r.signatureData; } }); return rows; },
    actions: {
        // Signed in front of a member of staff, who is recorded as the witness.
        sign: { roles: CLINICAL, handler: async (row, body, ctx) =>
            signaturePatch(row, body, { witnessEmail: ctx.actor.email, witnessName: ctx.actor.name, witnessIp: ctx.actor.ip, signedVia: 'staff' }) },
        decline: { roles: CLINICAL, handler: async (row, body, ctx) => {
            if (row.status !== 'pending') throw kit.httpError(409, `This form is already ${row.status}`);
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'declined', declineReason: String(body.reason), declinedAt: kit.nowIso(), recordedBy: ctx.actor.email };
        } },
        // The patient withdraws consent. The signed sheet stays on file, marked revoked.
        revoke: { roles: CLINICAL, allowWhenLocked: true, handler: async (row, body, ctx) => {
            if (row.status !== 'signed') throw kit.httpError(409, 'Only a signed form can be revoked');
            if (kit.isBlank(body.reason)) throw kit.httpError(400, 'reason is required');
            return { status: 'revoked', revokeReason: String(body.reason), revokedAt: kit.nowIso(), revokedRecordedBy: ctx.actor.email };
        } }
    }
};

// GET /forms/check/:id — recompute the fingerprint of a signed sheet and compare.
async function check(ctx) {
    const { row } = await ctx.tools.getEntity(ctx.tenantId, SIGNED, ctx.params.id);
    if (!['signed', 'revoked'].includes(row.status)) return kit.err(409, 'This form has not been signed');
    return kit.res(200, { formId: row.formId, valid: formHash(row) === row.documentHash, documentHash: row.documentHash, signedAt: row.signedAt });
}

// GET /forms/summary — the tiles on the screen.
async function summary(ctx) {
    const t = ctx.tools; const d = kit.nowIso().slice(0, 10);
    const [tpl, forms] = await Promise.all([t.listEntity(ctx.tenantId, TEMPLATE), t.listEntity(ctx.tenantId, SIGNED)]);
    return kit.res(200, {
        templatesInUse: tpl.filter(x => x.status === 'published').length,
        templateDrafts: tpl.filter(x => x.status === 'draft').length,
        waitingToSign:  forms.filter(f => f.status === 'pending').length,
        signedToday:    forms.filter(f => f.status === 'signed' && String(f.signedAt).slice(0, 10) === d).length,
        revoked:        forms.filter(f => f.status === 'revoked').length
    });
}

const entities = { templates: TEMPLATE, signed: SIGNED };

exports.handler = kit.createHandler({
    module: 'forms',
    entities,
    custom: [
        { method: 'GET', path: 'summary',   roles: CLINICAL, handler: summary },
        { method: 'GET', path: 'check/:id', roles: CLINICAL, handler: check }
    ]
});
exports._entities = entities;        // for unit tests
exports._formHash = formHash;
exports._signaturePatch = signaturePatch;
