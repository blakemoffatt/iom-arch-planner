/**
 * Arch Planner sync: a small Google Apps Script that keeps the app's export code online.
 *
 * It only uses this script's own storage. It asks for no permissions and can't see your Drive,
 * email or anything else in your account. Anyone with the web address can read or replace what's
 * saved here, so treat the address like a password.
 *
 * Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 */
var KEEP = 5;            // copies kept per slot (the latest and the ones before it)
var CHUNK = 8000;        // Google allows 9 KB per stored value
var MAX = 40000;         // characters per copy: 2 slots x (5 + 1) copies must stay under 500 KB
var SLOTS = ['main', 'test'];

function doGet(e) {
  var p = (e && e.parameter) || {};
  return answer(function () { return read(slotOf(p.slot), p.rev ? Number(p.rev) : null); });
}

function doPost(e) {
  return answer(function () {
    var req = JSON.parse(e.postData.contents);
    var slot = slotOf(req.slot);
    if (typeof req.data !== 'string' || !/^ARCH[01]:[\w-]+$/.test(req.data)) throw new Error('Not an Arch Planner code');
    if (req.data.length > MAX) throw new Error('Too much data to save');
    return write(slot, req);
  });
}

function answer(fn) {
  var out;
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    out = fn();
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  } finally {
    lock.releaseLock();
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function slotOf(s) {
  var slot = s || 'main';
  if (SLOTS.indexOf(slot) < 0) throw new Error('Unknown slot');
  return slot;
}

function head(slot) {
  var h = PropertiesService.getScriptProperties().getProperty(slot + '.head');
  return h ? JSON.parse(h) : { rev: 0, copies: [] };
}

function read(slot, rev) {
  var h = head(slot);
  var want = rev || h.rev;
  var info = h.copies.filter(function (c) { return c.rev === want; })[0];
  if (!info) return { ok: true, rev: h.rev, data: null, copies: h.copies };
  var props = PropertiesService.getScriptProperties();
  var data = '';
  for (var i = 0; i < info.parts; i++) data += props.getProperty(slot + '.' + info.rev + '.' + i) || '';
  return { ok: true, rev: h.rev, dataRev: info.rev, savedAt: info.savedAt, device: info.device, data: data, copies: h.copies };
}

/** Saves only if the sender had the latest copy (base = its revision), unless force is set. */
function write(slot, req) {
  var h = head(slot);
  if (!req.force && Number(req.base || 0) !== h.rev) {
    var cur = read(slot, null);
    cur.ok = false;
    cur.conflict = true;
    return cur;
  }
  var props = PropertiesService.getScriptProperties();
  var info = { rev: h.rev + 1, savedAt: new Date().toISOString(), device: String(req.device || '').slice(0, 40), parts: 0 };
  var parts = {};
  for (var i = 0; i < req.data.length; i += CHUNK) parts[slot + '.' + info.rev + '.' + info.parts++] = req.data.slice(i, i + CHUNK);
  props.setProperties(parts, false);
  // The head is written last, so a save that fails part-way leaves the old copy in place.
  var copies = [info].concat(h.copies);
  props.setProperty(slot + '.head', JSON.stringify({ rev: info.rev, copies: copies.slice(0, KEEP) }));
  copies.slice(KEEP).forEach(function (c) {
    for (var j = 0; j < c.parts; j++) props.deleteProperty(slot + '.' + c.rev + '.' + j);
  });
  return { ok: true, rev: info.rev, savedAt: info.savedAt };
}
