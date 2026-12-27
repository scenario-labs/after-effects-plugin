'use strict';
// A stand-in for After Effects' ExtendScript host, for the offline suite. It is NOT After Effects: it models what the
// bridge and the kit call, with the behaviours measured live (FACTS.md) where they exist and the suspected ones marked
// "to measure". Files are real files in a temp folder, so links, FIFOs and renames behave as on disk. The script runs in
// its own vm context with the methods ES3 lacks removed, so a call ExtendScript does not have fails here too.
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const HOST_DIR = path.resolve(__dirname, '..');
const CATALOG = JSON.parse(fs.readFileSync(path.resolve(HOST_DIR, '..', 'shared', 'catalog.json'), 'utf8'));
// the public tools that run each job of the bridge (a job not named here serves the tool of the same name)
const RUNS = { export_frames: ['export_frames', 'add_environment_light'], capture_views: ['check_integration'], fit_probe: ['fit_model'],
  scenario_status: ['scenario_status', 'import_result', 'swap_placeholder', 'fit_model', 'add_environment_light'] };
// what only the bridge answers: the server turns Expired into Timeout and BadJson into Internal (server gen.py, calls.py)
const BRIDGE_ONLY = ['Expired', 'BadJson'];
// scenario_status answers from the last heartbeat, marked stale, when its own job is interrupted (server tools.py)
const NOT_AN_ERROR_OF = { scenario_status: ['JobInterrupted'] };
const AE_COMM = '/Applications/Adobe After Effects 2027/Adobe After Effects 2027.app/Contents/MacOS/After Effects';
let built = false;

function buildOnce() {
  if (built) return;
  execFileSync('python3', [path.join(HOST_DIR, 'build.py')], { stdio: 'pipe' });
  execFileSync('python3', [path.join(HOST_DIR, 'build.py'), '--test'], { stdio: 'pipe' });
  built = true;
}

const STRIP_ES5 = `
(function () {
  var a = ['indexOf','lastIndexOf','forEach','map','filter','reduce','reduceRight','some','every','find','findIndex','findLast','includes','fill','keys','values','entries','flat','flatMap','at','copyWithin'];
  var s = ['trim','trimStart','trimEnd','trimLeft','trimRight','includes','startsWith','endsWith','repeat','padStart','padEnd','codePointAt','normalize','at','replaceAll','matchAll'];
  var o = ['keys','values','entries','assign','create','defineProperty','defineProperties','getOwnPropertyNames','getOwnPropertyDescriptor','freeze','seal','getPrototypeOf','setPrototypeOf','fromEntries','is'];
  var i;
  for (i = 0; i < a.length; i++) { delete Array.prototype[a[i]]; }
  for (i = 0; i < s.length; i++) { delete String.prototype[s[i]]; }
  for (i = 0; i < o.length; i++) { delete Object[o[i]]; }
  delete Array.isArray; delete Array.from; delete Array.of; delete Function.prototype.bind; delete Date.now;
  delete this.JSON; delete this.Map; delete this.Set; delete this.Promise; delete this.Symbol; delete this.Reflect; delete this.Proxy;
})();`;

class FakeHost {
  constructor(opts = {}) {
    this.unlisted = [];
    buildOnce();
    const h = this;
    this.tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scn-ae-')));
    this.userData = path.join(this.tmp, 'userdata');
    this.root = path.join(this.userData, 'Scenario', 'After Effects');
    if (opts.root !== false) fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.now = 1795000000000;
    this.pid = 4242;
    this.comm = opts.comm || AE_COMM;
    this.processes = { 4242: this.comm };
    this.scriptingPref = opts.scriptingPref !== false;
    this.fileName = opts.fileName || '/Applications/Adobe After Effects 2027/Scripts/Startup/scenario_after_effects.jsx';
    this.osName = opts.os || 'Macintosh OS 26.5.0/64';
    this.decodePercent = true;          // to measure in M1: File decodes %XX
    this.removeLies = false;            // to measure in M1: remove() of a missing file returns false
    this.hooks = {};                    // afterCopy(src, dst), beforeRemove(path)
    this.frameDelayMs = 300;
    this.frameNever = false;
    this.pending = [];
    this.shell = [];
    this.opened = [];                   // every path the script opened, to prove what it never reads
    this.tasks = {}; this.taskSeq = 0;
    this.history = []; this.group = null; this.undoing = false; this.undoCalls = 0; this.commands = [];
    this.undoGroups = [];               // the name of every beginUndoGroup call, the empty groups included (history keeps only groups that hold a change)
    this.imports = [];                  // every importFile call
    this.headReads = [];                // every file whose first bytes the script read
    this.binaryReadFails = false;       // a BINARY read that gives nothing (to measure in M2)
    this.noModified = false;            // File.modified gives nothing (to measure in M2)
    this.noLayerByID = false;           // project.layerByID gives nothing (documented, to measure in M2)
    this.noModelClass = false;          // a model layer is not an instance of ThreeDModelLayer (to measure in M2)
    this.renders = [];                  // every saveFrameToPng call, with what was visible
    this.noUndo = new Set();            // kinds of write Edit > Undo does not take back here: 'comment', 'renderer', 'interpretation' (to measure live)
    this.refuseWrite = null;            // (object, field, value) => true: After Effects raises an error on that write
    this.ignoreWrite = null;            // (object, field, value) => true: the write raises nothing and does not take [not measured]
    this.suppress = 0; this.settings = {};
    this.nextId = 100;
    this.items = [];
    this.project = this._project();
    this.context = vm.createContext({});
    this.mk = vm.runInContext('(function(){var a=[],i;for(i=0;i<arguments.length;i++){a.push(arguments[i]);}return a;})', this.context);
    this._globals();
    vm.runInContext(STRIP_ES5, this.context);
    if (opts.installId !== false) this.writeInstallId(opts.installId || 'a1b2c3d4e5f60718');
    if (opts.load !== false) this.load(opts.build || 'test');
  }

