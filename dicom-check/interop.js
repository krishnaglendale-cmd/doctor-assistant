/* Doctor, your Assistant: hospital record connectors (FHIR R4 and HL7 v2). 27 Dec 2026.
   Everything here runs on the doctor's own phone. Nothing is sent to any server by this file.

   1. readRecord(text): reads a FHIR R4 file (JSON: a Bundle or one resource, as ABDM / NRCeS
      health records use) or an HL7 v2 lab result message (ORU^R01). Returns only what the
      Ask form needs: age, sex, illnesses, medicines, allergies, lab results, potassium and SpO2.
      It never keeps the patient's name, ABHA number or address, hospital number, phone, email,
      address or date of birth (date of birth becomes age in years, then is dropped).
   2. opinionBundle(...): writes a signed opinion as a FHIR R4 document Bundle that follows the
      ABDM / NRCeS "OPConsultRecord" profile (IG version 6.5.0), so a hospital system can file it.

   Safety rules (kept on purpose, do not loosen):
   - If a file holds more than one patient, nothing is filled: the doctor must send one patient.
   - Entries marked "entered in error", "refuted", "cancelled" or "deleted" are skipped.
   - Stopped medicines are left out of the medicine list (counted, so the doctor is told).
   - The lab's own flags (high, low, critical) are shown in words exactly as the lab gave them.
     This file adds no judgement of its own about what is urgent.
   - Nothing typed by the doctor is overwritten; record details are added only to empty boxes,
     or added below what is already typed in the text boxes. */
