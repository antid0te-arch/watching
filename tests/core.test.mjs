import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  add, diff, parse, iso, isDate, periods, wstats, predictCycle, detectShift, buildModel, dayInfo,
  migrate, analyze, pmsPattern, insights, upcoming, reminderDue, buildICS, partnerSummary, cleanEntry, tempPoints,
} from '../js/core.js';

const mk = (settings = {}) => migrate({ settings, days: {} });
function addPeriod(db, start, len = 5, flow = 'medium') { for (let i = 0; i < len; i++) db.days[add(start, i)] = { ...(db.days[add(start, i)] || {}), flow }; }
function cyclesFrom(db, start, lens, plen = 5) { let s = start; addPeriod(db, s, plen); for (const l of lens) { s = add(s, l); addPeriod(db, s, plen); } return s; }

test('Datumsrechnung über Jahreswechsel, Schaltjahr und Sommerzeit', () => {
  assert.equal(add('2026-12-30', 3), '2027-01-02');
  assert.equal(add('2028-02-28', 1), '2028-02-29');
  assert.equal(add('2027-02-28', 1), '2027-03-01');
  assert.equal(diff('2026-03-28', '2026-03-30'), 2); // Zeitumstellung Ende März
  assert.equal(diff('2026-10-24', '2026-10-26'), 2); // Zeitumstellung Ende Oktober
  assert.equal(diff('2026-12-25', '2027-01-05'), 11);
  assert.equal(iso(parse('2026-01-01')), '2026-01-01');
  assert.ok(isDate('2026-02-28')); assert.ok(!isDate('2026-02-30')); assert.ok(!isDate('x'));
});

test('Perioden werden zusammengefasst, eine Lücke wird überbrückt, Schmierblutung zählt nicht', () => {
  const days = { '2026-01-01': { flow: 'heavy' }, '2026-01-02': { flow: 'medium' }, '2026-01-04': { flow: 'light' }, '2026-01-10': { flow: 'spotting' }, '2026-01-29': { flow: 'medium' } };
  assert.deepEqual(periods(days), [{ start: '2026-01-01', end: '2026-01-04' }, { start: '2026-01-29', end: '2026-01-29' }]);
});

test('Gewichtete Statistik bevorzugt neuere Werte', () => {
  const s = wstats([26, 26, 26, 32]);
  assert.ok(s.mean > 27.5 && s.mean < 32);
  assert.equal(wstats([]).n, 0);
  assert.equal(wstats([28]).sd, 0);
});

test('Vorhersage ohne Daten nutzt Startwert, mit wenig Daten wird gemischt', () => {
  assert.equal(predictCycle([], 30).mean, 30);
  assert.equal(predictCycle([26], 30).mean, 28);
  const p = predictCycle([27, 29, 28, 28, 27, 29], 35);
  assert.ok(Math.abs(p.mean - 28) < 0.6);
  assert.ok(p.sd >= 1);
});

test('Modell: regelmäßige Zyklen → richtige nächste Periode und Eisprung', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-05', [28, 28, 28, 28, 28, 28]);
  const t = add(last, 10);
  const m = buildModel(db, t);
  assert.equal(m.avgCycle, 28);
  assert.equal(m.avgPeriod, 5);
  assert.equal(m.next, add(last, 28));
  assert.equal(m.cur.ov, add(last, 14));
  assert.equal(m.regularity, 'regular');
  assert.equal(m.confidence, 'high');
  assert.equal(m.cycleDay, 11);
  assert.equal(m.late, 0);
  assert.equal(m.mae, 0);
  assert.equal(dayInfo(m, db.days, add(last, 14)).ov, true);
  assert.equal(dayInfo(m, db.days, add(last, 10)).phase, 'fert');
  assert.equal(dayInfo(m, db.days, add(last, 6)).phase, 'foll');
  assert.equal(dayInfo(m, db.days, add(last, 20)).phase, 'lut');
  assert.equal(dayInfo(m, db.days, add(last, 28)).pred, true);
});