  // ---- driving
  load(build = 'test') {
    const name = build === 'test' ? 'scenario_after_effects.test.jsx' : 'scenario_after_effects.jsx';
    const code = fs.readFileSync(path.join(HOST_DIR, 'dist', name), 'utf8');
    vm.runInContext(code, this.context, { filename: name });
    this.api = vm.runInContext('this.__scenarioAE', this.context);
    this.SCN = vm.runInContext('this.__scenarioAETest', this.context) || null;
    return this;
  }
  tick(ms = 300) { this.advance(ms); if (this.api) this.api.poll(); }
  run(ticks = 1, ms = 300) { for (let i = 0; i < ticks; i++) this.tick(ms); }
  advance(ms) {
    this.now += ms;
    const due = this.pending.filter((p) => p.at <= this.now);
    this.pending = this.pending.filter((p) => p.at > this.now);
    for (const p of due) fs.writeFileSync(p.path, p.content);
  }
  dir(name) { return path.join(this.root, name); }
  writeInstallId(id) { fs.mkdirSync(this.dir('app'), { recursive: true }); fs.writeFileSync(path.join(this.dir('app'), 'install_id'), id + '\n'); }
  jobId(offset = 0, tail = null) { this.seq = (this.seq || 0) + 1; return String(this.now + offset) + '-' + (tail || ('0000000' + this.seq.toString(16)).slice(-8)); }
  job(tool, args = {}, extra = {}) {
    const id = extra.id || this.jobId();
    return Object.assign({ v: 1, id, call: id, tool, args, client: 'test-client', created: this.now, expires: this.now + 300000 }, extra);
  }
  drop(job, name = null) {
    fs.mkdirSync(this.dir('inbox'), { recursive: true });
    const p = path.join(this.dir('inbox'), name || job.id + '.json');
    fs.writeFileSync(p + '.tmp', typeof job === 'string' ? job : JSON.stringify(job));
    fs.renameSync(p + '.tmp', p);
    return p;
  }
  call(tool, args = {}, extra = {}) { const j = this.job(tool, args, extra); this.drop(j); this.run(2); return this.result(j.id); }
  result(id) {
    const p = path.join(this.dir('outbox'), id + '.json');
    const r = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
    if (r && r.ok === false && r.error) this.listed(r.tool, r.error.type);
    return r;
  }
  // Every error a job of the bridge answers is one the documentation of each tool that runs this job lists (or one the
  // server turns into a listed one before the agent sees it: BRIDGE_ONLY).
  listed(tool, type) {
    if (!Object.prototype.hasOwnProperty.call(CATALOG.host, tool) || BRIDGE_ONLY.indexOf(type) >= 0) return;
    for (const name of RUNS[tool] || [tool]) {
      const errors = CATALOG.tools.filter((t) => t.name === name)[0].errors;
      if (errors.indexOf(type) < 0 && (NOT_AN_ERROR_OF[name] || []).indexOf(type) < 0) { this.unlisted.push(tool + ' answered ' + type + ', which the error list of ' + name + ' does not name'); }
    }
    if (this.unlisted.length) throw new Error(this.unlisted[this.unlisted.length - 1]);
  }
  json(rel) { const p = path.join(this.root, rel); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null; }
  ls(name) { const d = this.dir(name); return fs.existsSync(d) ? fs.readdirSync(d).sort() : []; }
  panel(name, args) { return JSON.parse(this.api.panelCall(name, args === undefined ? undefined : JSON.stringify(args))); }
  switchOn(name = 'agents_may_modify') { return this.panel('settings_set', { name, value: true }); }
  into(x) { return vm.runInContext('(' + JSON.stringify(x) + ')', this.context); }
  dispose() { fs.rmSync(this.tmp, { recursive: true, force: true }); }