(function (root) {
 'use strict';

 const NRCES = 'https://nrces.in/ndhm/fhir/r4/StructureDefinition/';
 const MAX_BYTES = 5 * 1024 * 1024;
 const K_CODES = ['2823-3', '6298-4', '39789-3', '22760-3']; // LOINC: potassium in serum/plasma or blood
 const SPO2_CODES = ['59408-5', '2708-6', '20564-1', '59417-6']; // LOINC: oxygen saturation
 const FLAG = {H:'lab marked high', L:'lab marked low', HH:'lab marked CRITICAL high', LL:'lab marked CRITICAL low',
  HU:'lab marked very high', LU:'lab marked very low', A:'lab marked abnormal', AA:'lab marked CRITICAL abnormal',
  '>':'lab marked above the measurable range', '<':'lab marked below the measurable range', POS:'lab marked positive',
  DET:'lab marked detected', R:'lab marked resistant', I:'lab marked intermediate', W:'lab marked worse', U:'lab marked significant change up', D:'lab marked significant change down'};

 /* Critical-value table (adults, 18 years and over). DRAFT: for Krish and the specialists to approve, line by line.
    Source: Mayo Clinic Laboratories, "Critical Values / Critical Results List" (adult limits), read 27 Dec 2026.
    It backs up the lab's own critical call (the lab still phones the doctor); it never replaces it.
    A result is checked only when its unit is one listed here; any other unit is left to the lab's own flag.
    'to' converts the listed unit to the limit's unit. lo: critical at or below; hi: critical at or above (hiGt: above). */
 const CRIT = [
  {t:'Potassium', loinc:['2823-3','6298-4','39789-3','22760-3'], re:/^(k|k\+|pot|potassium|serum potassium)$|potassium/i, not:/urine|24\s*h/i, units:{'mmol/l':1,'meq/l':1}, lo:2.5, hi:6.0, u:'mmol/L'},
  {t:'Sodium', loinc:['2951-2','2947-0','39791-9'], re:/^(na|na\+|sodium|serum sodium)$|sodium/i, not:/urine|24\s*h|bicarbonate/i, units:{'mmol/l':1,'meq/l':1}, lo:120, hi:160, u:'mmol/L'},
  {t:'Glucose', loinc:['2345-7','2339-0','1558-6','41653-7','2341-6'], re:/glucose|blood sugar|\b(fbs|rbs|ppbs|grbs)\b/i, not:/urine|csf|tolerance|hba1c|a1c|glycated|glycosylated|phosphate|dehydrogenase|g6pd/i, units:{'mg/dl':1,'mmol/l':18.016}, lo:50, hi:400, u:'mg/dL'},
  {t:'Calcium (total)', loinc:['17861-6','2000-8','49765-1'], re:/calcium/i, not:/ionized|ionised|urine|24\s*h|score/i, units:{'mg/dl':1,'mmol/l':4.008}, lo:6.5, hi:13.0, u:'mg/dL'},
  {t:'Calcium (ionised)', loinc:['1994-3','17863-2','12180-6'], re:/ioni[sz]ed calcium|calcium,?\s*ioni[sz]ed|\bica\b/i, units:{'mg/dl':1,'mmol/l':4.008}, lo:3.0, hi:6.5, u:'mg/dL'},
  {t:'Magnesium', loinc:['19123-9','2601-3'], re:/magnesium|^mg$/i, not:/urine|24\s*h|rbc/i, units:{'mg/dl':1,'mmol/l':2.431,'meq/l':1.2155}, lo:1.0, hi:9.0, u:'mg/dL'},
  {t:'Phosphorus', loinc:['2777-1'], re:/phosph(orus|ate)|^po4$/i, not:/urine|24\s*h|alkaline|phosphatase/i, units:{'mg/dl':1,'mmol/l':3.097}, lo:1.0, u:'mg/dL'},
  {t:'Haemoglobin', loinc:['718-7','20509-6','30313-1'], re:/^(hb|hgb)$|ha?emoglobin/i, not:/a1c|glycated|glycosylated|urine|electrophoresis|plasma free|fetal|mch|corpuscular|concentration|distribution|cell|variant/i, units:{'g/dl':1,'g/l':0.1,'gm/dl':1,'gm%':1,'g%':1}, lo:6.0, hi:20.0, u:'g/dL'},
  {t:'Platelets', loinc:['777-3','26515-7','49497-1'], re:/platelet|^plt$/i, not:/volume|mpv|distribution|pdw|aggregation|antibod/i, units:{'10*9/l':1,'10^9/l':1,'x10^9/l':1,'10*3/ul':1,'10^3/ul':1,'x10^3/ul':1,'thou/ul':1,'k/ul':1,'/ul':0.001,'/cumm':0.001,'cells/cumm':0.001,'/mm3':0.001,'lakh/cumm':100,'lakhs/cumm':100,'lakh/ul':100}, lo:40, hi:1000, u:'x10^9/L'},
  {t:'White cells (WBC)', loinc:['6690-2','26464-8','804-5'], re:/\b(wbc|tlc|total leu[ck]ocyte count|white (blood )?cell)/i, not:/urine|csf|fluid/i, units:{'10*9/l':1,'10^9/l':1,'x10^9/l':1,'10*3/ul':1,'10^3/ul':1,'x10^3/ul':1,'thou/ul':1,'k/ul':1,'/ul':0.001,'/cumm':0.001,'cells/cumm':0.001,'/mm3':0.001}, hi:100.0, u:'x10^9/L'},
  {t:'Neutrophils (absolute)', loinc:['751-8','26499-4','753-4'], re:/absolute neutrophil|\banc\b|neutrophils? \(?abs/i, units:{'10*9/l':1,'10^9/l':1,'x10^9/l':1,'10*3/ul':1,'10^3/ul':1,'x10^3/ul':1,'thou/ul':1,'k/ul':1,'/ul':0.001,'/cumm':0.001,'cells/cumm':0.001,'/mm3':0.001}, lo:0.5, u:'x10^9/L'},
  {t:'INR', loinc:['6301-6','34714-6','46418-0'], re:/\binr\b|international normali[sz]ed ratio/i, units:{'':1,'{inr}':1,'inr':1,'ratio':1}, hi:5.0, u:''},
  {t:'aPTT', loinc:['14979-9','3173-2'], re:/\b(a?ptt|aptt)\b|partial thromboplastin/i, not:/ratio|control/i, units:{'s':1,'sec':1,'secs':1,'seconds':1}, hi:150, u:'s'},
  {t:'Fibrinogen', loinc:['3255-7'], re:/fibrinogen/i, not:/degradation|fdp/i, units:{'mg/dl':1,'g/l':100}, lo:60, u:'mg/dL'},
  {t:'pH (arterial blood)', loinc:['2744-1'], re:/^ph$|ph,? arterial|arterial ph/i, not:/urine|venous|stool/i, units:{'':1,'[ph]':1,'ph':1}, lo:7.2, hi:7.6, u:''},
  {t:'pCO2 (arterial)', loinc:['2019-8'], re:/pco2/i, not:/venous/i, units:{'mmhg':1,'mm hg':1,'mm[hg]':1,'kpa':7.50062}, lo:20, hi:70, u:'mmHg'},
  {t:'pO2 (arterial)', loinc:['2703-7'], re:/\bpo2\b/i, not:/venous/i, units:{'mmhg':1,'mm hg':1,'mm[hg]':1,'kpa':7.50062}, lo:40, u:'mmHg'},
  {t:'Digoxin', loinc:['10535-3'], re:/digoxin/i, units:{'ng/ml':1,'ug/l':1,'mcg/l':1,'nmol/l':0.781}, hi:4.0, u:'ng/mL'},
  {t:'Lithium', loinc:['14334-7'], re:/lithium/i, units:{'mmol/l':1,'meq/l':1}, hiGt:1.6, u:'mmol/L'},
  {t:'Ammonia', loinc:['16362-6','22763-7'], re:/ammonia/i, units:{'umol/l':1,'µmol/l':1,'mcmol/l':1,'micromol/l':1,'ug/dl':0.5872}, hi:200, u:'µmol/L'}
 ];
 function critical(o, code, age){
  if (!(age >= 18)) return null; // adult limits only; children are left to the lab's own flag
  const m = /^([<>]=?)?\s*([-+]?\d+(?:\.\d+)?)/.exec(String(o.value).replace(/,/g, '').trim()); if (!m) return null;
  const v = parseFloat(m[2]); const u = String(o.unit || '').toLowerCase().replace(/\s/g, '').replace('μ', 'µ').replace(/^cumm$/, '/cumm');
  for (const c of CRIT) {
   const hit = (code && c.loinc.includes(code)) || (c.re.test(o.name) && !(c.not && c.not.test(o.name)));
   if (!hit) continue;
   if (!(u in c.units)) return null;
   const x = v * c.units[u];
   const show = (Math.round(x * 100) / 100) + (c.u ? ' ' + c.u : '');
   if (c.lo != null && x <= c.lo && m[1] !== '>' && m[1] !== '>=') return c.t + ' ' + show + ' (critical at ' + c.lo + (c.u ? ' ' + c.u : '') + ' or below)';
   if (c.hi != null && x >= c.hi && m[1] !== '<' && m[1] !== '<=') return c.t + ' ' + show + ' (critical at ' + c.hi + (c.u ? ' ' + c.u : '') + ' or above)';
   if (c.hiGt != null && x > c.hiGt && m[1] !== '<' && m[1] !== '<=') return c.t + ' ' + show + ' (critical above ' + c.hiGt + (c.u ? ' ' + c.u : '') + ')';
   return null;
  }
  return null;
 }

 /* ---------- small helpers ---------- */
 function str(v){ return v == null ? '' : String(v).trim(); }
 function cc(c){ // CodeableConcept to words
  if (!c) return '';
  if (c.text) return str(c.text);
  const k = (c.coding || []).find(x => x && (x.display || x.code));
  return k ? str(k.display || k.code) : '';
 }
 function codes(c){ return ((c && c.coding) || []).map(x => str(x.code)); }
 function hasCode(c, list){ return codes(c).some(x => list.includes(x)); }
 function ageFrom(dob, now){
  const m = /^(\d{4})(?:-?(\d{2}))?(?:-?(\d{2}))?/.exec(str(dob));
  if (!m) return '';
  const y = +m[1], mo = m[2] ? +m[2] : 7, d = m[3] ? +m[3] : 1;
  const t = now || new Date();
  let a = t.getFullYear() - y;
  if (t.getMonth() + 1 < mo || (t.getMonth() + 1 === mo && t.getDate() < d)) a--;
  return a >= 0 && a <= 120 ? String(a) : '';
 }
 function day(s){ // '2026-12-12T09:30:00+05:30' or '20261212093000' -> '12 Dec 2026'
  const m = /^(\d{4})-?(\d{2})?-?(\d{2})?/.exec(str(s));
  if (!m) return '';
  const M = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  if (!m[2]) return m[1];
  return (m[3] ? +m[3] + ' ' : '') + (M[+m[2] - 1] || '') + ' ' + m[1];
 }
 function stamp(s){ return str(s).replace(/\D/g, '').slice(0, 14); } // for 'latest' comparisons
 function sexWord(g){ g = str(g).toLowerCase(); return g === 'male' || g === 'm' ? 'Male' : g === 'female' || g === 'f' ? 'Female' : g === 'other' || g === 'o' ? 'Other' : ''; }
 function num(v){ const n = parseFloat(v); return isFinite(n) ? n : null; }
 function fmt(n){ return String(Math.round(n * 1000) / 1000); }

 /* ---------- one lab line in plain words ---------- */
 function labLine(o){
  let t = o.name + ': ' + o.value + (o.unit ? ' ' + o.unit : '');
  const bits = [];
  if (o.flag) bits.push(o.flag);
  if (o.range) bits.push('lab range ' + o.range);
  if (o.prelim) bits.push('preliminary');
  if (o.corrected) bits.push('corrected result');
  if (bits.length) t += ' (' + bits.join(', ') + ')';
  if (o.date) t += ', ' + o.date;
  if (o.note) t += '. Lab note: ' + o.note;
  if (o.urgent) t += ' [URGENT: ' + o.urgent + ']';
  return t;
 }

 /* ---------- FHIR R4 ---------- */
 function fhirResources(j){
  const out = [];
  const add = r => { if (r && typeof r === 'object' && r.resourceType) { out.push(r); (r.contained || []).forEach(add); } };
  if (j && j.resourceType === 'Bundle') (j.entry || []).forEach(e => add(e && e.resource));
  else if (Array.isArray(j)) j.forEach(add);
  else add(j);
  return out;
 }
 function isBad(r){
  const s = str(r.status).toLowerCase(), v = codes(r.verificationStatus);
  return s === 'entered-in-error' || s === 'cancelled' || v.includes('refuted') || v.includes('entered-in-error');
 }
 function fhirFlag(o){
  for (const it of (o.interpretation || [])) {
   const ks = (it.coding || []).map(c => str(c.code).toUpperCase());
   if (ks.includes('N')) continue; // normal: nothing to say
   for (const k of ks) if (FLAG[k]) return FLAG[k];
   if (it.text && !/^normal$/i.test(str(it.text))) return 'lab note: ' + str(it.text);
  }
  return '';
 }
 function fhirRange(o){
  const r = (o.referenceRange || [])[0]; if (!r) return '';
  if (r.text) return str(r.text);
  const lo = r.low && r.low.value != null ? fmt(r.low.value) : '', hi = r.high && r.high.value != null ? fmt(r.high.value) : '';
  return lo && hi ? lo + ' to ' + hi : lo ? 'from ' + lo : hi ? 'up to ' + hi : '';
 }
 function fhirValue(x){
  if (x.valueQuantity && x.valueQuantity.value != null) return {value: fmt(x.valueQuantity.value), unit: str(x.valueQuantity.unit || x.valueQuantity.code), n: x.valueQuantity.value};
  if (x.valueString != null) return {value: str(x.valueString), unit: ''};
  if (x.valueCodeableConcept) return {value: cc(x.valueCodeableConcept), unit: ''};
  if (x.valueBoolean != null) return {value: x.valueBoolean ? 'yes' : 'no', unit: ''};
  if (x.valueInteger != null) return {value: String(x.valueInteger), unit: '', n: x.valueInteger};
  if (x.valueRatio) return {value: fmt(x.valueRatio.numerator && x.valueRatio.numerator.value) + '/' + fmt(x.valueRatio.denominator && x.valueRatio.denominator.value), unit: ''};
  if (x.valueRange) return {value: fhirRange({referenceRange:[x.valueRange]}), unit: ''};
  return null;
 }
 function readFhir(j, now){
  const res = fhirResources(j);
  const R = {kind:'FHIR', patients:0, age:'', sex:'', ill:[], meds:[], allergy:[], labs:[], k:null, spo2:null, docs:[], dropped:[], skipped:0, stopped:0, notes:[]};
  const byRef = {};
  res.forEach(r => { if (r.id) { byRef[r.resourceType + '/' + r.id] = r; byRef['#' + r.id] = r; } });
  const entries = (j && j.entry) || [];
  entries.forEach(e => { if (e && e.fullUrl && e.resource) byRef[e.fullUrl] = e.resource; });
  const look = ref => ref && ref.reference ? byRef[ref.reference] || byRef[str(ref.reference).replace(/^.*\/(\w+\/[^/]+)$/, '$1')] : null;

  // Patient: who it is is left out on purpose; only age and sex are kept.
  const pats = res.filter(r => r.resourceType === 'Patient');
  const keys = new Set(pats.map(p => JSON.stringify([str(p.birthDate), str(p.gender), (p.identifier || []).map(i => str(i.value)).sort()])));
  R.patients = keys.size;
  if (keys.size > 1) return R;
  if (pats.length) {
   const p = pats[0];
   R.age = ageFrom(p.birthDate, now); R.sex = sexWord(p.gender);
   if (p.name) R.dropped.push('name');
   if ((p.identifier || []).length) R.dropped.push('ABHA or hospital numbers');
   if (p.telecom) R.dropped.push('phone or email');
   if (p.address) R.dropped.push('address');
   if (p.birthDate) R.dropped.push('date of birth (kept as age only)');
   if (p.photo) R.dropped.push('photo');
   if (p.contact) R.dropped.push('family contacts');
  }
  if (res.some(r => ['Practitioner','Organization','RelatedPerson'].includes(r.resourceType))) R.dropped.push('doctor and hospital names');

  res.forEach(r => {
   if (['Condition','MedicationStatement','MedicationRequest','AllergyIntolerance','Observation','DiagnosticReport'].includes(r.resourceType) && isBad(r)) { R.skipped++; return; }
   if (r.resourceType === 'Condition') {
    const n = cc(r.code); if (!n) return;
    const cs = codes(r.clinicalStatus);
    R.ill.push(n + (cs.includes('resolved') || cs.includes('inactive') || cs.includes('remission') ? ' (resolved)' : ''));
   } else if (r.resourceType === 'MedicationStatement' || r.resourceType === 'MedicationRequest') {
    const s = str(r.status).toLowerCase();
    if (['stopped','completed','not-taken','revoked','draft'].includes(s)) { R.stopped++; return; }
    let n = cc(r.medicationCodeableConcept);
    if (!n) { const m = look(r.medicationReference); n = m ? cc(m.code) : str(r.medicationReference && r.medicationReference.display); }
    if (!n) return;
    const d = (r.dosage || r.dosageInstruction || [])[0];
    let dose = '';
    if (d) {
     if (d.text) dose = str(d.text);
     else {
      const q = d.doseAndRate && d.doseAndRate[0] && d.doseAndRate[0].doseQuantity;
      const tm = d.timing && (d.timing.code ? cc(d.timing.code) : d.timing.repeat ? (d.timing.repeat.frequency || 1) + ' times every ' + (d.timing.repeat.period || 1) + ' ' + str(d.timing.repeat.periodUnit) : '');
      dose = [q ? fmt(q.value) + ' ' + str(q.unit || q.code) : '', tm].filter(Boolean).join(', ');
     }
    }
    R.meds.push(n + (dose ? ' : ' + dose : '') + (s === 'on-hold' ? ' (on hold)' : ''));
   } else if (r.resourceType === 'AllergyIntolerance') {
    const n = cc(r.code); if (!n) return;
    if (hasCode(r.code, ['716186003','409137002','428607008','429625007'])) { R.allergy.push('None known'); return; } // SNOMED: no known allergy
    const re = (r.reaction || []).map(x => (x.manifestation || []).map(cc).filter(Boolean).join(', ')).filter(Boolean).join('; ');
    R.allergy.push(n + (re ? ' (' + re + ')' : '') + (str(r.criticality) === 'high' ? ', marked high risk' : ''));
   } else if (r.resourceType === 'Observation') {
    const name = cc(r.code); if (!name) return;
    const date = day(r.effectiveDateTime || (r.effectivePeriod && r.effectivePeriod.start) || r.issued);
    const base = {date, when: stamp(r.effectiveDateTime || (r.effectivePeriod && r.effectivePeriod.start) || r.issued), prelim: str(r.status) === 'preliminary', corrected: ['corrected','amended'].includes(str(r.status))};
    const v = fhirValue(r);
    if (v) {
     const o = Object.assign({name, value:v.value, unit:v.unit, flag:fhirFlag(r), range:fhirRange(r), code:(((r.code || {}).coding || []).find(x => /loinc/i.test(str(x.system))) || {}).code}, base);
     R.labs.push(o);
     if (v.n != null) {
      const u = v.unit.toLowerCase().replace(/\s/g, '');
      if ((hasCode(r.code, K_CODES) || (/potassium/i.test(name) && !/urine|24\s*h/i.test(name))) && /^(mmol\/l|meq\/l)$/.test(u)) keep(R, 'k', v.n, base.when);
      if ((hasCode(r.code, SPO2_CODES) || /\bspo2\b|oxygen saturation/i.test(name)) && u === '%') keep(R, 'spo2', v.n, base.when);
     }
    }
    (r.component || []).forEach(c => { const cv = fhirValue(c); const cn = cc(c.code); if (cv && cn) R.labs.push(Object.assign({name: name === cn ? cn : name + ', ' + cn, value:cv.value, unit:cv.unit, flag:fhirFlag(c), range:fhirRange(c)}, base)); });
    if (!v && !(r.component || []).length && r.dataAbsentReason) R.labs.push(Object.assign({name, value:'not available (' + cc(r.dataAbsentReason) + ')', unit:'', flag:'', range:''}, base));
   } else if (r.resourceType === 'DiagnosticReport') {
    const n = cc(r.code) || 'Report';
    if (r.conclusion) R.notes.push(n + (r.effectiveDateTime ? ' (' + day(r.effectiveDateTime) + ')' : '') + ': ' + str(r.conclusion));
    (r.presentedForm || []).forEach(a => { if (a && a.data && /pdf|image\//i.test(str(a.contentType))) R.docs.push({name: n, contentType: str(a.contentType), data: str(a.data), date: str(r.effectiveDateTime || r.issued)}); });
   } else if (r.resourceType === 'ImagingStudy') {
    const mods = Array.from(new Set([].concat((r.modality || []).map(m => str(m.display || m.code)), (r.series || []).map(x => str(x.modality && (x.modality.display || x.modality.code)))).filter(Boolean))).join(', ');
    const ns = r.numberOfSeries || (r.series || []).length, ni = r.numberOfInstances || (r.series || []).reduce((a, x) => a + (x.numberOfInstances || (x.instance || []).length || 0), 0);
    R.notes.push('Imaging study' + (mods ? ' (' + mods + ')' : '') + (r.description ? ': ' + str(r.description) : '') + (ns ? ', ' + ns + ' series' : '') + (ni ? ', ' + ni + ' pictures' : '') + (r.started ? ', ' + day(r.started) : '') + '. The pictures stay in the hospital PACS; ask for the DICOM files or the key pictures.');
   } else if (r.resourceType === 'DocumentReference') {
    (r.content || []).forEach(c => { const a = c && c.attachment; if (a && a.data && /pdf|image\//i.test(str(a.contentType))) R.docs.push({name: cc(r.type) || str(a.title) || 'Document', contentType: str(a.contentType), data: str(a.data), date: str(r.date)}); });
   }
  });
  return R;
 }
 function keep(R, f, n, when){ if (R[f] == null || (when && (!R[f + 'When'] || when > R[f + 'When']))) { R[f] = n; R[f + 'When'] = when || ''; } }

 /* ---------- HL7 v2 (ORU^R01 lab results) ---------- */
 function readHl7(text){
  const R = {kind:'HL7 v2', patients:0, age:'', sex:'', ill:[], meds:[], allergy:[], labs:[], k:null, spo2:null, docs:[], dropped:[], skipped:0, stopped:0, notes:[]};
  const t = String(text).replace(/^[\s\u000b\ufeff]+/, '').replace(/[\u001c\u000d]*$/, '');
  if (!/^MSH/.test(t)) { R.error = 'This file does not start like an HL7 message (MSH).'; return R; }
  const F = t[3], E = t.slice(4, 8);
  const C = E[0] || '^', REP = E[1] || '~', ESC = E[2] || '\\', SUB = E[3] || '&';
  const un = s => String(s || '').split(ESC).map((p, i, a) => {
   if (i % 2 === 0) return p;
   if (i === a.length - 1) return ESC + p;
   return p === 'F' ? F : p === 'S' ? C : p === 'T' ? SUB : p === 'R' ? REP : p === 'E' ? ESC : p === '.br' ? '\n' : /^X[0-9A-Fa-f]+$/.test(p) ? p.slice(1).replace(/../g, h => String.fromCharCode(parseInt(h, 16))) : '';
  }).join('').trim();
  const segs = t.split(/\r\n|\r|\n/).filter(Boolean).map(s => s.split(F));
  const fld = (s, i) => (s[i] || ''); // MSH is off by one because MSH-1 is the separator itself
  const comp = (v, i) => un(String(v).split(REP)[0].split(C)[i] || '');
  const msh = segs[0];
  const type = fld(msh, 8);
  if (!/^ORU/.test(type)) R.notes.push('Message type ' + (type.split(C).join('^') || 'not given') + '; only lab results (ORU) are read.');
  const pids = segs.filter(s => s[0] === 'PID');
  const keys = new Set(pids.map(p => [fld(p, 3).split(C)[0], fld(p, 7), fld(p, 8)].join('|')));
  R.patients = keys.size;
  if (keys.size > 1) return R;
  if (pids.length) {
   const p = pids[0];
   R.age = ageFrom(comp(fld(p, 7), 0)); R.sex = sexWord(comp(fld(p, 8), 0));
   if (fld(p, 5)) R.dropped.push('name');
   if (fld(p, 3) || fld(p, 2) || fld(p, 19)) R.dropped.push('hospital or ID numbers');
   if (fld(p, 11)) R.dropped.push('address');
   if (fld(p, 13) || fld(p, 14)) R.dropped.push('phone');
   if (fld(p, 7)) R.dropped.push('date of birth (kept as age only)');
  }
  if (segs.some(s => ['ORC','PV1'].includes(s[0]) )) R.dropped.push('doctor and ward details');
  let obr = null;
  segs.forEach(s => {
   if (s[0] === 'OBR') { obr = {name: comp(fld(s, 4), 1) || comp(fld(s, 4), 0), date: fld(s, 7) || fld(s, 22)}; }
   else if (s[0] === 'NTE' && obr && un(fld(s, 3))) { const last = R.labs[R.labs.length - 1]; if (last && !last.note) last.note = un(fld(s, 3)).replace(/\s+/g, ' ').slice(0, 200); }
   else if (s[0] === 'OBX') {
    const st = un(fld(s, 11)).toUpperCase();
    if (['W','D','X','N'].includes(st)) { R.skipped++; return; } // wrong, deleted, cannot be obtained, not asked
    const vt = un(fld(s, 2)).toUpperCase();
    const code = comp(fld(s, 3), 0), name = comp(fld(s, 3), 1) || code, sys = comp(fld(s, 3), 2);
    if (vt === 'ED' || vt === 'RP') { R.notes.push((name || 'Document') + ': a document is inside the message; it is not read here. Please attach it as a PDF.'); return; }
    let value = String(fld(s, 5)).split(REP).map(v => vt === 'CE' || vt === 'CWE' || vt === 'CNE' ? (un(v.split(C)[1]) || un(v.split(C)[0])) : vt === 'SN' ? v.split(C).map(un).join(' ').replace(/\s+/g, ' ').trim() : un(v)).filter(Boolean).join('; ');
    if (!value) return;
    const unit = comp(fld(s, 6), 1) && !comp(fld(s, 6), 0) ? comp(fld(s, 6), 1) : comp(fld(s, 6), 0);
    const flags = String(fld(s, 8)).split(REP).map(f => un(f).toUpperCase()).filter(f => f && f !== 'N');
    const when = fld(s, 14) || (obr && obr.date) || '';
    const o = {name, value, unit, code: /^(LN|LOINC)$/i.test(sys) ? code : '', flag: flags.map(f => FLAG[f] || 'lab flag ' + f).join(', '), range: un(fld(s, 7)), date: day(when), when: stamp(when), prelim: st === 'P' || st === 'I', corrected: st === 'C'};
    R.labs.push(o);
    const n = num(value), u = unit.toLowerCase().replace(/\s/g, '');
    if (n != null && /^[-+]?\d/.test(value)) {
     const isLoinc = /^(LN|LOINC)$/i.test(sys);
     if (((isLoinc && K_CODES.includes(code)) || /^(k|k\+|potassium|serum potassium|pot)$/i.test(name) || (/potassium/i.test(name) && !/urine|24\s*h/i.test(name))) && /^(mmol\/l|meq\/l)$/.test(u)) keep(R, 'k', n, o.when);
     if (((isLoinc && SPO2_CODES.includes(code)) || /\bspo2\b|oxygen saturation/i.test(name)) && u === '%') keep(R, 'spo2', n, o.when);
    }
   }
  });
  return R;
 }

 /* ---------- entry point for a picked file ---------- */
 function readRecord(text, now){
  const s = String(text || '');
  if (s.length > MAX_BYTES) return {error:'This file is too big (more than 5 MB). Please ask the hospital for the record of this one visit.'};
  const t = s.replace(/^[\s\u000b\ufeff]+/, '');
  if (/^MSH/.test(t)) return finish(readHl7(t));
  if (t[0] === '{' || t[0] === '[') {
   let j; try { j = JSON.parse(t); } catch(e) { return {error:'This file looks like FHIR but could not be read (it is not valid JSON).'}; }
   const rs = fhirResources(j);
   if (!rs.length) return {error:'No FHIR records found in this file.'};
   return finish(readFhir(j, now));
  }
  if (t[0] === '<') return {error:'This is an XML file (FHIR XML or CDA). Only FHIR JSON and HL7 v2 files are read for now. Please ask the hospital for FHIR JSON.'};
  return {error:'This file is not a FHIR (JSON) or HL7 v2 record.'};
 }
 function finish(R){
  if (R.error) return R;
  if (R.patients > 1) return {error:'This file holds records of more than one patient, so nothing was filled. Please send the record of one patient only.'};
  R.dropped = Array.from(new Set(R.dropped));
  R.ill = Array.from(new Set(R.ill));
  R.meds = Array.from(new Set(R.meds));
  R.allergy = Array.from(new Set(R.allergy));
  const seen = new Set(); R.docs = R.docs.filter(d => { const k = d.data.length + ':' + d.data.slice(0, 200) + d.data.slice(-200); if (seen.has(k)) return false; seen.add(k); return true; });
  if (R.allergy.length > 1) R.allergy = R.allergy.filter(a => a !== 'None known');
  // Urgent results: the lab's own critical mark, or the written critical-value table above (adults only).
  const age = parseInt(R.age, 10);
  R.labs.forEach(o => {
   const own = /CRITICAL/.test(o.flag || '');
   const tab = critical(o, o.code, age);
   if (own || tab) o.urgent = own && tab ? 'lab marked critical, and ' + tab : own ? 'lab marked critical' : tab;
  });
  R.urgent = R.labs.filter(o => o.urgent);
  R.adultTable = age >= 18;
  // newest result of each test first, keeping every result
  R.labs.sort((a, b) => (b.when || '').localeCompare(a.when || ''));
  R.labText = R.labs.length ? 'Lab results from the hospital record (' + R.kind + '):\n' + R.labs.map(o => '- ' + labLine(o)).join('\n') : '';
  R.noteText = R.notes.length ? 'Report conclusions from the hospital record:\n' + R.notes.map(n => '- ' + n).join('\n') : '';
  if (!R.age && !R.sex && !R.ill.length && !R.meds.length && !R.allergy.length && !R.labs.length && !R.notes.length && !R.docs.length) R.error = 'The file was read, but it holds nothing that this form uses (age, sex, illnesses, medicines, allergies or results).';
  return R;
 }

 /* ---------- export: signed opinion as an ABDM-style FHIR document ---------- */
 function uuid(){
  const b = new Uint8Array(16);
  try { (root.crypto || require('crypto').webcrypto).getRandomValues(b); } catch(e) { for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256); }
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
 }
 function iso(t){ // local India time with offset, e.g. 2026-12-27T17:40:00+05:30
  const d = new Date(t), off = -d.getTimezoneOffset(), sg = off >= 0 ? '+' : '-', a = Math.abs(off);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + sg + p(Math.floor(a / 60)) + ':' + p(a % 60);
 }
 function b64(s){
  let bin = '';
  if (typeof TextEncoder !== 'undefined') { const u = new TextEncoder().encode(s); for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); }
  else bin = unescape(encodeURIComponent(s)); // older phones: same UTF-8 bytes
  return (root.btoa || (x => Buffer.from(x, 'binary').toString('base64')))(bin);
 }
 function xhtml(s){ return '<div xmlns="http://www.w3.org/1999/xhtml"><p>' + String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])).replace(/\n/g, '<br/>') + '</p></div>'; }
 const SCT = 'http://snomed.info/sct';
 const CONSULT = {system:SCT, code:'371530004', display:'Clinical consultation report'};

 /* c: the case; text: the signed opinion as plain text (the same words the doctor copies or shares). */
 function opinionBundle(c, text, appUrl){
  const s = c.signed || {};
  const at = s.at || Date.now();
  const id = {bundle:uuid(), comp:uuid(), pat:uuid(), prac:uuid(), enc:uuid(), doc:uuid()};
  const u = k => 'urn:uuid:' + id[k];
  const caseSys = (appUrl || 'https://krishnaglendale-cmd.github.io/doctor-assistant/') + 'case-number';
  const sexMap = {Male:'male', Female:'female', Other:'other'};
  const patient = {resourceType:'Patient', id:id.pat, meta:{profile:[NRCES + 'Patient']},
   text:{status:'generated', div:xhtml('Patient sent without name, ABHA number or phone. Age ' + str(c.age) + ' years, ' + str(c.sex) + '. Case ' + str(c.id) + '.')},
   identifier:[{type:{coding:[{system:'http://terminology.hl7.org/CodeSystem/v2-0203', code:'ANON', display:'Anonymous identifier'}], text:'Doctor, your Assistant case number (not an ABHA number)'}, system:caseSys, value:str(c.id)}]};
  if (sexMap[c.sex]) patient.gender = sexMap[c.sex];
  const prac = {resourceType:'Practitioner', id:id.prac, meta:{profile:[NRCES + 'Practitioner']},
   identifier:[{type:{coding:[{system:'http://terminology.hl7.org/CodeSystem/v2-0203', code:'MD', display:'Medical License number'}], text:'Medical council registration'}, value:str(s.reg) || 'not given'}],
   name:[{text:str(s.by) || 'Signing specialist'}]};
  const enc = {resourceType:'Encounter', id:id.enc, meta:{profile:[NRCES + 'Encounter']}, status:'finished',
   class:{system:'http://terminology.hl7.org/CodeSystem/v3-ActCode', code:'VR', display:'virtual'},
   subject:{reference:u('pat')}, period:{start:iso(c.created || at), end:iso(at)}};
  const doc = {resourceType:'DocumentReference', id:id.doc, meta:{profile:[NRCES + 'DocumentReference']}, status:'current', docStatus:'final',
   type:{coding:[CONSULT], text:'Specialist opinion'}, subject:{reference:u('pat')}, date:iso(at), author:[{reference:u('prac')}],
   content:[{attachment:{contentType:'text/plain; charset=utf-8', language:'en-IN', title:'Specialist opinion, case ' + str(c.id), creation:iso(at), data:b64(text)}}]};
  const comp = {resourceType:'Composition', id:id.comp, meta:{profile:[NRCES + 'OPConsultRecord']}, language:'en-IN',
   text:{status:'generated', div:xhtml(text)},
   identifier:{system:caseSys, value:str(c.id) + '-opinion'}, status:'final',
   type:{coding:[CONSULT], text:'Specialist opinion'}, subject:{reference:u('pat')}, encounter:{reference:u('enc')},
   date:iso(at), author:[{reference:u('prac'), display:str(s.by)}], title:'Another view from ' + (str(s.spec) || 'a specialist') + ', case ' + str(c.id),
   attester:[{mode:'legal', time:iso(at), party:{reference:u('prac')}}],
   section:[{title:'Specialist opinion', code:{coding:[CONSULT]}, text:{status:'generated', div:xhtml(text)}, entry:[{reference:u('doc')}]}]};
  return {resourceType:'Bundle', id:id.bundle, meta:{versionId:'1', lastUpdated:iso(Date.now()), profile:[NRCES + 'DocumentBundle'], security:[{system:'http://terminology.hl7.org/CodeSystem/v3-Confidentiality', code:'V', display:'very restricted'}]},
   identifier:{system:'urn:ietf:rfc:3986', value:'urn:uuid:' + id.bundle}, type:'document', timestamp:iso(Date.now()),
   entry:[['comp', comp], ['pat', patient], ['prac', prac], ['enc', enc], ['doc', doc]].map(([k, r]) => ({fullUrl:u(k), resource:r}))};
 }

 /* ---------- DICOM (scan files from a PACS, CD or scanner): one picture, made on the phone ----------
    dicomImage(bytes, dicomParser) reads a DICOM file with the dicom-parser library (MIT, loaded only when needed)
    and returns ONE picture (the middle frame) plus a few plain facts. The patient's name, ID, birth date,
    the hospital and the doctors are never read. Only the picture made here is sent with the case, never the
    original DICOM file. Pictures that may have words burned into them (ultrasound, screenshots) are flagged. */
 const DCM_NATIVE = ['1.2.840.10008.1.2', '1.2.840.10008.1.2.1'];
 const DCM_JPEG = ['1.2.840.10008.1.2.4.50'];
 function isDicom(bytes){ return bytes && bytes.length > 132 && bytes[128] === 68 && bytes[129] === 73 && bytes[130] === 67 && bytes[131] === 77; }
 function dicomImage(bytes, dp){
  if (!isDicom(bytes)) return {error:'This is not a DICOM file.'};
  let ds; try { ds = dp.parseDicom(bytes); } catch(e) { return {error:'This DICOM file could not be read (it may be damaged).'}; }
  const S = t => { try { return str(ds.string(t)); } catch(e) { return ''; } };
  const U16 = t => { try { return ds.uint16(t); } catch(e) { return undefined; } };
  const F = (t, i) => { try { const v = ds.floatString(t, i || 0); return isFinite(v) ? v : undefined; } catch(e) { return undefined; } };
  const ts = S('x00020010');
  const rows = U16('x00280010'), cols = U16('x00280011'), bits = U16('x00280100'), spp = U16('x00280002') || 1, pr = U16('x00280103') || 0;
  const photo = S('x00280004').toUpperCase(), planar = U16('x00280006') || 0;
  const frames = Math.max(1, parseInt(S('x00280008'), 10) || 1), frame = Math.floor((frames - 1) / 2);
  const modality = S('x00080060').toUpperCase();
  const clean = x => x.replace(/[^A-Za-z0-9 ,.()\-\/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const ageRaw = S('x00101010'); const am = /^(\d{3})([DWMY])$/.exec(ageRaw);
  const meta = {modality, body: clean(S('x00180015')), study: clean(S('x00081030')), series: clean(S('x0008103e')),
   date: (/^(\d{4})(\d{2})(\d{2})$/.exec(S('x00080020')) || []).slice(1).join('-'),
   age: am ? (am[2] === 'Y' ? String(+am[1]) : '0') : '', sex: sexWord(S('x00100040')), rows, cols, frames, frame: frame + 1,
   burned: S('x00280301').toUpperCase() === 'YES' || ['US','SC','OT','XC','ES','GM','SM','DOC'].includes(modality)};
  meta.title = [modality || 'Scan', meta.body || meta.study || meta.series].filter(Boolean).join(' ') + (frames > 1 ? ' (picture ' + meta.frame + ' of ' + frames + ')' : '');
  const el = ds.elements.x7fe00010;
  if (!el) return {error:'This DICOM file has no picture in it (it may be a report or a list). Please send the written report as a photo or PDF.', meta};
  if (!rows || !cols) return {error:'This DICOM file does not say its picture size, so it cannot be shown.', meta};
  if (DCM_JPEG.includes(ts)) {
   let jpeg;
   try { jpeg = ds.elements.x7fe00010.basicOffsetTable && ds.elements.x7fe00010.basicOffsetTable.length ? dp.readEncapsulatedImageFrame(ds, el, frame) : (frames === 1 ? dp.readEncapsulatedPixelDataFromFragments(ds, el, 0, el.fragments.length) : dp.readEncapsulatedImageFrame(ds, el, frame, dp.createJPEGBasicOffsetTable(ds, el))); }
   catch(e) { return {error:'The picture inside this DICOM file could not be read.', meta}; }
   return {meta, jpeg};
  }
  if (!DCM_NATIVE.includes(ts)) return {error:'This DICOM file is stored in a compressed form this phone cannot open (' + (ts || 'unknown') + '). Please ask for an uncompressed DICOM, or a JPG of the image.', meta};
  if (el.encapsulatedPixelData) return {error:'The picture inside this DICOM file could not be read.', meta};
  if (!(bits === 8 || bits === 16)) return {error:'This DICOM picture uses ' + bits + '-bit values, which this phone cannot show. Please send a JPG of the image.', meta};
  const bpp = bits / 8, n = rows * cols, frameBytes = n * spp * bpp;
  const start = el.dataOffset + frame * frameBytes;
  if (start + frameBytes > bytes.length) return {error:'This DICOM file is cut short, so the picture cannot be shown.', meta};
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rgba = new Uint8ClampedArray(n * 4);
  if (spp === 3) {
   if (photo !== 'RGB' || bits !== 8) return {error:'This colour DICOM picture (' + photo + ') cannot be shown here. Please send a JPG of the image.', meta};
   for (let i = 0; i < n; i++) {
    const r = planar ? bytes[start + i] : bytes[start + i * 3], g = planar ? bytes[start + n + i] : bytes[start + i * 3 + 1], b = planar ? bytes[start + 2 * n + i] : bytes[start + i * 3 + 2];
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255;
   }
   return {meta, width: cols, height: rows, rgba};
  }
  if (spp !== 1 || !/^MONOCHROME[12]$/.test(photo)) return {error:'This DICOM picture (' + (photo || 'unknown type') + ') cannot be shown here. Please send a JPG of the image.', meta};
  const slope = F('x00281053') || 1, icpt = F('x00281052') || 0;
  const vals = new Float32Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
   const o = start + i * bpp;
   const raw = bpp === 1 ? (pr ? dv.getInt8(o) : dv.getUint8(o)) : (pr ? dv.getInt16(o, true) : dv.getUint16(o, true));
   const v = raw * slope + icpt; vals[i] = v; if (v < lo) lo = v; if (v > hi) hi = v;
  }
  let c = F('x00281050'), w = F('x00281051');
  if (!(w > 1)) { c = (lo + hi) / 2; w = Math.max(2, hi - lo); meta.window = 'auto'; } else meta.window = 'centre ' + c + ', width ' + w;
  const inv = photo === 'MONOCHROME1';
  for (let i = 0; i < n; i++) {
   let y = ((vals[i] - (c - 0.5)) / (w - 1) + 0.5) * 255; y = y < 0 ? 0 : y > 255 ? 255 : y; if (inv) y = 255 - y;
   rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = Math.round(y); rgba[i * 4 + 3] = 255;
  }
  return {meta, width: cols, height: rows, rgba};
 }

 const API = {readRecord, readFhir, readHl7, opinionBundle, labLine, ageFrom, critical, CRIT, isDicom, dicomImage, MAX_BYTES};
 if (typeof module !== 'undefined' && module.exports) module.exports = API;
 root.DYAInterop = API;
})(typeof window !== 'undefined' ? window : globalThis);