test('Modell: unregelmäßige Zyklen → breiterer Zeitraum und geringe Sicherheit', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [24, 38, 29, 41, 26]);
  const m = buildModel(db, add(last, 3));
  assert.equal(m.regularity, 'irregular');
  assert.ok(m.uncertainty >= 5, 'Unsicherheit ' + m.uncertainty);
  assert.equal(m.confidence, 'low');
  assert.ok(diff(m.nextRange[0], m.nextRange[1]) >= 10);
});

test('Modell: kein fester 28-Tage-Wert – lange Zyklen werden gelernt', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [34, 35, 34, 35]);
  const m = buildModel(db, add(last, 2));
  assert.ok(m.avgCycle >= 34 && m.avgCycle <= 35);
});

test('Modell: Ausreißer (vergessene Periode) wird nicht in den Schnitt gerechnet', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [28, 29, 28, 57, 28, 29]);
  const m = buildModel(db, add(last, 2));
  assert.ok(m.cycles.find(c => c.len === 57).outlier);
  assert.ok(m.avgCycle <= 29);
});

test('Modell: verspätete Periode', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [28, 28, 28]);
  const m = buildModel(db, add(last, 31));
  assert.equal(m.late, 3);
  assert.equal(m.next, add(last, 32));
  assert.ok(m.lateBeyondRange);
  assert.ok(insights(db, m).some(i => i.id === 'late'));
});

test('Modell: laufende Periode wird fortgeschrieben, „Periode vorbei“ beendet sie', () => {
  const db = mk();
  const prev = cyclesFrom(db, '2026-01-01', [28, 28]);
  const start = add(prev, 28);
  addPeriod(db, start, 2);
  let m = buildModel(db, add(start, 2));
  assert.ok(m.inPeriod);
  assert.equal(m.periodDay, 3);
  assert.equal(m.cur.end, add(start, 4));
  db.days[add(start, 2)] = { flow: 'none' };
  m = buildModel(db, add(start, 2));
  assert.ok(!m.inPeriod);
  assert.equal(m.cur.end, add(start, 1));
});

test('Historische Korrektur verändert die Vorhersage sofort', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [28, 28, 28]);
  const before = buildModel(db, add(last, 5)).next;
  // erste Periode war in Wahrheit 4 Tage früher
  for (let i = 0; i < 5; i++) delete db.days[add('2026-01-01', i)];
  addPeriod(db, '2025-12-28', 5);
  const after = buildModel(db, add(last, 5));
  assert.notEqual(after.cycles[0].len, 28);
  assert.equal(after.cycles[0].len, 32);
  assert.ok(after.next >= before);
});

test('Temperaturanstieg nach 3-über-6-Regel', () => {
  const pts = [36.4, 36.45, 36.38, 36.42, 36.4, 36.44, 36.41, 36.43, 36.7, 36.72, 36.75].map((v, i) => [i + 1, v]);
  const sh = detectShift(pts);
  assert.equal(sh.day, 9);
  assert.equal(detectShift(pts.slice(0, 9)), null);
  assert.equal(detectShift([36.5, 36.5, 36.5, 36.5, 36.5, 36.5, 36.6, 36.6, 36.6].map((v, i) => [i + 1, v])), null); // Anstieg < 0,2
});

test('Lutealphase wird aus Temperaturkurven gelernt', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [30, 30, 30]);
  let s = '2026-01-01';
  for (let c = 0; c < 3; c++) {
    for (let d = 5; d < 30; d++) db.days[add(s, d)] = { ...(db.days[add(s, d)] || {}), temp: d < 17 ? 36.4 + (d % 2) * 0.03 : 36.75 };
    s = add(s, 30);
  }
  const m = buildModel(db, add(last, 3));
  assert.equal(m.lutealSource, 'temp');
  assert.equal(m.luteal, 14);
  assert.equal(m.cycles[0].ovTemp, add('2026-01-01', 16));
  assert.ok(tempPoints(db.days, '2026-01-01', '2026-01-30').length > 10);
});