  // ---- the project
  mutate(inverse) {
    if (this.undoing) return;
    this.project.dirty = true;
    if (this.group) this.group.ops.push(inverse); else this.history.push({ name: '(step)', ops: [inverse] });
  }
  mutateKind(kind, inverse) { if (kind && this.noUndo.has(kind)) { if (!this.undoing) this.project.dirty = true; return; } this.mutate(inverse); }
  _prop(obj, name, initial, guard, kind) {
    const h = this; let v = initial;
    Object.defineProperty(obj, name, { enumerable: true, configurable: true, get() { return v; }, set(x) {
      if (guard && obj.locked && !h.undoing) throw new Error('After Effects error: layer is locked');
      if (h.refuseWrite && !h.undoing && h.refuseWrite(obj, name, x)) throw new Error('After Effects error: the value could not be set');
      if (h.ignoreWrite && !h.undoing && h.ignoreWrite(obj, name, x)) return;
      if (v === x) return;
      const old = v; v = x; h.mutateKind(kind, () => { v = old; });
    } });
  }
  _project() {
    const h = this;
    const root = new FolderItem(h, 'Root', null);
    const p = { file: null, dirty: false, rootFolder: root, activeItem: null, renderQueue: { rendering: false }, bitsPerChannel: 8, linearizeWorkingSpace: false, workingSpace: 'sRGB IEC61966-2.1', colorManagementSystem: 0,
      get numItems() { return h.items.length; },
      item(i) { return h.items[i - 1]; },
      itemByID(id) { const it = h.items.find((x) => x.id === id); if (!it) throw new Error('no item'); return it; },
      layerByID(id) { if (h.noLayerByID) return null; for (const it of h.items) { if (it instanceof CompItem) { const l = it.layers.find((x) => x.id === id); if (l) return l; } } return null; },
      items: {
        addFolder(name) { const f = new FolderItem(h, name, p.rootFolder); h.items.push(f); h.mutate(() => { h.items.splice(h.items.indexOf(f), 1); }); return f; },
        addComp(name, width, height, pixelAspect, duration, fps) {
          const c = new CompItem(h, { name, width, height, duration, fps }); h.items.push(c); h.mutate(() => { h.items.splice(h.items.indexOf(c), 1); }); return c;
        } },
      // importFile: a test file is a JSON description of what After Effects would read in it ({width, height, duration, fps,
      // alpha, alphaMode, audio, model, footprint}); anything else is a file After Effects cannot load.
      importFile(io) {
        if (!(io instanceof ImportOptions)) throw new Error('TEST: importFile takes ImportOptions');
        h.imports.push({ path: io.file.fsName, sequence: !!io.sequence });
        if (h.hooks.beforeImport) h.hooks.beforeImport(io.file.fsName);
        let d; try { d = describe(fs.readFileSync(io.file.fsName)); } catch (e) { throw new Error('After Effects error: the file format is not supported'); }
        if (d.nothing) return null;
        if (io.sequence) { d = Object.assign({}, d, { duration: fs.readdirSync(path.dirname(io.file.fsName)).filter((n) => n !== '.DS_Store').length / 30, fps: 30, nativeFps: 30 }); }
        const f = new FootageItem(h, Object.assign({ name: path.basename(io.file.fsName), imported: true, file: io.file.fsName }, d));
        h.items.push(f); h.mutate(() => { h.items.splice(h.items.indexOf(f), 1); });
        // an import that adds its item and then raises [not measured: the bridge must take such an item back too]
        if (h.hooks.afterImportAdd) h.hooks.afterImportAdd(f, io.file.fsName);
        return f;
      } };
    return p;
  }
  addFolder(name, parent = null) { const f = new FolderItem(this, name, parent || this.project.rootFolder); this.items.push(f); return f; }
  // otherProject(): the person opens another project. The objects of the earlier one stop being valid [documented; to
  // measure], and the new project numbers its items from the same first id [not measured: the bridge must not count on
  // ids that differ between two projects].
  otherProject(firstId, o = {}) {
    // o.stillValid: isValid goes on answering true for the objects of the earlier project (the case nobody measured)
    if (!o.stillValid) {
      for (const it of this.items) { it._dead = true; for (const l of it.layers || []) l._dead = true; }
      this.project.rootFolder._dead = true;
    }
    this.items.length = 0; this.history.length = 0;
    // o.sameRoot (with stillValid): the root folder of the new project compares equal to the earlier one's, the other
    // case nobody measured
    if (!(o.sameRoot && o.stillValid)) this.project.rootFolder = new FolderItem(this, 'Root', null);
    if (firstId) this.nextId = firstId;
    this.project.activeItem = null; this.project.file = null; this.project.dirty = false;
  }
  addFootage(o = {}) { const f = new FootageItem(this, o); this.items.push(f); return f; }
  addComp(o = {}) {
    const c = new CompItem(this, o);
    this.items.push(c);
    for (const l of o.layers || []) c.add(l);
    return c;
  }

