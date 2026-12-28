/**
 * gas-mock.js — minimal in-memory mocks of the Google Apps Script services
 * used by Phase 0 (SpreadsheetApp, DriveApp, PropertiesService, LockService,
 * Utilities, Session, MailApp, ScriptApp, Logger, MimeType). Phase 2 adds
 * Drive files inside folders, MailApp.sendEmail capture and trigger builders.
 *
 * Fidelity notes (behaviours the real services have that we reproduce, because
 * the code under test depends on them):
 *   - getRange() outside the sheet's max rows/columns throws.
 *   - Cells not formatted as plain text ("@") auto-convert numeric strings to
 *     numbers and ISO-like date strings to Date objects, like Sheets does.
 *   - A string starting with "=" is treated as a formula (stored as the marker
 *     "#FORMULA!"), unless prefixed with an apostrophe (stored literally).
 *   - New spreadsheets contain an empty "Sheet1" (1000 x 26).
 * This is a test double, not a full emulator: final verification must happen
 * in real Apps Script with runPhase0Tests().
 */
'use strict';
const crypto = require('crypto');

function createGasMocks() {
  let idSeq = 0;
  const newId = (p) => `${p}_${(++idSeq).toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

  /* ------------------------------ Sheets ------------------------------ */
  class MockSheet {
    constructor(name) {
      this.name = name;
      this.maxRows = 1000;
      this.maxCols = 26;
      this.cells = new Map(); // "r,c" -> value
      this.formats = new Map(); // "r,c" -> number format
      this.frozenRows = 0;
      this.id = ++idSeq;
    }
    getName() { return this.name; }
    setName(n) { this.name = n; return this; }
    getSheetId() { return this.id; }
    getMaxRows() { return this.maxRows; }
    getMaxColumns() { return this.maxCols; }
    getLastRow() {
      let last = 0;
      for (const [k, v] of this.cells) if (v !== '') last = Math.max(last, +k.split(',')[0]);
      return last;
    }
    getLastColumn() {
      let last = 0;
      for (const [k, v] of this.cells) if (v !== '') last = Math.max(last, +k.split(',')[1]);
      return last;
    }
    getRange(row, col, numRows = 1, numCols = 1) {
      if (typeof row === 'string') throw new Error('A1 notation not supported by mock');
      if (row < 1 || col < 1 || numRows < 1 || numCols < 1 ||
          row + numRows - 1 > this.maxRows || col + numCols - 1 > this.maxCols) {
        throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
      }
      return new MockRange(this, row, col, numRows, numCols);
    }
    getDataRange() {
      return this.getRange(1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1));
    }
    setFrozenRows(n) { this.frozenRows = n; }
    insertRowsAfter(after, n) { this._shiftRows(after + 1, n); this.maxRows += n; }
    insertColumnsAfter(after, n) { this.maxCols += n; }
    deleteRow(r) {
      if (r < 1 || r > this.maxRows) throw new Error('Row out of range');
      const cells = new Map(), formats = new Map();
      for (const [store, out] of [[this.cells, cells], [this.formats, formats]]) {
        for (const [k, v] of store) {
          const [rr, cc] = k.split(',').map(Number);
          if (rr === r) continue;
          out.set(`${rr > r ? rr - 1 : rr},${cc}`, v);
        }
      }
      this.cells = cells; this.formats = formats; this.maxRows -= 1;
    }
    _shiftRows(from, n) {
      const shift = (store) => {
        const out = new Map();
        for (const [k, v] of store) {
          const [rr, cc] = k.split(',').map(Number);
          out.set(`${rr >= from ? rr + n : rr},${cc}`, v);
        }
        return out;
      };
      this.cells = shift(this.cells); this.formats = shift(this.formats);
    }
  }

  const NUMERIC_RE = /^-?\d+(\.\d+)?$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?)?$/;

  class MockRange {
    constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
    _each(fn) {
      for (let r = 0; r < this.nr; r++) for (let c = 0; c < this.nc; c++) fn(r, c, `${this.row + r},${this.col + c}`);
    }
    getValues() {
      const out = Array.from({ length: this.nr }, () => new Array(this.nc).fill(''));
      this._each((r, c, k) => { const v = this.sheet.cells.get(k); out[r][c] = v === undefined ? '' : v; });
      return out;
    }
    getValue() { return this.getValues()[0][0]; }
    setValues(values) {
      if (!Array.isArray(values) || values.length !== this.nr || values.some((row) => row.length !== this.nc)) {
        throw new Error(`The number of rows/columns in the data does not match the range (${this.nr}x${this.nc}).`);
      }
      this._each((r, c, k) => this.sheet.cells.set(k, this._convert(values[r][c], this.sheet.formats.get(k))));
      return this;
    }
    setValue(v) { return this.setValues(Array.from({ length: this.nr }, () => new Array(this.nc).fill(v))); }
    _convert(v, format) {
      if (v === null || v === undefined) return '';
      if (typeof v !== 'string') return v;
      if (v.startsWith("'")) return v.slice(1);
      if (v.startsWith('=')) return '#FORMULA!';
      if (format === '@') return v;
      if (NUMERIC_RE.test(v)) return Number(v);
      if (DATE_RE.test(v)) return new Date(v.length === 10 ? v + 'T00:00:00+07:00' : v);
      if (v.toUpperCase() === 'TRUE') return true;
      if (v.toUpperCase() === 'FALSE') return false;
      return v;
    }
    setNumberFormat(f) { this._each((r, c, k) => this.sheet.formats.set(k, f)); return this; }
    setNumberFormats(fs) {
      if (fs.length !== this.nr || fs.some((row) => row.length !== this.nc)) throw new Error('Format dimensions mismatch');
      this._each((r, c, k) => this.sheet.formats.set(k, fs[r][c]));
      return this;
    }
    setFontWeight() { return this; }
    setBackground() { return this; }
    setFontColor() { return this; }
  }

  class MockSpreadsheet {
    constructor(name) {
      this.name = name; this.id = newId('ss'); this.tz = 'America/Los_Angeles';
      this.sheets = [new MockSheet('Sheet1')];
    }
    getId() { return this.id; }
    getName() { return this.name; }
    getUrl() { return `https://docs.google.com/spreadsheets/d/${this.id}/edit`; }
    getSheets() { return this.sheets.slice(); }
    getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
    insertSheet(name, index) {
      if (this.getSheetByName(name)) throw new Error(`A sheet with the name "${name}" already exists.`);
      const s = new MockSheet(name);
      const i = index === undefined ? this.sheets.length : index;
      this.sheets.splice(i, 0, s);
      return s;
    }
    deleteSheet(s) {
      if (this.sheets.length === 1) throw new Error('Cannot delete the only sheet.');
      this.sheets = this.sheets.filter((x) => x !== s);
    }
    getSpreadsheetTimeZone() { return this.tz; }
    setSpreadsheetTimeZone(tz) { this.tz = tz; }
  }

  /* ------------------------------ Mail / triggers ------------------------------ */
  const mails = [];
  const mailState = { quota: 100 };
  const triggers = [];
  const serviceUrl = { value: null };

  /* ------------------------------ Drive ------------------------------ */
  const files = new Map(); // id -> file
  const folders = new Map();
  const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };

  class MockFolder {
    constructor(name, parent) { this.name = name; this.id = newId('fld'); this.trashed = false; this.parent = parent || null; }
    getId() { return this.id; }
    getName() { return this.name; }
    getUrl() { return `https://drive.google.com/drive/folders/${this.id}`; }
    isTrashed() { return this.trashed; }
    setTrashed(t) { this.trashed = t; return this; }
    createFolder(n) { const f = new MockFolder(n, this); folders.set(f.id, f); return f; }
    getFoldersByName(n) { return iter([...folders.values()].filter((f) => f.parent === this && f.name === n)); }
    getFolders() { return iter([...folders.values()].filter((f) => f.parent === this)); }
    // Phase 2: plain files inside folders (Drive validator).
    getFiles() { return iter([...files.values()].filter((f) => f.parent === this)); }
    createFile(name, content, mimeType) { const f = new MockDriveFile(name, mimeType || 'text/plain', this); files.set(f.id, f); return f; }
    setName(n) { this.name = n; return this; }
  }
  class MockDriveFile {
    constructor(name, mimeType, parent) { this.name = name; this.mimeType = mimeType; this.parent = parent; this.trashed = false; this.id = newId('file'); }
    getId() { return this.id; }
    getName() { return this.name; }
    getMimeType() { return this.mimeType; }
    getSize() { return this.size === undefined ? 1024 : this.size; }
    getBlob() { return { mockBlobOf: this.id }; }
    getUrl() { return `https://drive.google.com/file/d/${this.id}/view`; }
    isTrashed() { return this.trashed; }
    setTrashed(t) { this.trashed = t; return this; }
  }
  class MockFile {
    constructor(ss) { this.ss = ss; this.trashed = false; this.parent = null; }
    getId() { return this.ss.id; }
    getName() { return this.ss.name; }
    getMimeType() { return 'application/vnd.google-apps.spreadsheet'; }
    getUrl() { return `https://docs.google.com/spreadsheets/d/${this.ss.id}/edit`; }
    isTrashed() { return this.trashed; }
    setTrashed(t) { this.trashed = t; return this; }
    moveTo(folder) { this.parent = folder; return this; }
  }

  const SpreadsheetApp = {
    create(name) { const ss = new MockSpreadsheet(name); files.set(ss.id, new MockFile(ss)); return ss; },
    openById(id) {
      const f = files.get(id);
      if (!f) throw new Error(`Unexpected error while getting the method or property openById on object SpreadsheetApp.`);
      return f.ss;
    },
    getActiveSpreadsheet() { return null; }
  };

  const DriveApp = {
    getFileById(id) { const f = files.get(id); if (!f) throw new Error('No item with the given ID could be found.'); return f; },
    getFilesByName(n) { return iter([...files.values()].filter((f) => f.getName() === n)); },
    getFolderById(id) { const f = folders.get(id); if (!f) throw new Error('No item with the given ID could be found.'); return f; },
    getFoldersByName(n) { return iter([...folders.values()].filter((f) => f.name === n)); },
    createFolder(n) { const f = new MockFolder(n); folders.set(f.id, f); return f; }
  };

  /* ------------------------------ Others ------------------------------ */
  const props = new Map();
  const PropertiesService = {
    getScriptProperties() {
      return {
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty(k, v) { props.set(k, String(v)); return this; },
        deleteProperty(k) { props.delete(k); return this; },
        getProperties: () => Object.fromEntries(props)
      };
    }
  };

  let lockHeld = false;
  const lockStats = { acquired: 0, maxNested: 0 };
  const LockService = {
    getScriptLock() {
      return {
        tryLock() { if (lockHeld) throw new Error('Mock: lock acquired twice (re-entrancy bug)'); lockHeld = true; lockStats.acquired++; return true; },
        waitLock() { this.tryLock(); },
        releaseLock() { lockHeld = false; },
        hasLock: () => lockHeld
      };
    }
  };

  const TZ_OFFSETS = { 'Asia/Jakarta': 7 * 60, UTC: 0, GMT: 0 };
  const Utilities = {
    getUuid: () => crypto.randomUUID(),
    // Apps Script returns signed bytes in a plain array.
    base64Decode(s) {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error('Could not decode string.');
      return Array.from(new Int8Array(Buffer.from(s, 'base64')));
    },
    base64Encode: (bytes) => Buffer.from(Int8Array.from(bytes).buffer).toString('base64'),
    formatDate(date, tz, pattern) {
      if (!(tz in TZ_OFFSETS)) throw new Error('Mock formatDate: unsupported timezone ' + tz);
      const d = new Date(date.getTime() + TZ_OFFSETS[tz] * 60000);
      const pad = (n, w = 2) => String(n).padStart(w, '0');
      const tokens = {
        yyyy: d.getUTCFullYear(), MM: pad(d.getUTCMonth() + 1), dd: pad(d.getUTCDate()),
        HH: pad(d.getUTCHours()), mm: pad(d.getUTCMinutes()), ss: pad(d.getUTCSeconds())
      };
      return pattern.replace(/'([^']*)'|yyyy|MM|dd|HH|mm|ss/g, (m, lit) => (lit !== undefined ? lit : tokens[m]));
    },
    sleep() {}
  };

  /* HtmlService: reads <name>.html from the project root. Templates support
     printing scriptlets <?!= expr ?> evaluated in the project's VM context
     (bindContext must be called after the context is created). */
  const fsMod = require('fs');
  const pathMod = require('path');
  const vmMod = require('vm');
  let htmlRoot = null, htmlCtx = null;
  const readHtml = (name) => fsMod.readFileSync(pathMod.join(htmlRoot, name.endsWith('.html') ? name : name + '.html'), 'utf8');
  const makeOutput = (content) => {
    const out = {
      content, title: '', meta: {},
      getContent: () => out.content,
      setTitle(t) { out.title = t; return out; },
      getTitle: () => out.title,
      addMetaTag(n, c) { out.meta[n] = c; return out; },
      setXFrameOptionsMode() { return out; },
      setFaviconUrl() { return out; }
    };
    return out;
  };
  const HtmlService = {
    createHtmlOutput: (html) => makeOutput(html),
    createHtmlOutputFromFile: (name) => makeOutput(readHtml(name)),
    createTemplateFromFile: (name) => ({
      evaluate() {
        const src = readHtml(name);
        if (/<\?(?!!=)/.test(src.replace(/<\?!=[\s\S]*?\?>/g, ''))) {
          throw new Error('Mock HtmlService only supports <?!= ?> scriptlets');
        }
        return makeOutput(src.replace(/<\?!=([\s\S]*?)\?>/g, (m, expr) => String(vmMod.runInContext(expr.trim().replace(/;$/, ''), htmlCtx))));
      }
    }),
    XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' }
  };

  const logs = [];
  const sandboxConsole = {
    log: (...a) => logs.push(['log', a.join(' ')]),
    warn: (...a) => logs.push(['warn', a.join(' ')]),
    error: (...a) => logs.push(['error', a.join(' ')]),
    info: (...a) => logs.push(['info', a.join(' ')])
  };

  return {
    globals: {
      SpreadsheetApp, DriveApp, PropertiesService, LockService, Utilities,
      MimeType: { GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet' },
      Session: {
        getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }),
        getActiveUser: () => ({ getEmail: () => 'owner@example.com' }),
        getScriptTimeZone: () => 'Asia/Jakarta'
      },
      HtmlService,
      MailApp: {
        getRemainingDailyQuota: () => mailState.quota,
        sendEmail(opts) { if (mailState.quota < 1) throw new Error('Service invoked too many times for one day: email.'); mailState.quota--; mails.push(opts); }
      },
      ScriptApp: {
        WeekDay: Object.freeze({ MONDAY: 'MONDAY', TUESDAY: 'TUESDAY', WEDNESDAY: 'WEDNESDAY', THURSDAY: 'THURSDAY', FRIDAY: 'FRIDAY', SATURDAY: 'SATURDAY', SUNDAY: 'SUNDAY' }),
        getProjectTriggers: () => triggers.slice(),
        deleteTrigger(t) { const i = triggers.indexOf(t); if (i !== -1) triggers.splice(i, 1); },
        newTrigger(handler) {
          const spec = { handler };
          const builder = {
            timeBased() { return builder; },
            atHour(h) { spec.hour = h; return builder; },
            everyMinutes(n) { spec.everyMinutes = n; return builder; },
            everyDays(n) { spec.everyDays = n; return builder; },
            onWeekDay(d) { spec.weekDay = d; return builder; },
            inTimezone(tz) { spec.tz = tz; return builder; },
            create() {
              const t = { spec, id: newId('trg'), getHandlerFunction: () => handler, getUniqueId() { return this.id; } };
              triggers.push(t);
              return t;
            }
          };
          return builder;
        },
        getService: () => ({ getUrl: () => serviceUrl.value }),
        getScriptId: () => 'mock-script-id',
        newStateToken() {
          const s = { args: {} };
          const b = {
            withMethod(m) { s.method = m; return b; },
            withArgument(k, v) { s.args[k] = v; return b; },
            withTimeout(t) { s.timeout = t; return b; },
            createToken: () => JSON.stringify(s)
          };
          return b;
        }
      },
      Logger: { log: (...a) => logs.push(['Logger', a.join(' ')]) },
      console: sandboxConsole
    },
    internals: { files, folders, props, logs, lockStats, isLockHeld: () => lockHeld, mails, mailState, triggers, serviceUrl },
    bindContext(ctx, root) { htmlCtx = ctx; htmlRoot = root; }
  };
}

module.exports = { createGasMocks };