test('Migration aus Version 1 erhält alle Daten', () => {
  const v1 = { settings: { name: 'Mia', cycleLen: 30, periodLen: 4, luteal: 14, pill: true, pin: 'abc', lastBackup: null },
    days: { '2026-01-01': { flow: 'medium', pain: 'Stark', symptoms: ['Krämpfe'] }, '2026-01-02': { temp: '36,5' }, 'kaputt': { flow: 'x' }, '2026-01-03': {} } };
  const db = migrate(v1);
  assert.equal(db.v, 2);
  assert.equal(db.settings.name, 'Mia');
  assert.equal(db.settings.cycleLen, 30);
  assert.equal(db.settings.legacyPin, 'abc');
  assert.equal(db.settings.pin, undefined);
  assert.equal(db.days['2026-01-01'].pain, 3);
  assert.equal(db.days['2026-01-02'].temp, 36.5);
  assert.equal(Object.keys(db.days).length, 2);
  assert.ok(db.settings.categories.mood);
  assert.deepEqual(migrate(db), db, 'Migration ist idempotent');
  assert.equal(migrate(null), null);
});

test('cleanEntry entfernt leere Werte, behält 0', () => {
  assert.deepEqual(cleanEntry({ a: [], b: '', c: null, d: 0, e: false, f: ['x'] }), { d: 0, f: ['x'] });
});

test('Analyse zählt Symptome je Phase und erkennt PMS-Muster', () => {
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [28, 28, 28, 28]);
  let s = '2026-01-01';
  for (let c = 0; c < 4; c++) {
    const next = add(s, 28);
    for (let i = 1; i <= 3; i++) db.days[add(next, -i)] = { symptoms: ['Brustspannen'], moods: ['Gereizt'], energy: 2 };
    for (let i = 6; i <= 9; i++) db.days[add(s, i)] = { moods: ['Energiegeladen'], energy: 5 };
    s = next;
  }
  const m = buildModel(db, add(last, 2));
  const A = analyze(db, m, '2025-12-01', add(last, 2));
  const b = A.symptoms.find(x => x.name === 'Brustspannen');
  assert.equal(b.total, 12);
  assert.equal(b.lut, 12);
  assert.ok(A.phaseAvg.energy.lut < A.phaseAvg.energy.foll);
  const pms = pmsPattern(db, m, m.cycles);
  assert.ok(pms.list.some(x => x.name === 'Brustspannen' && x.cycles === 4));
  assert.ok(!pms.list.some(x => x.name === 'Energiegeladen'));
  const ins = insights(db, m);
  assert.ok(ins.some(i => i.id === 'pms' && i.type === 'personal'));
  assert.ok(ins.every(i => ['personal', 'estimate', 'education', 'notice'].includes(i.type)));
  assert.equal(new Set(ins.map(i => i.id)).size, ins.length, 'keine doppelten Erkenntnisse');
});

test('Erkenntnisse ohne Daten stürzen nicht ab', () => {
  const db = mk();
  const m = buildModel(db, '2026-05-01');
  assert.equal(m.cur, null);
  assert.equal(insights(db, m)[0].id, 'start');
  assert.deepEqual(upcoming(db, m), []);
  assert.equal(analyze(db, m, '2026-01-01', '2026-05-01').logged, 0);
});

test('Erinnerungen: Fälligkeit wiederholender Termine', () => {
  assert.equal(reminderDue({ date: '2026-03-10', repeat: 'none' }, '2026-03-08'), 2);
  assert.equal(reminderDue({ date: '2026-03-01', repeat: 'none' }, '2026-03-08'), null);
  assert.equal(reminderDue({ date: '2026-03-01', repeat: 'weekly' }, '2026-03-08'), 0);
  assert.equal(reminderDue({ date: '2026-01-31', repeat: 'monthly' }, '2026-02-27'), 1); // 28. Feb
  assert.equal(reminderDue({ repeat: 'daily' }, '2026-03-08'), 0);
});