  _globals() {
    const h = this, g = this.context;
    class File {
      constructor(p) { let s = p instanceof File ? p._p : String(p); if (h.decodePercent) { try { s = decodeURIComponent(s); } catch (e) { /* kept */ } } this._p = s; this.encoding = ''; this.lineFeed = ''; this._mode = null; this._buf = ''; }
      get fsName() { return this._p; }
      get name() { return encodeURI(path.basename(this._p)); }
      get displayName() { return path.basename(this._p); }
      get exists() { try { return !fs.statSync(this._p).isDirectory(); } catch (e) { return false; } }
      get length() { try { return fs.statSync(this._p).size; } catch (e) { return 0; } }
      get alias() { try { return fs.lstatSync(this._p).isSymbolicLink(); } catch (e) { return false; } }
      open(mode) {
        h.opened.push(this._p);
        if (mode === 'r') {
          let st; try { st = fs.statSync(this._p); } catch (e) { return false; }
          if (!st.isFile()) throw new Error('TEST: the script opened something that is not a regular file: ' + this._p);
          // BINARY gives one character per byte [to measure in M2: the first bytes of a PNG and of a QuickTime file read this way]
          this._buf = fs.readFileSync(this._p, this.encoding === 'BINARY' ? 'latin1' : 'utf8');
          if (h.binaryReadFails && this.encoding === 'BINARY') this._buf = '';
        }
        else { if (h.failWrites && h.failWrites(this._p)) return false; this._buf = ''; }
        this._mode = mode; return true;
      }
      read(n) { if (n === undefined) return this._buf; if (this.encoding !== 'BINARY') throw new Error('TEST: read(n) without BINARY encoding'); h.headReads.push(this._p); return this._buf.slice(0, n); }
      get modified() { if (h.noModified) return null; let ms; try { ms = fs.statSync(this._p).mtimeMs; } catch (e) { return null; } return { getTime() { return Math.floor(ms); } }; }
      get parent() { return new Folder(path.dirname(this._p)); }
      write(t) { this._buf += String(t); return true; }
      close() { const w = this._mode === 'w'; if (w) fs.writeFileSync(this._p, this._buf); this._mode = null; return !(w && h.failCloses && h.failCloses(this._p)); }
      copy(target) { const t = target instanceof File ? target._p : String(target); try { fs.copyFileSync(this._p, t); } catch (e) { return false; } if (h.hooks.afterCopy) h.hooks.afterCopy(this._p, t); return true; }
      remove() { if (h.hooks.beforeRemove) h.hooks.beforeRemove(this._p); try { fs.unlinkSync(this._p); return true; } catch (e) { return h.removeLies; } }
      rename(n) { try { fs.renameSync(this._p, path.join(path.dirname(this._p), String(n))); this._p = path.join(path.dirname(this._p), String(n)); return true; } catch (e) { return false; } }
    }
    class Folder {
      constructor(p) { this._p = p instanceof Folder ? p._p : String(p); }
      get fsName() { return this._p; }
      get name() { return encodeURI(path.basename(this._p)); }
      get exists() { try { return fs.statSync(this._p).isDirectory(); } catch (e) { return false; } }
      get alias() { try { return fs.lstatSync(this._p).isSymbolicLink(); } catch (e) { return false; } }
      create() { try { fs.mkdirSync(this._p, { recursive: true }); return true; } catch (e) { return false; } }
      getFiles(mask) {
        let names = []; try { names = fs.readdirSync(this._p); } catch (e) { return h.mk(); }
        const ext = mask && mask.charAt(0) === '*' ? mask.substring(1) : null;
        const out = names.filter((n) => !ext || n.endsWith(ext)).map((n) => { const full = path.join(this._p, n); let dirLike = false; try { dirLike = fs.lstatSync(full).isDirectory(); } catch (e) { /* gone */ } return dirLike ? new Folder(full) : new File(full); });
        return h.mk(...out);
      }
      static get userData() { return new Folder(h.userData); }
    }
    class FakeDate { getTime() { return h.now; } }
    const app = {
      version: '27.0x47', isRenderEngine: false, project: this.project,
      settings: {
        haveSetting(s, k) { return Object.prototype.hasOwnProperty.call(h.settings, s + '/' + k); },
        getSetting(s, k) { return h.settings[s + '/' + k]; },
        saveSetting(s, k, v) { h.settings[s + '/' + k] = String(v); },
      },
      preferences: { getPrefAsLong() { return h.scriptingPref ? 1 : 0; } },
      scheduleTask(code, ms, repeat) { const id = ++h.taskSeq; h.tasks[id] = { code, ms, repeat }; return id; },
      cancelTask(id) { delete h.tasks[id]; },
      beginUndoGroup(name) { h.undoGroups.push(name); if (h.group) throw new Error('TEST: nested undo group'); h.group = { name, ops: [] }; },
      endUndoGroup() { if (h.group && h.group.ops.length) h.history.push(h.group); h.group = null; },
      beginSuppressDialogs() { h.suppress++; },
      endSuppressDialogs() { h.suppress--; },
      executeCommand(id) {
        h.commands.push(id);
        if (id !== 16) throw new Error('TEST: a menu command other than Undo: ' + id);
        h.undoCalls++;
        if (h.hooks.beforeUndo && h.hooks.beforeUndo() === false) return;
        const step = h.history.pop(); if (!step) return;
        h.undoing = true; try { for (let i = step.ops.length - 1; i >= 0; i--) step.ops[i](); } finally { h.undoing = false; }
      },
    };
    const system = { callSystem(cmd) {
      if (!h.scriptingPref) throw new Error('scripting preference is off');
      h.shell.push(cmd);
      if (cmd === '/bin/ps -o pid=,comm= -p $PPID') return ' ' + h.pid + ' ' + h.comm + '\n';
      const m = /^\/bin\/ps -o comm= -p ([0-9]+)$/.exec(cmd);
      if (m) return (h.processes[Number(m[1])] || '') + '\n';
      throw new Error('TEST: a shell command that is not on the list: ' + cmd);
    } };
    const dollar = { os: h.osName, fileName: h.fileName, sleep(ms) { h.advance(ms); } };
    // isValid: false for an object of a project that is no longer open [documented; to measure for a held comp]
    const isValid = (o) => !!o && o._dead !== true;
    Object.assign(g, { File, Folder, Date: FakeDate, app, system, isValid, $: dollar, CompItem, FolderItem, FootageItem, AVLayer, CameraLayer, LightLayer,
      TextLayer, ShapeLayer, ThreeDModelLayer, SolidSource, PlaceholderSource, FileSource, ImportOptions,
      AlphaMode: ALPHA, LightType: LIGHT, PropertyType: PT });
    dollar.global = vm.runInContext('this', g);
    this.File = File; this.Folder = Folder;
  }
}

// A test asset is the first bytes of a real file of its type (16 bytes, what the bridge reads), then the JSON description of what
// After Effects would read in it. A file that starts with '{' is the description alone (what tests wrote before the bridge
// looked at first bytes: kept for files the bridge must refuse).
const SIGNATURES = {
  png: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], jpg: [0xFF, 0xD8, 0xFF, 0xE0], jpeg: [0xFF, 0xD8, 0xFF, 0xE0],
  webp: [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')], wav: [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WAVE')],
  tif: [0x49, 0x49, 0x2A, 0x00], tiff: [0x4D, 0x4D, 0x00, 0x2A], psd: [...Buffer.from('8BPS')], exr: [0x76, 0x2F, 0x31, 0x01],
  hdr: [...Buffer.from('#?RADIANCE\n')], glb: [...Buffer.from('glTF'), 2, 0, 0, 0], flac: [...Buffer.from('fLaC')], mkv: [0x1A, 0x45, 0xDF, 0xA3],
  webm: [0x1A, 0x45, 0xDF, 0xA3], mov: [0, 0, 0, 0x14, ...Buffer.from('ftypqt  ')], mp4: [0, 0, 0, 0x18, ...Buffer.from('ftypisom')],
  m4v: [0, 0, 0, 0x18, ...Buffer.from('ftypM4V ')], m4a: [0, 0, 0, 0x18, ...Buffer.from('ftypM4A ')], mp3: [...Buffer.from('ID3'), 3, 0],
  aac: [0xFF, 0xF1, 0x50, 0x80],
};
function signed(name, description) {
  const ext = path.extname(name).slice(1).toLowerCase(), sig = SIGNATURES[ext];
  const body = Buffer.from(typeof description === 'string' ? description : JSON.stringify(description), 'utf8');
  if (!sig) return body;
  const head = Buffer.alloc(16, 0x20); Buffer.from(sig).copy(head);
  return Buffer.concat([head, body]);
}
function describe(buf) { return JSON.parse((buf[0] === 0x7B ? buf : buf.subarray(16)).toString('utf8')); }

