"use strict";
// The one file of the panel that names Node and CEP (SPEC 2.4, 5.5, 5.6, 6). It gives the controller its ports: the data
// folder, the credential store, the network, After Effects, the server's one-shot commands. The page (page/view.js) and
// everything under core/ name neither; panel/build.py checks it.
//
// What each port may reach is fixed here, whatever the caller asks:
//   files    names inside <data>/panel/, never a link, never a path with a separator the name rule does not allow;
//   store    one keychain service; the secret goes on standard input, never in an argument list;
//   net      fetch reaches the API host and the identity provider of scenario-api.json only, with no redirect; download
//            reaches the origins of scenario-api.json only, https only, no credential header, one redirect at most and only
//            to the same host;
//   host     one text is ever given to evalScript: the panelCall line of SPEC 2.4, built from two ASCII string literals;
//   tool     the installed interpreter by its absolute path, a fixed argument list, shell false, an allow-listed environment;
//   open     https links to the scenario.com hosts of scenario-api.json only; openPage, the sign-in page the identity
//            provider named: https, no user name or password in it.
// Nothing here listens to a CEP event, a file, a folder or a port (SPEC 5.4, One path).

(function () {
  var SERVICE = "com.scenario.aftereffects";
  var NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
  var WORK_ID = /^[0-9]{13}-[0-9a-f]{8}$/;
  var HASH = /^[0-9a-f]{64}$/;
  var MAX_TEXT = 4 * 1024 * 1024; // one data file
  var MAX_ANSWER = 16 * 1024 * 1024; // one API answer
  var MAX_REFERENCE = 64 * 1024 * 1024; // one encoded reference read back
  var LOG_MAX = 5 * 1024 * 1024;
  var LOG_DAYS = 7;
  var TOOL_TIMEOUT_MS = 60000;
  var TOOL_OUTPUT = 64 * 1024;
  var READ_CALL_MS = 10000;
  // Calls that change the project are never timed out: a call given up on would still run when After Effects is free,
  // and a second one sent meanwhile would place the result twice.
  var READ_CALLS = { ping: 1, target: 1, settings_get: 1, panel_state: 1, find_tag: 1 };

  function fail(type, message) {
    var e = new Error(message);
    e.type = type;
    return e;
  }

  // env: { nodeRequire, cep, window, extensionDir, home (tests), dataRoot (tests) }
  function build(env) {
    var req = env.nodeRequire;
    var fs = req("fs");
    var path = req("path");
    var os = req("os");
    var https = req("https");
    var crypto = req("crypto");
    var childProcess = req("child_process");
    var win = env.window;
    // Node's Buffer, given by the caller in the panel (the page's own name is taken off once the build is done).
    var Buf = env.Buffer || Buffer;
    var windows = os.platform() === "win32";
    var home = env.home || os.homedir();
    var API = req(path.join(env.extensionDir, "shared", "scenario-api.json"));
    var core = req(path.join(env.extensionDir, "core", "index.js"));
    var texts = req(path.join(env.extensionDir, "core", "texts.js"));

    // The folder the bridge calls SCN.root(): Folder.userData + "/Scenario/After Effects".
    var appData = (env.environment && env.environment.APPDATA) || "";
    var root = env.dataRoot || (windows ? path.join(appData, "Scenario", "After Effects") : path.join(home, "Library", "Application Support", "Scenario", "After Effects"));
    var DIR = { panel: path.join(root, "panel"), work: path.join(root, "work"), imports: path.join(root, "imports"), clients: path.join(root, "clients"), app: path.join(root, "app") };
    var apiHost = new URL(API.base_url).host.toLowerCase();
    var issuerHost = new URL(API.oauth.issuer).host.toLowerCase();

    // ---- small file helpers. Every path is made here from a checked name; a link is never followed.

    function lstat(p) {
      try {
        return fs.lstatSync(p);
      } catch (e) {
        return null;
      }
    }

    function isDir(p) {
      var st = lstat(p);
      return !!st && st.isDirectory() && !st.isSymbolicLink();
    }

    function isFile(p) {
      var st = lstat(p);
      return !!st && st.isFile() && !st.isSymbolicLink();
    }

    // A folder of the plugin, made with the owner's rights only. Refuses a link at any step under the data root.
    function ownDir(p) {
      var rel = path.relative(root, p);
      if (rel.indexOf("..") === 0 || path.isAbsolute(rel)) throw fail("Internal", "A folder outside the plugin's data folder.");
      var parts = rel ? rel.split(path.sep) : [];
      var cur = root;
      if (!lstat(cur)) fs.mkdirSync(cur, { recursive: true, mode: 0o700 });
      if (!isDir(cur)) throw fail("Internal", "The plugin's data folder is not a folder.");
      for (var i = 0; i < parts.length; i++) {
        cur = path.join(cur, parts[i]);
        if (!lstat(cur)) fs.mkdirSync(cur, { mode: 0o700 });
        if (!isDir(cur)) throw fail("Internal", "A folder of the plugin is a link or a file.");
      }
      return p;
    }

    // name: "settings.json" or "jobs/<id>.json": one or two checked parts under panel/.
    function dataPath(name) {
      var parts = String(name).split("/");
      if (parts.length < 1 || parts.length > 2) throw fail("Internal", "A data name has one or two parts.");
      for (var i = 0; i < parts.length; i++) if (!NAME.test(parts[i]) || parts[i].indexOf("..") >= 0) throw fail("Internal", "A data name holds a character it may not.");
      return path.join.apply(path, [DIR.panel].concat(parts));
    }

    var NOFOLLOW = fs.constants.O_NOFOLLOW || 0;

    // Writes every byte: fs.writeSync may write fewer than it was given (a full disk), and says how many.
    function writeAll(fd, data) {
      var buf = typeof data === "string" ? Buf.from(data, "utf8") : data;
      var off = 0;
      while (off < buf.length) {
        var n = fs.writeSync(fd, buf, off, buf.length - off);
        if (!(n > 0)) {
          var e = new Error("ENOSPC: nothing more could be written");
          e.code = "ENOSPC";
          throw e;
        }
        off += n;
      }
    }

    function writeNew(p, data, flags) {
      var fd = fs.openSync(p, flags | NOFOLLOW, 0o600);
      try {
        writeAll(fd, data);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }

    var files = {
      readDataText: async function (name) {
        var p = dataPath(name);
        var st = lstat(p);
        if (!st) return null;
        if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_TEXT) throw fail("Internal", "A data file is not a plain file of a size this panel reads.");
        return fs.readFileSync(p, "utf8");
      },
      // Written under <name>.tmp, then renamed over the name: a reader sees the old file or the new one.
      writeDataAtomic: async function (name, text) {
        var p = dataPath(name);
        ownDir(path.dirname(p));
        var st = lstat(p);
        if (st && (!st.isFile() || st.isSymbolicLink())) throw fail("Internal", "A data file is a link or a folder.");
        var tmp = p + ".tmp";
        if (lstat(tmp)) fs.unlinkSync(tmp);
        writeNew(tmp, String(text), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL);
        fs.renameSync(tmp, p);
        return true;
      },
      listData: async function (dir) {
        if (!NAME.test(String(dir))) throw fail("Internal", "A data folder name holds a character it may not.");
        var d = path.join(DIR.panel, dir);
        if (!isDir(d)) return [];
        return fs
          .readdirSync(d)
          .filter(function (n) {
            return NAME.test(n) && isFile(path.join(d, n));
          })
          .map(function (n) {
            return dir + "/" + n;
          });
      },
      ensureDataDir: async function (dir) {
        if (!NAME.test(String(dir))) throw fail("Internal", "A data folder name holds a character it may not.");
        ownDir(path.join(DIR.panel, dir));
        return true;
      },
      removeData: async function (name) {
        var p = dataPath(name);
        if (isFile(p)) fs.unlinkSync(p);
        return true;
      }
    };

    // ---- the log: one file, capped, old lines dropped by age. The controller redacts before it calls.

    function logLine(text) {
      try {
        var dir = ownDir(path.join(DIR.panel, "logs"));
        var file = path.join(dir, "panel.log");
        var st = lstat(file);
        if (st && st.isSymbolicLink()) return;
        if (st && st.size > LOG_MAX) {
          var old = path.join(dir, "panel.log.1");
          if (isFile(old)) fs.unlinkSync(old);
          fs.renameSync(file, old);
        }
        var line = new Date().toISOString() + " " + String(text).replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 600) + "\n";
        writeNew(file, line, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND);
      } catch (e) {
        // a log that cannot be written stops nothing
      }
    }

    function dropOldLogs() {
      try {
        var dir = path.join(DIR.panel, "logs");
        if (!isDir(dir)) return;
        var names = fs.readdirSync(dir);
        for (var i = 0; i < names.length; i++) {
          var p = path.join(dir, names[i]);
          var st = lstat(p);
          if (st && st.isFile() && /^panel\.log(\.1)?$/.test(names[i]) && Date.now() - st.mtimeMs > LOG_DAYS * 86400000) fs.unlinkSync(p);
        }
      } catch (e) {
        // as above
      }
    }

    // ---- running a program: absolute path, fixed arguments, no shell, an environment of our own

    function run(file, args, opts) {
      return new Promise(function (resolve) {
        var child;
        try {
          child = childProcess.execFile(
            file,
            args,
            { shell: false, windowsHide: true, timeout: opts.timeout || 15000, maxBuffer: opts.maxBuffer || TOOL_OUTPUT, cwd: opts.cwd, env: opts.env || { LANG: "en_US.UTF-8" }, encoding: "utf8" },
            function (err, stdout, stderr) {
              resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, out: String(stdout || ""), err: String(stderr || ""), killed: !!(err && err.killed) });
            }
          );
        } catch (e) {
          resolve({ code: -1, out: "", err: "", killed: false });
          return;
        }
        if (opts.input !== undefined && child.stdin) {
          child.stdin.on("error", function () {});
          child.stdin.end(opts.input);
        }
      });
    }

    // ---- the credential store (SPEC 6). The value is one JSON text; it is written as hexadecimal on standard input.

    function hexOf(text) {
      return Buf.from(String(text), "utf8").toString("hex");
    }

    // The keychain prints a password as text when it is printable and as hexadecimal otherwise.
    function valueFrom(out) {
      var s = String(out).replace(/\r?\n$/, "");
      if (s.charAt(0) === "{") return s;
      if (/^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0) return Buf.from(s, "hex").toString("utf8");
      return null;
    }

    // Non-ASCII characters as \uXXXX, so the stored text is printable and comes back as text.
    function ascii(text) {
      return String(text).replace(/[^\x20-\x7e]/g, function (c) {
        return "\\u" + ("0000" + c.charCodeAt(0).toString(16)).slice(-4);
      });
    }

    // The keychain's answer to a look-up: found, absent (exit 44, errSecItemNotFound), or unknown (any other failure,
    // a timeout included). Only "absent" confirms a removal.
    async function macLookup(hash) {
      var r = await run("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", hash, "-w"], {});
      if (r.code === 0) return { state: "found", value: valueFrom(r.out) };
      return { state: r.code === 44 && !r.killed ? "absent" : "unknown", value: null };
    }

    var macStore = {
      kind: "keychain",
      get: async function (hash) {
        if (!HASH.test(hash)) throw fail("Internal", "A store name is a hash.");
        return (await macLookup(hash)).value;
      },
      // The secret is in no argument list: the command is one line on standard input of `security -i`.
      set: async function (hash, value) {
        if (!HASH.test(hash)) throw fail("Internal", "A store name is a hash.");
        var text = ascii(value);
        await run("/usr/bin/security", ["-i"], { input: "add-generic-password -U -s " + SERVICE + " -a " + hash + " -X " + hexOf(text) + "\n" });
        // `security -i` reports a failed command on its error output and still exits 0: the entry is read back.
        if ((await macStore.get(hash)) !== text) throw fail("Internal", "The key could not be saved in the keychain.");
        return true;
      },
      remove: async function (hash) {
        if (!HASH.test(hash)) throw fail("Internal", "A store name is a hash.");
        await run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", hash], {});
        if ((await macLookup(hash)).state !== "absent") throw fail("Internal", "The key could not be removed from the keychain.");
        return true;
      }
    };

    // Windows (written, not run): the user's credential vault through a fixed script; the request is one JSON line on
    // standard input, the value is hexadecimal both ways.
    var WIN_SCRIPT =
      "$ErrorActionPreference='Stop';" +
      "[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime];" +
      "$q=[Console]::In.ReadLine()|ConvertFrom-Json;$v=New-Object Windows.Security.Credentials.PasswordVault;" +
      "function Old{try{$v.Retrieve('" + SERVICE + "',$q.a)}catch{$null}};" +
      "if($q.op -eq 'get'){$c=Old;if($c){$c.RetrievePassword();[Console]::Out.Write($c.Password)}}" +
      "elseif($q.op -eq 'set'){$c=Old;if($c){$v.Remove($c)};$v.Add((New-Object Windows.Security.Credentials.PasswordCredential('" + SERVICE + "',$q.a,$q.x)))}" +
      "elseif($q.op -eq 'remove'){$c=Old;if($c){$v.Remove($c)}}";

    function powershell(request) {
      var exe = path.join((env.environment && env.environment.SYSTEMROOT) || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      return run(exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WIN_SCRIPT], { input: JSON.stringify(request) + "\n", env: { SYSTEMROOT: (env.environment && env.environment.SYSTEMROOT) || "C:\\Windows" } });
    }

    // The vault script prints nothing and exits 0 when there is no entry; a failure exits non-zero.
    async function winLookup(hash) {
      var r = await powershell({ op: "get", a: hash });
      if (r.code !== 0 || r.killed) return { state: "unknown", value: null };
      return r.out ? { state: "found", value: valueFrom(r.out) } : { state: "absent", value: null };
    }

    var winStore = {
      kind: "keychain",
      get: async function (hash) {
        if (!HASH.test(hash)) throw fail("Internal", "A store name is a hash.");
        return (await winLookup(hash)).value;
      },
      set: async function (hash, value) {
        if (!HASH.test(hash)) throw fail("Internal", "A store name is a hash.");
        var text = ascii(value);
        await powershell({ op: "set", a: hash, x: hexOf(text) });
        if ((await winStore.get(hash)) !== text) throw fail("Internal", "The key could not be saved in the credential store.");
        return true;
      },
      remove: async function (hash) {
        if (!HASH.test(hash)) throw fail("Internal", "A store name is a hash.");
        await powershell({ op: "remove", a: hash });
        // A failed removal exits non-zero and is otherwise silent: the entry is read back, as on macOS, and only a
        // read that answers "no entry" confirms it.
        if ((await winLookup(hash)).state !== "absent") throw fail("Internal", "The key could not be removed from the credential store.");
        return true;
      }
    };

    // ---- the network

    function headersOf(res) {
      return {
        get: function (name) {
          var v = res.headers[String(name).toLowerCase()];
          return v === undefined ? null : Array.isArray(v) ? v.join(", ") : String(v);
        }
      };
    }

    // fetch(url, init) for the API host and the identity provider only. A redirect is an error. Resolves
    // { status, headers: {get}, text() }.
    function fetch(url, init) {
      init = init || {};
      return new Promise(function (resolve, reject) {
        var u;
        try {
          u = new URL(String(url));
        } catch (e) {
          reject(fail("Internal", "Not a URL."));
          return;
        }
        var h = u.host.toLowerCase();
        if (u.protocol !== "https:" || (h !== apiHost && h !== issuerHost) || u.username || u.password) {
          reject(fail("Internal", "This panel talks to Scenario's API host and sign-in only."));
          return;
        }
        var body = init.body === undefined || init.body === null ? null : Buf.from(String(init.body), "utf8");
        var headers = {};
        for (var k in init.headers || {}) if (Object.prototype.hasOwnProperty.call(init.headers, k)) headers[k] = String(init.headers[k]);
        if (body) headers["Content-Length"] = String(body.length);
        var done = false;
        // rejectUnauthorized: true on every request, so no environment setting turns the certificate check off
        // (build.py --check fails on a request without it).
        var req2 = https.request({ method: init.method || "GET", hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers: headers, agent: false, rejectUnauthorized: true }, function (res) {
          if (res.statusCode >= 300 && res.statusCode < 400) {
            done = true;
            res.resume();
            reject(fail("Offline", "Scenario answered with a redirect, which this panel does not follow."));
            return;
          }
          var chunks = [];
          var size = 0;
          res.on("data", function (c) {
            size += c.length;
            if (size > MAX_ANSWER) {
              done = true;
              req2.destroy();
              reject(fail("Internal", "Scenario's answer is larger than this panel reads."));
              return;
            }
            chunks.push(c);
          });
          res.on("end", function () {
            if (done) return;
            done = true;
            var text = Buf.concat(chunks).toString("utf8");
            resolve({
              status: res.statusCode,
              headers: headersOf(res),
              text: function () {
                return Promise.resolve(text);
              }
            });
          });
          res.on("error", function () {
            if (done) return;
            done = true;
            reject(fail("Offline", "The connection to Scenario was lost."));
          });
        });
        req2.setTimeout(120000, function () {
          req2.destroy(fail("Offline", "Scenario did not answer in time."));
        });
        req2.on("error", function () {
          if (done) return;
          done = true;
          // the cause is not passed on: a network error text can carry a host name or an address
          reject(fail("Offline", "No connection to Scenario."));
        });
        if (init.signal) {
          if (init.signal.aborted) req2.destroy();
          else
            init.signal.addEventListener("abort", function () {
              req2.destroy();
            });
        }
        if (body) req2.write(body);
        req2.end();
      });
    }

    // download(url, part, opts): the file of a result, streamed to `part` (made here, never over a file). No credential
    // header. opts: { origins, maxBytes, maxRedirects, timeoutMs, headBytes, onHead(bytes) -> false stops }.
    function download(url, part, opts) {
      var origins = (opts.origins || []).map(function (x) {
        return String(x).toLowerCase();
      });
      return new Promise(function (resolve, reject) {
        var settled = false;
        var fd = null;
        var timer = null;
        var current = null;
        function finish(err, value) {
          if (settled) return;
          settled = true;
          if (timer) win.clearTimeout(timer);
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch (e) {
              // closed already
            }
          }
          if (current) current.destroy();
          if (err) reject(err);
          else resolve(value);
        }
        timer = win.setTimeout(function () {
          finish(fail("Offline", "The download did not finish in time."));
        }, opts.timeoutMs || 600000);

        function get(link, hops, firstHost) {
          var u;
          try {
            u = new URL(String(link));
          } catch (e) {
            finish(fail("ResultUnreachable", "The result's address is not a URL."));
            return;
          }
          if (u.protocol !== "https:" || u.username || u.password || origins.indexOf(u.origin.toLowerCase()) < 0 || (firstHost && u.host.toLowerCase() !== firstHost)) {
            finish(fail("ResultUnreachable", "Stored on a host this plugin can't reach."));
            return;
          }
          var req = https.request({ method: "GET", hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers: { Accept: "*/*" }, agent: false, rejectUnauthorized: true }, function (res) {
            // a hop that was closed (a redirect followed) settles nothing
            if (current !== req) return;
            var code = res.statusCode;
            if (code >= 300 && code < 400) {
              // The redirect's own body is not read: its connection is closed before the next hop starts, so
              // nothing keeps arriving outside the download's limits, and its late errors are ignored.
              res.on("error", function () {});
              current = null;
              req.destroy();
              var next = res.headers.location;
              if (!next || hops >= (opts.maxRedirects || 0)) {
                finish(fail("ResultUnreachable", "The result's address redirects more than this plugin follows."));
                return;
              }
              var to;
              try {
                to = new URL(String(next), u).toString();
              } catch (e) {
                finish(fail("ResultUnreachable", "The result's address redirects to something that is not a URL."));
                return;
              }
              get(to, hops + 1, u.host.toLowerCase());
              return;
            }
            if (code === 403 || code === 404 || code === 410) {
              res.resume();
              finish(fail("ResultExpired", "The result is no longer on Scenario."));
              return;
            }
            if (code !== 200) {
              res.resume();
              var e5 = fail("Offline", "The download answered " + code + ".");
              e5.status = code;
              finish(e5);
              return;
            }
            var declared = Number(res.headers["content-length"]);
            if (isFinite(declared) && declared > opts.maxBytes) {
              var big = fail("TooLarge", "The result is larger than this plugin places.");
              big.tooLarge = true;
              finish(big);
              return;
            }
            try {
              fd = fs.openSync(part, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o644);
            } catch (e) {
              finish(fail("Internal", "The result's file could not be made."));
              return;
            }
            var bytes = 0;
            var head = [];
            var headLen = 0;
            var told = false;
            function tell() {
              if (told) return true;
              told = true;
              var all = Buf.concat(head).subarray(0, opts.headBytes || 64);
              var keep = true;
              try {
                keep = !opts.onHead || opts.onHead(new Uint8Array(all)) !== false;
              } catch (e) {
                keep = false;
              }
              return keep;
            }
            res.on("data", function (c) {
              if (settled) return;
              bytes += c.length;
              if (bytes > opts.maxBytes) {
                var over = fail("TooLarge", "The result is larger than this plugin places.");
                over.tooLarge = true;
                finish(over);
                return;
              }
              if (!told) {
                head.push(c);
                headLen += c.length;
                if (headLen >= (opts.headBytes || 64) && !tell()) {
                  finish(fail("KindMismatch", "The first bytes are not those of the kind asked for."));
                  return;
                }
              }
              try {
                writeAll(fd, c);
              } catch (e) {
                finish(fail(e && e.code === "ENOSPC" ? "DiskFull" : "Internal", e && e.code === "ENOSPC" ? "Not enough free space for the result." : "The result could not be written."));
              }
            });
            res.on("end", function () {
              if (settled) return;
              if (!tell()) {
                finish(fail("KindMismatch", "The first bytes are not those of the kind asked for."));
                return;
              }
              if (isFinite(declared) && declared !== bytes) {
                finish(fail("Offline", "The download stopped before its end."));
                return;
              }
              try {
                fs.fsyncSync(fd);
              } catch (e) {
                // the size is checked by the caller's probe
              }
              finish(null, { bytes: bytes, head: new Uint8Array(Buf.concat(head).subarray(0, opts.headBytes || 64)) });
            });
            res.on("error", function () {
              finish(fail("Offline", "The download was interrupted."));
            });
          });
          current = req;
          req.on("error", function () {
            if (current !== req) return;
            finish(fail("Offline", "No connection to Scenario's storage."));
          });
          req.end();
        }
        get(url, 0, null);
      });
    }

    // ---- the folders a result is written in (SPEC 5.5)

    var fsPort = {
      exists: async function (p) {
        return !!lstat(String(p));
      },
      // base must exist and be a real folder (the project's folder), or be the plugin's imports folder, which is made.
      // Each name is made under it; a link at any step is refused.
      makeDirs: async function (base, names) {
        var cur = String(base);
        if (cur === DIR.imports) ownDir(cur);
        if (!path.isAbsolute(cur) || !isDir(cur)) throw fail("Internal", "The folder for the result does not exist or is a link.");
        for (var i = 0; i < (names || []).length; i++) {
          if (!NAME.test(String(names[i])) || String(names[i]).indexOf("..") >= 0) throw fail("Internal", "A folder name holds a character it may not.");
          cur = path.join(cur, names[i]);
          if (!lstat(cur)) fs.mkdirSync(cur);
          if (!isDir(cur)) throw fail("Internal", "A folder for the result is a link or a file.");
        }
        return cur;
      },
      // Never replaces: a hard link fails on a name already taken; where the volume has no hard links, an exclusive copy.
      renameNew: async function (from, to) {
        try {
          fs.linkSync(from, to);
        } catch (e) {
          if (e && e.code === "EEXIST") return false;
          try {
            fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
          } catch (e2) {
            if (e2 && e2.code === "EEXIST") return false;
            throw fail("Internal", "The result could not be given its name.");
          }
        }
        try {
          fs.unlinkSync(from);
        } catch (e3) {
          // the part file has a name no later download reuses
        }
        return true;
      },
      remove: async function (p) {
        if (isFile(String(p))) fs.unlinkSync(String(p));
        return true;
      }
    };

    // ---- the work folder of one reference: work/<13 digits>-<8 hex>/, the name form the bridge's capture accepts. The
    // server names its own folders in work/ the same way (call ids), so the panel marks its folders with a file of its own:
    // only a folder with that mark is ever swept by the panel.
    var WORK_MARK = "scenario-panel-work";

    function workDir(id) {
      if (!WORK_ID.test(String(id))) throw fail("Internal", "Not a work folder of this panel.");
      return path.join(DIR.work, id);
    }

    var work = {
      make: async function () {
        ownDir(DIR.work);
        var id = ("0000000000000" + Date.now()).slice(-13) + "-" + crypto.randomBytes(4).toString("hex");
        var dir = path.join(DIR.work, id);
        fs.mkdirSync(dir, { mode: 0o700 });
        fs.writeFileSync(path.join(dir, WORK_MARK), "", { mode: 0o600, flag: "wx" });
        return { id: id, dir: dir };
      },
      read: async function (id, name) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.png$/.test(String(name))) throw fail("Internal", "Not a file this panel made.");
        var p = path.join(workDir(id), name);
        var st = lstat(p);
        if (!st || !st.isFile() || st.isSymbolicLink() || st.size > MAX_REFERENCE) throw fail("Internal", "The reference file is missing or is not a plain file.");
        return new Uint8Array(fs.readFileSync(p));
      },
      // Files of the folder, then the folder; a folder inside it is left (the panel makes none).
      remove: async function (id) {
        var dir = workDir(id);
        if (!isDir(dir)) return true;
        var names = fs.readdirSync(dir);
        for (var i = 0; i < names.length; i++) {
          var st = lstat(path.join(dir, names[i]));
          if (st && !st.isDirectory()) fs.unlinkSync(path.join(dir, names[i]));
        }
        try {
          fs.rmdirSync(dir);
        } catch (e) {
          // not empty: left for the uninstaller
        }
        return true;
      },
      // At start: the panel's own folders made more than maxAgeMs ago (by the time in their name) are removed. A link,
      // a folder without the panel's mark (the server's) and any other entry of work/ are left as they are.
      sweep: async function (maxAgeMs) {
        if (!isDir(root) || !isDir(DIR.work)) return 0;
        var names = fs.readdirSync(DIR.work);
        var t = Date.now();
        var n = 0;
        for (var i = 0; i < names.length; i++) {
          if (!WORK_ID.test(names[i])) continue;
          var dir = path.join(DIR.work, names[i]);
          if (!isDir(dir) || !isFile(path.join(dir, WORK_MARK))) continue;
          if (!(t - Number(names[i].slice(0, 13)) > maxAgeMs)) continue;
          await work.remove(names[i]);
          n++;
        }
        return n;
      }
    };

    // ---- After Effects (SPEC 2.4): one entry point, two ASCII string literals

    function lit(s) {
      return JSON.stringify(String(s)).replace(/[\u007f-\uffff]/g, function (c) {
        return "\\u" + ("0000" + c.charCodeAt(0).toString(16)).slice(-4);
      });
    }

    var waiting = {};

    function busy() {
      return { ok: false, error: { type: "AfterEffectsBusy", message: "After Effects is busy." } };
    }

    function call(name, args) {
      if (!/^[a-z_]{1,32}$/.test(String(name))) return Promise.reject(fail("Internal", "Not a panel call."));
      // The update that stops price checks is not a read: it is never dropped behind a status update still waiting.
      var read = READ_CALLS[name] === 1 && !(name === "panel_state" && args && args.price_checks_stopped === true);
      // A read still waiting in After Effects is not sent again: the answer to this one is "busy".
      if (read && waiting[name]) return Promise.resolve(busy());
      var script = "$.global.__scenarioAE.panelCall(" + lit(name) + "," + lit(JSON.stringify(args || {})) + ")";
      return new Promise(function (resolve, reject) {
        var timer = null;
        var over = false;
        if (read) {
          waiting[name] = true;
          timer = win.setTimeout(function () {
            over = true;
            resolve(busy());
          }, READ_CALL_MS);
        }
        try {
          env.cep.evalScript(script, function (answer) {
            if (read) {
              waiting[name] = false;
              if (timer) win.clearTimeout(timer);
              if (over) return;
            }
            var out = null;
            try {
              out = JSON.parse(String(answer));
            } catch (e) {
              out = null;
            }
            if (out && typeof out === "object" && typeof out.ok === "boolean") resolve(out);
            else reject(fail("NotConnected", "The Scenario bridge did not answer."));
          });
        } catch (e) {
          if (read) {
            waiting[name] = false;
            if (timer) win.clearTimeout(timer);
          }
          reject(fail("NotConnected", "The Scenario bridge did not answer."));
        }
      });
    }

    // After Effects' "Allow Scripts to Write Files and Access Network" as its preferences file says (written when it
    // quits): true, false, or null when no file is found.
    function prefOnDisk() {
      return new Promise(function (resolve) {
        try {
          var base = windows ? path.join(appData, "Adobe", "After Effects") : path.join(home, "Library", "Preferences", "Adobe", "After Effects");
          var versions = fs
            .readdirSync(base)
            .filter(function (v) {
              return /^[0-9]+\.[0-9]+$/.test(v);
            })
            .sort(function (a, b) {
              return Number(b.split(".")[0]) - Number(a.split(".")[0]) || Number(b.split(".")[1]) - Number(a.split(".")[1]);
            });
          for (var i = 0; i < versions.length; i++) {
            var p = path.join(base, versions[i], "Adobe After Effects " + versions[i] + " Prefs.txt");
            var st = lstat(p);
            if (!st || !st.isFile() || st.size > 8 * 1024 * 1024) continue;
            var m = /"Pref_SCRIPTING_FILE_NETWORK_SECURITY"\s*=\s*"?([0-9])/.exec(fs.readFileSync(p, "utf8"));
            resolve(m ? m[1] === "1" : false);
            return;
          }
        } catch (e) {
          // no preferences folder
        }
        resolve(null);
      });
    }

    // ---- the server's one-shot commands (SPEC 2.3, 2.4)

    function python() {
      return windows ? path.join(DIR.app, "server", ".venv", "Scripts", "python.exe") : path.join(DIR.app, "server", ".venv", "bin", "python");
    }

    function inside(dir, p) {
      var rel = path.relative(dir, String(p));
      return !!rel && rel.indexOf("..") !== 0 && !path.isAbsolute(rel);
    }

    async function tool(args) {
      var exe = python();
      // the interpreter of a virtual environment is a link to the installed Python: its presence is what is checked
      if (!lstat(exe)) throw fail("Internal", "The plugin's server is not installed. Run the installer again.");
      var keep = { HOME: home, LANG: "en_US.UTF-8" };
      if (windows) ["APPDATA", "LOCALAPPDATA", "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR"].forEach(function (k) {
        if (env.environment && env.environment[k]) keep[k] = env.environment[k];
      });
      var r = await run(exe, ["-I", "-m", "scenario_after_effects.tool"].concat(args), { cwd: path.join(DIR.app, "server"), env: keep, timeout: TOOL_TIMEOUT_MS, maxBuffer: TOOL_OUTPUT });
      var out = null;
      try {
        out = JSON.parse(r.out.trim().split("\n").pop());
      } catch (e) {
        out = null;
      }
      if (!out || typeof out !== "object" || typeof out.ok !== "boolean") throw fail(r.killed ? "Timeout" : "Internal", r.killed ? "Reading the file took too long." : "The plugin's server did not answer.");
      if (!out.ok) throw fail(String((out.error && out.error.type) || "Internal").slice(0, 40), texts.plain((out.error && out.error.message) || "The file could not be read."));
      return out;
    }

    var toolPort = {
      // The probe of a file the panel downloaded: under imports/, or under a Scenario folder of a project.
      probe: async function (file) {
        var p = String(file);
        if (!path.isAbsolute(p) || /[\x00-\x1f]/.test(p) || !(inside(DIR.imports, p) || /[\\/]Scenario[\\/](image|video)[\\/][0-9]{8}[\\/][^\\/]+$/.test(p)) || !isFile(p)) throw fail("Internal", "Not a file this panel downloaded.");
        var out = await tool(["probe", p]);
        return out.probe && typeof out.probe === "object" ? out.probe : null;
      },
      // The capture as an 8-bit sRGB PNG. Both paths are inside one work folder of this panel.
      encode: async function (o, src, out) {
        var a = String(src);
        var b = String(out);
        if (!inside(DIR.work, a) || !inside(DIR.work, b) || path.dirname(a) !== path.dirname(b) || !WORK_ID.test(path.basename(path.dirname(a))) || !isFile(a)) throw fail("Internal", "Not a capture of this panel.");
        var args = ["encode", "--bpc", String(o.bpc === 16 || o.bpc === 32 ? o.bpc : 8), "--linear", o.linear ? "1" : "0", "--engine", o.engine === "ocio" ? "ocio" : "adobe", "--working-space", String(o.working_space || "").replace(/[\x00-\x1f]/g, " ").slice(0, 255), "--quantized", o.quantized ? "1" : "0"];
        if (o.max_side) args.push("--max-side", String(Math.max(64, Math.min(16384, Math.floor(Number(o.max_side))))));
        var res = await tool(args.concat([a, b]));
        return { width: Number(res.width), height: Number(res.height), warnings: Array.isArray(res.warnings) ? res.warnings.filter(function (w) { return typeof w === "string"; }) : [] };
      }
    };

    // ---- the clipboard, the browser, the clients the local server saw

    async function copy(text) {
      var r = windows ? await run(path.join((env.environment && env.environment.SYSTEMROOT) || "C:\\Windows", "System32", "clip.exe"), [], { input: String(text) }) : await run("/usr/bin/pbcopy", [], { input: String(text), env: { LANG: "en_US.UTF-8", LC_CTYPE: "UTF-8" } });
      return r.code === 0;
    }

    async function open(url) {
      var u;
      try {
        u = new URL(String(url));
      } catch (e) {
        return false;
      }
      if (u.protocol !== "https:" || u.username || u.password || API.links.hosts.indexOf(u.hostname.toLowerCase()) < 0) return false;
      if (win.cep && win.cep.util && typeof win.cep.util.openURLInDefaultBrowser === "function") {
        win.cep.util.openURLInDefaultBrowser(u.toString());
        return true;
      }
      if (windows) return false;
      return (await run("/usr/bin/open", [u.toString()], {})).code === 0;
    }

    // The sign-in page of a browser sign-in, as the identity provider named it (core/auth/oauth.js checks it is https).
    async function openPage(url) {
      var u;
      try {
        u = new URL(String(url));
      } catch (e) {
        return false;
      }
      if (u.protocol !== "https:" || u.username || u.password) return false;
      if (win.cep && win.cep.util && typeof win.cep.util.openURLInDefaultBrowser === "function") {
        win.cep.util.openURLInDefaultBrowser(u.toString());
        return true;
      }
      if (windows) return false;
      return (await run("/usr/bin/open", [u.toString()], {})).code === 0;
    }

    async function clients() {
      var out = [];
      if (!isDir(DIR.clients)) return out;
      var names = fs.readdirSync(DIR.clients).slice(0, 200);
      for (var i = 0; i < names.length && out.length < 32; i++) {
        if (!/^[A-Za-z0-9 ._-]{1,64}\.json$/.test(names[i])) continue;
        var p = path.join(DIR.clients, names[i]);
        var st = lstat(p);
        if (!st || !st.isFile() || st.isSymbolicLink() || st.size > 4096) continue;
        try {
          var v = JSON.parse(fs.readFileSync(p, "utf8"));
          if (v && typeof v.name === "string" && typeof v.last_call === "number") out.push({ name: v.name, last_call: v.last_call });
        } catch (e) {
          // a file being written, or not ours
        }
      }
      return out;
    }

    function hostName() {
      try {
        var h = JSON.parse(env.cep.getHostEnvironment());
        return "After Effects " + String(h.appVersion || "").replace(/[^0-9.x]/g, "").slice(0, 16);
      } catch (e) {
        return "After Effects";
      }
    }

    dropOldLogs();

    var ports = {
      files: files,
      store: windows ? winStore : macStore,
      net: { fetch: fetch, download: download, AbortController: win.AbortController || null },
      host: { call: call, prefOnDisk: prefOnDisk },
      tool: toolPort,
      work: work,
      fs: fsPort,
      path: { join: path.join, dirname: path.dirname },
      open: open,
      openPage: openPage,
      copy: copy,
      clients: clients,
      random: {
        bytes: function (n) {
          return new Uint8Array(crypto.randomBytes(n));
        }
      },
      now: function () {
        return Date.now();
      },
      timers: {
        setTimeout: function (fn, ms) {
          return win.setTimeout(fn, ms);
        },
        clearTimeout: function (id) {
          return win.clearTimeout(id);
        }
      },
      log: logLine,
      platform: { os: os.type() + " " + os.release() + " " + os.arch(), host: hostName(), appDir: DIR.app, windows: windows },
      importsDir: DIR.imports
    };
    return { ports: ports, create: core.create, dirs: DIR, lit: lit };
  }

  // One line about a failed start: "<step> <file>:<line>: <the error's words>", control characters out, the home folder
  // written "~", 300 characters at most.
  function startDetail(stage, e, homeDir) {
    var text = e && e.message ? String(e.message) : String(e);
    var at = /([A-Za-z0-9_.-]+\.js):([0-9]+):[0-9]+/.exec(e && e.stack ? String(e.stack) : "");
    var line = String(stage) + (at ? " " + at[1] + ":" + at[2] : "") + ": " + text;
    if (homeDir && homeDir.length > 1) line = line.split(homeDir).join("~");
    return line.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 300);
  }

  // ---- in the panel: take Node and CEP once, then take their names off the page (SPEC 5.6: with mixed context any
  // script of the page would have Node; the content security policy and the text-only rule are the barriers, this is a
  // precaution).
  if (typeof window !== "undefined" && typeof window.__adobe_cep__ !== "undefined") {
    var node = typeof cep_node !== "undefined" && cep_node && cep_node.require ? cep_node : null;
    // Called on its owner, as the page would: After Effects' loader reads its own state when it loads a file.
    var nodeRequire = node
      ? function (id) {
          return node.require(id);
        }
      : typeof require === "function"
        ? require
        : null;
    var nodeProcess = node && node.process ? node.process : typeof process !== "undefined" ? process : null;
    var nodeBuffer = node && node.Buffer ? node.Buffer : typeof Buffer !== "undefined" ? Buffer : null;
    var cep = window.__adobe_cep__;
    var environment = {};
    // the allow-list of environment values this file reads: where Windows keeps a user's data. No credential is read.
    ["APPDATA", "LOCALAPPDATA", "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR"].forEach(function (k) {
      if (nodeProcess && nodeProcess.env && typeof nodeProcess.env[k] === "string") environment[k] = nodeProcess.env[k];
    });
    // Taken off the page once the panel's files are loaded, never before: in After Effects 27.0 (CEP 12) Node's loader
    // fails on the first file it loads when these names are already gone (measured live, 2026-11-26).
    var hideNode = function () {
      var names = ["require", "module", "process", "global", "Buffer", "cep_node"];
      for (var i = 0; i < names.length; i++) {
        try {
          window[names[i]] = undefined;
        } catch (e) {
          // not writable here
        }
      }
    };
    // CEP gives the extension's folder as a file URL on some versions and as a path on others.
    var folderOf = function (p) {
      var s = String(p);
      try {
        s = decodeURI(s);
      } catch (e) {
        // kept as given
      }
      if (/^file:\/\/\/[A-Za-z]:/.test(s)) return s.slice(8);
      return s.indexOf("file://") === 0 ? s.slice(7) : s;
    };
    var started = null;
    window.scenarioPanel = {
      // Resolves to the controller once it has read its files and asked After Effects once.
      start: function () {
        if (started) return started;
        started = new Promise(function (resolve, reject) {
          if (!nodeRequire) {
            reject(new Error("This panel needs Node, which this version of After Effects did not give it. Run the installer again."));
            return;
          }
          var made;
          var stage = "folder";
          try {
            var dir = folderOf(cep.getSystemPath("extension"));
            stage = "build";
            made = build({ nodeRequire: nodeRequire, cep: cep, window: window, extensionDir: dir, environment: environment, Buffer: nodeBuffer });
            hideNode();
          } catch (e) {
            hideNode();
            // Shown in place of the whole panel, where there is no Settings screen: no pointer to it.
            var err = new Error("The Scenario panel could not start. Run the installer again.");
            // A second line for whoever reports the problem: the step, the place and the error's own words, with the
            // home folder written "~". Nothing was read from the keychain or the network before this point.
            var homeDir = "";
            try {
              homeDir = String(nodeRequire("os").homedir());
            } catch (x) {
              // the detail then keeps the path as it is
            }
            err.detail = startDetail(stage, e, homeDir);
            reject(err);
            return;
          }
          var controller = made.create(made.ports);
          controller.start().then(
            function () {
              resolve(controller);
            },
            function () {
              reject(new Error("The Scenario panel could not read its files. Run the installer again."));
            }
          );
        });
        return started;
      }
    };
  }

  if (typeof module === "object" && module && module.exports) module.exports = { build: build, startDetail: startDetail };
})();