test('Kalender-Export ist gültiges iCalendar', () => {
  const db = mk({ pill: true, pillTime: '08:30' });
  const last = cyclesFrom(db, '2026-01-01', [28, 28]);
  db.settings.reminders.custom = [{ id: 'a1', text: 'Frauenärztin, Kontrolle; bitte', date: '2026-04-02', repeat: 'none', time: '10:15' }];
  const m = buildModel(db, add(last, 3));
  const ics = buildICS(db, m, { periods: true, pill: true, custom: true, log: true }, new Date('2026-03-01T10:00:00Z'));
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.trim().endsWith('END:VCALENDAR'));
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 6 + 1 + 1 + 1);
  assert.ok(ics.includes('RRULE:FREQ=DAILY'));
  assert.ok(ics.includes('DTSTART:20260402T101500'));
  assert.ok(ics.includes('Frauenärztin\\, Kontrolle\\; bitte'));
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, 'Zeile zu lang: ' + line);
});

test('Partner-Text enthält nur ausgewählte Informationen', () => {
  const db = mk({ name: 'Mia' });
  const last = cyclesFrom(db, '2026-01-01', [28, 28]);
  const t = add(last, 3);
  db.days[t] = { ...(db.days[t] || {}), symptoms: ['Krämpfe'], moods: ['Gereizt'], sex: 'Ungeschützt' };
  const m = buildModel(db, t);
  const txt = partnerSummary(db, m, { phase: true, next: false, mood: true, symptoms: false }, t);
  assert.ok(txt.includes('Gereizt'));
  assert.ok(!txt.includes('Krämpfe'));
  assert.ok(!txt.includes('Ungeschützt'));
  assert.ok(!txt.includes('Nächste Periode'));
});

test('Schwangerschaftschance: hoch um den Eisprung, niedrig in Periode und Lutealphase', async () => {
  const { chanceOf } = await import('../js/core.js');
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [28, 28, 28, 28, 28, 28]);
  const m = buildModel(db, add(last, 3));
  const ov = m.cur.ov;
  assert.equal(chanceOf(m, db.days, ov).level, 'high');
  assert.equal(chanceOf(m, db.days, add(ov, -1)).level, 'high');
  assert.equal(chanceOf(m, db.days, add(ov, -2)).level, 'high');
  assert.equal(chanceOf(m, db.days, last).level, 'low');          // Periodentag
  assert.equal(chanceOf(m, db.days, add(ov, 6)).level, 'low');    // Lutealphase
  assert.equal(chanceOf(m, db.days, add(last, 4)).level, 'low');  // früh im Zyklus
  assert.ok(chanceOf(m, db.days, add(ov, -1)).p > chanceOf(m, db.days, add(ov, -4)).p);
  assert.ok(chanceOf(m, db.days, ov).p <= 0.33);
  assert.equal(chanceOf(buildModel(mk(), '2026-01-01'), {}, '2026-01-01'), null);
});

test('Schwangerschaftschance: bei unregelmäßigen Zyklen breiter und vorsichtiger', async () => {
  const { chanceOf } = await import('../js/core.js');
  const reg = mk(); const l1 = cyclesFrom(reg, '2026-01-01', [28, 28, 28, 28, 28]);
  const irr = mk(); const l2 = cyclesFrom(irr, '2026-01-01', [22, 36, 25, 40, 28]);
  const mr = buildModel(reg, add(l1, 2)), mi = buildModel(irr, add(l2, 2));
  const count = (m, db, from) => { let n = 0; for (let i = 0; i < 45; i++) if (chanceOf(m, db.days, add(from, i)).level !== 'low') n++; return n; };
  assert.ok(count(mi, irr, l2) > count(mr, reg, l1), 'mehr Tage mit erhöhter Chance bei unregelmäßigem Zyklus');
  assert.ok(chanceOf(mi, irr.days, mi.cur.ov).p < chanceOf(mr, reg.days, mr.cur.ov).p, 'Spitze niedriger, weil Eisprung unsicherer');
});