const PT = { PROPERTY: 6212, INDEXED_GROUP: 6213, NAMED_GROUP: 6214 };
const ALPHA = { IGNORE: 5612, STRAIGHT: 5613, PREMULTIPLIED: 5614 };
const LIGHT = { PARALLEL: 4412, SPOT: 4413, POINT: 4414, AMBIENT: 4415, ENVIRONMENT: 4416 };
const ADVANCED = 'ADBE Calder';

class ImportOptions { constructor(file) { this.file = file; this.sequence = false; this.forceAlphabetical = false; } }

// ---- properties. Values that reach the script are arrays of its own realm (h.mk), so `instanceof Array` holds there.
class Prop {
  constructor(h, layer, matchName, value, o = {}) {
    this._h = h; this._l = layer; this.matchName = matchName; this.name = matchName; this.propertyType = PT.PROPERTY;
    this._v = value; this._keys = []; this._expr = ''; this.canSetExpression = o.canSetExpression !== false; this.dimensionsSeparated = false;
  }
  _guard() { if (this._l && this._l.locked && !this._h.undoing) throw new Error('After Effects error: layer is locked'); }
  _in(v) { return v !== null && typeof v === 'object' && typeof v.length === 'number' ? Array.prototype.slice.call(v) : v; }
  _snap() { const keys = this._keys.map((k) => ({ t: k.t, v: k.v })), v = this._v, e = this._expr; return () => { this._keys = keys; this._v = v; this._expr = e; }; }
  get value() { return Array.isArray(this._v) ? this._h.mk(...this._v) : this._v; }
  get numKeys() { return this._keys.length; }
  get expressionEnabled() { return this._expr !== ''; }
  // After Effects raises an error for setValue on a property that has keys [documented]
  setValue(v) { this._guard(); if (this._keys.length) throw new Error('After Effects error: setValue on a property with keyframes'); const back = this._snap(); this._v = this._in(v); this._h.mutate(back); }
  setValueAtTime(t, v) {
    this._guard(); const back = this._snap(), x = this._in(v), k = this._keys.find((q) => Math.abs(q.t - t) < 1e-6);
    if (k) k.v = x; else { this._keys.push({ t, v: x }); this._keys.sort((a, b) => a.t - b.t); }
    this._v = x; this._h.mutate(back);
  }
  keyTime(i) { if (!this._keys[i - 1]) throw new Error('no key ' + i); return this._keys[i - 1].t; }
  keyValue(i) { if (!this._keys[i - 1]) throw new Error('no key ' + i); const v = this._keys[i - 1].v; return Array.isArray(v) ? this._h.mk(...v) : v; }
  removeKey(i) { this._guard(); if (!this._keys[i - 1]) throw new Error('no key ' + i); const back = this._snap(); this._keys.splice(i - 1, 1); this._h.mutate(back); }
  get expression() { return this._expr; }
  set expression(x) { this._guard(); const back = this._snap(); this._expr = String(x); this._h.mutate(back); }
}
class Group {
  constructor(h, layer, matchName, children = [], type = PT.NAMED_GROUP, make = null) {
    this._h = h; this._l = layer; this.matchName = matchName; this.name = matchName; this.propertyType = type; this._c = children; this._make = make;
  }
  get numProperties() { return this._c.length; }
  property(k) {
    if (typeof k === 'number') { const p = this._c[k - 1]; if (!p) throw new Error('no property ' + k); return p; }
    let p = this._c.find((x) => x.matchName === k);
    if (!p && this._make) { p = this._make(k); if (p) this._c.push(p); }
    return p || null;
  }
  addProperty(matchName) {
    if (this._l && this._l.locked && !this._h.undoing) throw new Error('After Effects error: layer is locked');
    const h = this._h, l = this._l;
    // an effect: its parameters exist when asked for by match name ("<effect>-0001")
    const fx = new Group(h, l, matchName, [], PT.NAMED_GROUP, (k) => (k.indexOf(matchName + '-') === 0 ? new Prop(h, l, k, 0) : null));
    this._c.push(fx); h.mutate(() => { this._c.splice(this._c.indexOf(fx), 1); });
    return fx;
  }
}

class Item {
  constructor(h, name, parent) { this._h = h; this.id = h.nextId++; this.name = name; this.parentFolder = parent; h._prop(this, 'comment', '', false, 'comment'); }
  // remove(): the item leaves the project, with every layer that uses it [as After Effects does]
  remove() {
    const h = this._h, at = h.items.indexOf(this), gone = [];
    if (at < 0) throw new Error('After Effects error: the object is invalid');
    if (h.refuseWrite && !h.undoing && h.refuseWrite(this, 'remove', null)) throw new Error('After Effects error: the item could not be removed');
    for (const it of h.items) {
      if (!(it instanceof CompItem)) continue;
      for (let i = it.layers.length - 1; i >= 0; i--) { if (it.layers[i].source === this) { gone.push([it, i, it.layers[i]]); it.layers.splice(i, 1); } }
    }
    const inside = this instanceof FolderItem ? h.items.filter((x) => x.parentFolder === this) : [];
    for (const x of inside) x.remove();
    h.items.splice(h.items.indexOf(this), 1);
    h.mutate(() => { h.items.splice(Math.min(at, h.items.length), 0, this); for (let i = gone.length - 1; i >= 0; i--) gone[i][0].layers.splice(gone[i][1], 0, gone[i][2]); });
  }
}
// usedIn: the comps that show the item [documented]
Object.defineProperty(Item.prototype, 'usedIn', { get() { const h = this._h; h.usedInReads = (h.usedInReads || 0) + 1; return h.mk(...h.items.filter((x) => x instanceof CompItem && x.layers.some((l) => l.source === this))); } });
class FolderItem extends Item { get numItems() { return this._h.items.filter((x) => x.parentFolder === this).length; } }
class SolidSource { constructor() { this.isStill = true; this.hasAlpha = false; this.alphaMode = ALPHA.IGNORE; } }
class PlaceholderSource { constructor() { this.isStill = true; this.hasAlpha = false; this.alphaMode = ALPHA.IGNORE; } }
class FileSource {
  constructor(h, item, o) {
    this.isStill = !(o.duration > 0); this.hasAlpha = !!o.alpha; this.file = o.file ? { fsName: o.file } : null;
    this.nativeFrameRate = o.nativeFps || o.fps || 0; this.premulColor = [0, 0, 0];
    h._prop(this, 'alphaMode', !o.alpha ? ALPHA.IGNORE : (o.alphaMode === 'premultiplied' ? ALPHA.PREMULTIPLIED : (o.alphaMode === 'ignore' ? ALPHA.IGNORE : ALPHA.STRAIGHT)), false, 'interpretation');
    let conform = 0;
    Object.defineProperty(this, 'conformFrameRate', { enumerable: true, get() { return conform; }, set(x) {
      const old = conform, was = item.frameRate, dur = item.duration; conform = x; item.frameRate = x; item.duration = dur * was / x;
      h.mutateKind('interpretation', () => { conform = old; item.frameRate = was; item.duration = dur; });
    } });
  }
}
class FootageItem extends Item {
  constructor(h, o) {
    super(h, o.name || 'footage', o.parent || h.project.rootFolder);
    this.hasVideo = o.hasVideo !== false && !o.audio; this.hasAudio = !!o.hasAudio || !!o.audio;
    this.width = this.hasVideo ? (o.width || 1920) : 0; this.height = this.hasVideo ? (o.height || 1080) : 0;
    this.duration = o.duration || 0; this.frameRate = o.fps || 0;
    this.isModel = !!o.model; this.footprint = o.footprint || null;
    // a model imports as footage 1920 x 1080, 30 s [measured]
    if (this.isModel) { this.width = 1920; this.height = 1080; this.duration = 30; this.frameRate = 30; }
    this.mainSource = o.kind === 'solid' ? new SolidSource() : o.kind === 'placeholder' ? new PlaceholderSource() : new FileSource(h, this, o);
  }
}
class Layer {
  constructor(h, comp, o) {
    this._h = h; this.id = h.nextId++; this.containingComp = comp;
    this._custom = o.nameFromSource ? '' : (o.name || (o.source ? '' : 'Layer'));
    this.width = o.width === undefined ? (o.source && o.source.width ? o.source.width : comp.width) : o.width;
    this.height = o.height === undefined ? (o.source && o.source.height ? o.source.height : comp.height) : o.height;
    this.nullLayer = !!o.nullLayer; this.adjustmentLayer = !!o.adjustmentLayer; this.threeDLayer = !!o.threeD; this._source = o.source || null;
    this.selected = !!o.selected; this.parent = o.parent || null; this.hasTrackMatte = false; this.trackMatteLayer = null;
    this.collapseTransformation = !!o.collapse; this.rect = o.rect || null; this.guideLayer = !!o.guide; this.isTrackMatte = !!o.isTrackMatte;
    h._prop(this, 'locked', !!o.locked);
    for (const [k, v] of [['enabled', o.enabled !== false], ['solo', !!o.solo], ['inPoint', o.inPoint || 0], ['outPoint', o.outPoint === undefined ? comp.duration : o.outPoint],
      ['startTime', o.startTime || 0], ['stretch', o.stretch === undefined ? 100 : o.stretch]]) h._prop(this, k, v, true);
    h._prop(this, 'comment', o.comment || '', true, 'comment');
    const cw = comp.width, ch = comp.height, P = (n, v) => new Prop(h, this, n, v);
    this._groups = [
      new Group(h, this, 'ADBE Transform Group', [P('ADBE Anchor Point', [this.width / 2, this.height / 2, 0]), P('ADBE Position', [cw / 2, ch / 2, 0]),
        P('ADBE Position_0', cw / 2), P('ADBE Position_1', ch / 2), P('ADBE Position_2', 0), P('ADBE Scale', [100, 100, 100]), P('ADBE Orientation', [0, 0, 0]),
        P('ADBE Rotate X', 0), P('ADBE Rotate Y', 0), P('ADBE Rotate Z', 0), P('ADBE Opacity', 100)]),
      new Group(h, this, 'ADBE Effect Parade', [], PT.INDEXED_GROUP), new Group(h, this, 'ADBE Mask Parade', [], PT.INDEXED_GROUP),
      new Group(h, this, 'ADBE Audio Group', [P('ADBE Audio Levels', [0, 0])]),
    ];
    this._remap = P('ADBE Time Remapping', 0); this._remapOn = false;
    for (const fx of o.effects || []) this._groups[1]._c.push(new Group(h, this, fx, []));
    for (let i = 0; i < (o.masks || 0); i++) this._groups[2]._c.push(new Group(h, this, 'ADBE Mask Atom', []));
    for (const [n, list] of Object.entries(o.keys || {})) { const p = this._groups[0].property(n); p._keys = list.map(([t, v]) => ({ t, v })); p._v = list[0][1]; }
    for (const [n, e] of Object.entries(o.expressions || {})) this._groups[0].property(n)._expr = e;
  }
  get index() { return this.containingComp.layers.indexOf(this) + 1; }
  get matchName() { return MATCH[this.constructor.name] || 'ADBE AV Layer'; }
  // a layer with no name of its own shows its source's name, so a source swap changes it [as After Effects does]
  get name() { return this._custom || (this._source ? this._source.name : ''); }
  set name(x) { this._lock(); const old = this._custom; this._custom = String(x); this._h.mutate(() => { this._custom = old; }); }
  get source() { return this._source; }
  _lock() { if (this.locked && !this._h.undoing) throw new Error('After Effects error: layer is locked'); }
  get numProperties() { return this._groups.length + (this._remapOn ? 1 : 0); }
  property(k) {
    const all = this._remapOn ? this._groups.concat([this._remap]) : this._groups;
    if (typeof k === 'number') { if (!all[k - 1]) throw new Error('no property ' + k); return all[k - 1]; }
    if (k === 'ADBE Time Remapping') return this._remap;
    return all.find((x) => x.matchName === k) || null;
  }
  get timeRemapEnabled() { return this._remapOn; }
  // enabling time remap keys the start and the source end: at the footage duration for footage, one frame earlier for a comp [measured]
  set timeRemapEnabled(x) {
    this._lock(); const was = this._remapOn, back = this._remap._snap(); this._remapOn = !!x;
    if (x && !was) { const s = this._source, d = s instanceof CompItem ? s.duration - 1 / s.frameRate : s.duration; this._remap._keys = [{ t: this.startTime, v: 0 }, { t: this.startTime + d, v: d }]; }
    this._h.mutate(() => { this._remapOn = was; back(); });
  }
  // replaceSource: a source shorter than the layer pulls the out point in [measured]
  replaceSource(item, fix) {
    this._lock();
    const h = this._h, old = this._source, out = this.outPoint;
    if (h.refuseWrite && !h.undoing && h.refuseWrite(this, 'source', item)) throw new Error('After Effects error: the source could not be replaced');
    this._source = item;
    const still = item instanceof FootageItem && item.mainSource.isStill;
    // the clip is After Effects' own, not a write to record; a call made during a (fake) Undo stays inside it
    const wasUndoing = h.undoing;
    h.undoing = true; try { if (!still && item.duration > 0 && this.startTime + item.duration * Math.abs(this.stretch) / 100 < out) this.outPoint = this.startTime + item.duration * Math.abs(this.stretch) / 100; } finally { h.undoing = wasUndoing; }
    const pulled = this.outPoint;
    if (h.hooks.afterReplace) h.hooks.afterReplace(this, item);
    h.mutate(() => { this._source = old; if (this.outPoint === pulled) this.outPoint = out; });
  }
  // moveBefore: right above the other layer in the stack [documented]
  moveBefore(other) {
    const c = this.containingComp, at = c.layers.indexOf(this);
    if (other.containingComp !== c) throw new Error('After Effects error: not a layer of this comp');
    c.layers.splice(at, 1); c.layers.splice(c.layers.indexOf(other), 0, this);
    this._h.mutate(() => { c.layers.splice(c.layers.indexOf(this), 1); c.layers.splice(Math.min(at, c.layers.length), 0, this); });
    // a change of what the person looks at during the move (selection, time) [not measured: lets a test reach the restore that follows]
    if (this._h.hooks.afterMove) this._h.hooks.afterMove(this, other);
  }
  sourceRectAtTime() { const r = this.rect || (this._source && this._source.footprint) || [0, 0, this.width, this.height]; return { left: r[0], top: r[1], width: r[2], height: r[3] }; }
  remove() {
    this._lock();
    const c = this.containingComp, at = c.layers.indexOf(this);
    if (at < 0) throw new Error('After Effects error: the object is invalid');
    c.layers.splice(at, 1); this._h.mutate(() => { c.layers.splice(Math.min(at, c.layers.length), 0, this); });
  }
  _copyTo(comp) {
    const C = this.constructor, x = new C(this._h, comp, { name: this._custom, nameFromSource: !this._custom, source: this._source, width: this.width, height: this.height,
      nullLayer: this.nullLayer, adjustmentLayer: this.adjustmentLayer, threeD: this.threeDLayer, parent: this.parent, collapse: this.collapseTransformation, rect: this.rect,
      locked: this.locked, enabled: this.enabled, solo: this.solo, inPoint: this.inPoint, outPoint: this.outPoint, startTime: this.startTime, stretch: this.stretch, comment: this.comment });
    const a = this._groups[0]._c, b = x._groups[0]._c;
    for (let i = 0; i < a.length; i++) { b[i]._v = Array.isArray(a[i]._v) ? a[i]._v.slice() : a[i]._v; b[i]._keys = a[i]._keys.map((k) => ({ t: k.t, v: k.v })); b[i]._expr = a[i]._expr; }
    if (this.lightType !== undefined) x.lightType = this.lightType;
    return x;
  }
}
class AVLayer extends Layer {}
class CameraLayer extends Layer {}
class LightLayer extends Layer {
  constructor(h, comp, o) {
    super(h, comp, o);
    const P = (n, v) => new Prop(h, this, n, v);
    this._groups.push(new Group(h, this, 'ADBE Light Options Group', [P('ADBE Light Intensity', 100), P('ADBE Light Color', [1, 1, 1]), P('ADBE Casts Shadows', 0), P('ADBE Light Shadow Darkness', 100)]));
    this.lightType = LIGHT.POINT; this._src = null;
  }
  get lightSource() { return this._src; }
  // an environment light takes a layer as its source only in an Advanced 3D comp [measured]
  set lightSource(l) {
    if (this.containingComp.renderer !== ADVANCED) throw new Error('After Effects error: a light source needs the Advanced 3D renderer');
    const old = this._src; this._src = l; this._h.mutate(() => { this._src = old; });
  }
}
class TextLayer extends AVLayer {}
class ShapeLayer extends AVLayer {}
class ThreeDModelLayer extends AVLayer {}
class PlainModelLayer extends AVLayer { get matchName() { return 'ADBE 3D Model Layer'; } }      // a model layer the class test does not see
const MATCH = { CameraLayer: 'ADBE Camera Layer', LightLayer: 'ADBE Light Layer', TextLayer: 'ADBE Text Layer', ShapeLayer: 'ADBE Vector Layer',
  ThreeDModelLayer: 'ADBE 3D Model Layer' };