test('Schwangerschaftschance: nach gemessenem Temperaturanstieg niedrig', async () => {
  const { chanceOf } = await import('../js/core.js');
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [28, 28, 28]);
  for (let d = 4; d <= 20; d++) db.days[add(last, d)] = { ...(db.days[add(last, d)] || {}), temp: d < 15 ? 36.4 + (d % 2) * 0.03 : 36.75 };
  const m = buildModel(db, add(last, 20));
  assert.equal(m.cur.ovSource, 'temp');
  assert.equal(chanceOf(m, db.days, add(m.cur.ov, 3)).level, 'low');
  assert.ok(chanceOf(m, db.days, add(m.cur.ov, 3)).p <= 0.01);
});

test('Backup-Erinnerung: nach 14 Tagen ohne Backup, dann alle 30 Tage, Schlummern möglich', async () => {
  const { backupDue } = await import('../js/core.js');
  const db = mk();
  assert.equal(backupDue(db, '2026-03-01'), false);
  cyclesFrom(db, '2026-01-01', [28]);
  assert.equal(backupDue(db, '2026-01-10'), false);
  assert.equal(backupDue(db, '2026-01-20'), true);
  db.settings.lastBackup = '2026-01-20';
  assert.equal(backupDue(db, '2026-02-10'), false);
  assert.equal(backupDue(db, '2026-02-19'), true);
  db.settings.backupSnooze = '2026-02-25';
  assert.equal(backupDue(db, '2026-02-20'), false);
  assert.equal(backupDue(db, '2026-02-26'), true);
});

test('Hai-Sprüche passen zur Situation und bleiben bei deutlicher Verspätung ernst', async () => {
  const { haiMessage } = await import('../js/core.js');
  const db = mk();
  assert.match(haiMessage(db, buildModel(db, '2026-01-01')), /Hai/);
  const last = cyclesFrom(db, '2026-01-01', [28, 28, 28]);
  assert.match(haiMessage(db, buildModel(db, last)), /begonnen|Hai ist da/);
  assert.match(haiMessage(db, buildModel(db, add(last, 2))), /Tag 3|Runden|bald müde/);
  assert.match(haiMessage(db, buildModel(db, add(last, 26))), /2 Tagen|Anmarsch|Haiwoche/);
  assert.match(haiMessage(db, buildModel(db, add(last, 27))), /morgen/i);
  assert.equal(haiMessage(db, buildModel(db, add(last, 40))), null);
  for (let i = 0; i < 28; i++) { const msg = haiMessage(db, buildModel(db, add(last, i))); assert.ok(msg && !msg.includes('{n}'), 'Platzhalter ersetzt: ' + msg); }
});

test('Pillen-Modus: Packungstag, Pause, Placebo, Langzyklus', async () => {
  const { pillStatus } = await import('../js/core.js');
  const S = { pill: true, pillType: '21-7-pause', pillStart: '2026-01-01' };
  assert.equal(pillStatus({ ...S, pill: false }, '2026-01-05'), null);
  assert.equal(pillStatus({ ...S, pillStart: null }, '2026-01-05'), null);
  let p = pillStatus(S, '2026-01-01');
  assert.equal(p.day, 1); assert.ok(p.takeToday && !p.inFree); assert.equal(p.daysToFree, 21);
  p = pillStatus(S, '2026-01-21');
  assert.equal(p.day, 21); assert.equal(p.daysToFree, 1);
  p = pillStatus(S, '2026-01-22');
  assert.ok(p.inFree); assert.equal(p.freeDay, 1); assert.equal(p.takeToday, false);
  assert.equal(p.nextPack, '2026-01-29'); assert.equal(p.bleedFrom, '2026-01-23');
  p = pillStatus(S, '2026-01-29');
  assert.equal(p.day, 1); assert.equal(p.packNo, 1); assert.equal(p.packStart, '2026-01-29');
  p = pillStatus({ ...S, pillType: '24-4-placebo' }, '2026-01-26');
  assert.ok(p.inFree && p.takeToday, 'Placebo-Tage werden eingenommen');
  p = pillStatus({ ...S, pillType: '28-0' }, '2026-03-15');
  assert.ok(!p.inFree && p.takeToday); assert.equal(p.daysToFree, null);
  p = pillStatus({ ...S, pillType: '84-7-pause' }, '2026-03-26');
  assert.ok(p.inFree); assert.equal(p.freeDay, 1);
  p = pillStatus(S, '2025-12-30');
  assert.ok(p.notStarted); assert.equal(p.startsIn, 2);
  p = pillStatus(S, '2026-12-31');  // über den Jahreswechsel hinweg stabil
  assert.ok(p.day >= 1 && p.day <= 28);
});

test('Pillen-Modus: Einnahme-Treue, vergessene Pille, Erinnerungen, Hai, Kalender-Export', async () => {
  const { pillAdherence, upcoming, haiMessage, buildICS } = await import('../js/core.js');
  const db = mk({ pill: true, pillType: '21-7-pause', pillStart: '2026-01-01', pillTime: '08:00' });
  for (let i = 0; i < 21; i++) if (i !== 9) db.days[add('2026-01-01', i)] = { pill: true };
  const a = pillAdherence(db, '2026-01-25');
  assert.equal(a.due, 21); assert.equal(a.taken, 20);
  db.settings.pillSince = '2026-01-15';
  assert.equal(pillAdherence(db, '2026-01-25').due, 7, 'zählt erst ab Aktivierung');
  db.settings.pillSince = null;
  let m = buildModel(db, '2026-01-11');
  assert.ok(upcoming(db, m).some(u => u.id === 'pill-missed'), 'vergessene Pille von gestern');
  const keep = db.days['2026-01-21']; delete db.days['2026-01-21'];
  m = buildModel(db, '2026-01-21');
  assert.ok(upcoming(db, m).some(u => u.id === 'pill' && /letzte Pille/.test(u.text)));
  db.days['2026-01-21'] = keep;
  m = buildModel(db, '2026-01-24');
  const ups = upcoming(db, m);
  assert.ok(ups.some(u => u.id === 'pill-pause' && /Tag 3 von 7/.test(u.text)));
  assert.ok(!ups.some(u => u.id === 'pill'), 'in der Pause keine Einnahme-Erinnerung');
  assert.match(haiMessage(db, buildModel(db, '2026-01-22')), /Pillenpause|hormonfrei/);
  assert.match(haiMessage(db, buildModel(db, '2026-01-28')), /neuen Packung|Neue Packung/);
  const ics = buildICS(db, buildModel(db, '2026-01-05'), { pill: true, periods: false }, new Date('2026-01-05T10:00:00Z'));
  assert.ok(ics.includes('RRULE:FREQ=DAILY;COUNT=21'));
  assert.ok(ics.includes('Neue Packung beginnen'));
});

test('Hai-Maskottchen: Stimmung je Situation, Durchtippen, ernst bei deutlicher Verspätung', async () => {
  const { haiLines, HAI_EXTRA } = await import('../js/core.js');
  const db = mk();
  const last = cyclesFrom(db, '2026-01-01', [28, 28, 28]);
  assert.equal(haiLines(db, buildModel(db, last)).mood, 'cozy');
  assert.equal(haiLines(db, buildModel(db, add(last, 27))).mood, 'alert');
  const h = haiLines(db, buildModel(db, add(last, 8)));
  assert.ok(h.lines.length > HAI_EXTRA.length, 'Situations-Sprüche plus Extras');
  assert.equal(new Set(h.lines).size, h.lines.length, 'keine doppelten Sprüche beim Durchtippen');
  const late = haiLines(db, buildModel(db, add(last, 40)));
  assert.ok(late.serious); assert.equal(late.lines.length, 1); assert.ok(!/🦈|😅/.test(late.lines[0]));
});