const LAYER_TYPES = { camera: CameraLayer, light: LightLayer, text: TextLayer, shape: ShapeLayer, model3d: ThreeDModelLayer };

class CompItem extends Item {
  constructor(h, o) {
    super(h, o.name || 'Comp', o.parent || h.project.rootFolder);
    this.width = o.width || 1920; this.height = o.height || 1080; this.pixelAspect = 1; this.frameRate = o.fps || 24; this.duration = o.duration || 5;
    this.displayStartTime = o.displayStartTime || 0; this.time = o.time || 0; this.hasVideo = true; this.hasAudio = false;
    h._prop(this, 'renderer', o.renderer || 'ADBE Advanced 3d', false, 'renderer');      // "ADBE Advanced 3d" is the Classic 3D renderer
    this.workAreaStart = o.workAreaStart || 0; this.workAreaDuration = o.workAreaDuration === undefined ? this.duration : o.workAreaDuration;
    this.bgColor = [0, 0, 0]; this.saved = [];
    const comp = this, layers = [];
    // new layers go on top and become the selection [as After Effects does]
    const put = (l) => {
      const was = layers.filter((x) => x.selected);
      for (const x of was) x.selected = false;
      l.selected = true; layers.unshift(l);
      h.mutate(() => { layers.splice(layers.indexOf(l), 1); for (const x of was) x.selected = true; });
      return l;
    };
    Object.defineProperty(layers, 'add', { value(item) {
      if (!(item instanceof FootageItem || item instanceof CompItem) || h.items.indexOf(item) < 0) throw new Error('After Effects error: not an item of this project');
      // a model placed in a comp that is not on Advanced 3D raises a dialog [measured]: the tools must switch first
      if (item.isModel && comp.renderer !== ADVANCED) throw new Error('TEST: a model was placed in a comp that is not on the Advanced 3D renderer');
      const still = item instanceof FootageItem && item.mainSource.isStill;
      return put(new (item.isModel ? (h.noModelClass ? PlainModelLayer : ThreeDModelLayer) : AVLayer)(h, comp, { source: item, threeD: !!item.isModel, outPoint: still ? comp.duration : Math.min(comp.duration, item.duration) }));
    } });
    Object.defineProperty(layers, 'addLight', { value(name) { return put(new LightLayer(h, comp, { name })); } });
    this.layers = layers;
  }
  get frameDuration() { return 1 / this.frameRate; }
  add(o) {
    const h = this._h; let src = o.source || null;
    if (!src && (o.type === 'solid' || o.type === 'placeholder')) src = h.addFootage({ name: o.name, kind: o.type, width: o.width, height: o.height });
    if (!src && o.type === 'audio') src = h.addFootage({ name: o.name, hasVideo: false, hasAudio: true });
    if (!src && o.type === 'footage') src = h.addFootage({ name: o.name, width: o.width, height: o.height, duration: o.sourceDuration, fps: o.sourceFps });
    const C = LAYER_TYPES[o.type] || AVLayer;
    const l = new C(h, this, Object.assign({}, o, { source: src }));
    this.layers.push(l);
    return l;
  }
  get numLayers() { return this.layers.length; }
  layer(i) { const l = this.layers[i - 1]; if (!l) throw new Error('no layer ' + i); return l; }
  get selectedLayers() { return this._h.mk(...this.layers.filter((l) => l.selected)); }
  duplicate() {
    const h = this._h, c = new CompItem(h, { name: this.name + ' 2', parent: this.parentFolder, width: this.width, height: this.height, fps: this.frameRate, duration: this.duration,
      displayStartTime: this.displayStartTime, renderer: this.renderer, time: this.time, workAreaStart: this.workAreaStart, workAreaDuration: this.workAreaDuration });
    for (const l of this.layers) c.layers.push(l._copyTo(c));
    h.items.push(c); h.mutate(() => { h.items.splice(h.items.indexOf(c), 1); });
    if (h.hooks.afterDuplicate) h.hooks.afterDuplicate(this, c);
    return c;
  }
  // saveFrameToPng is asynchronous in After Effects [measured]: the file appears after the call returns, and a large file
  // exists before it is complete. Here: half the content after the delay, the whole 120 ms later.
  saveFrameToPng(time, file) {
    const h = this._h, anySolo = this.layers.some((l) => l.solo && !(l instanceof CameraLayer || l instanceof LightLayer));
    const visible = this.layers.filter((l) => l.enabled && (!anySolo || l.solo || l instanceof CameraLayer || l instanceof LightLayer)).map((l) => l.id);
    const shown = this.layers.filter((l) => visible.includes(l.id)).map((l) => ({ name: l.name, position: l.property('ADBE Transform Group').property('ADBE Position')._v,
      scale: l.property('ADBE Transform Group').property('ADBE Scale')._v, anchor: l.property('ADBE Transform Group').property('ADBE Anchor Point')._v }));
    const content = JSON.stringify({ comp: this.id, time, visible, shown }) + ' '.repeat(64);
    this.saved.push({ time, path: file.fsName, visible, comp: this.id });
    h.renders.push({ comp: this.id, name: this.name, time, path: file.fsName, visible, shown });
    if (h.frameNever) return;
    h.pending.push({ at: h.now + h.frameDelayMs, path: file.fsName, content: content.slice(0, 20) });
    h.pending.push({ at: h.now + h.frameDelayMs + 120, path: file.fsName, content });
  }
}

// The version of this build, which the bridge takes from the catalog (host/build.py).
const VERSION = CATALOG.version;

module.exports = { FakeHost, AE_COMM, HOST_DIR, signed, SIGNATURES, VERSION };
