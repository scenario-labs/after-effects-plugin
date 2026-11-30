"use strict";
// The panel's page (SPEC 5.1 to 5.7). It renders controller.view() and calls
// the controller's actions. Its own state is limited to which screen is open,
// whether the model list is open, what is typed in the sign-in fields, and
// short-lived button states (a second click armed for 5 s, a candidate picked
// in a list).
//
// Rules this file keeps:
// - Every outside string reaches the page through textContent or an attribute
//   value, never as markup.
// - Money: controller.generate() and controller.confirm() are called from two
//   click handlers only, the Generate button's and the confirmation card's.
//   A disabled button calls nothing.
// - The nodes are built once. A change from the controller updates them in
//   place; the prompt, key and secret fields are never rebuilt.
// - The page cancels its own navigation: no link, no window.open, no file
//   dropped on the panel.

var REFRESH_MS = 1000;
var ARM_MS = 5000;

function mount(doc, win, controller) {
  var T = controller.texts;
  var screen = "main"; // main | jobs | settings | clients | about
  var modelListOpen = false;
  var diagnosticsShown = false;
  var stopped = false;
  var wasConfirming = false; // the cost question was open at the last render
  var armed = {}; // job id -> timer, for Mark not sent
  var chosen = {}; // job id -> picked candidate job_id
  var signOutArmed = null;
  var thumbVersion = null;
  var thumbUrl = null;

  // ---- small builders

  function el(tag, attrs, text) {
    var n = doc.createElement(tag);
    if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function show(node, on) {
    node.hidden = !on;
  }

  function setText(node, text) {
    var t = text === null || text === undefined ? "" : String(text);
    if (node.textContent !== t) node.textContent = t;
  }

  // True when data differs from what the node was last built from.
  function changedSig(node, data) {
    var s = JSON.stringify(data);
    if (node.__sig === s) return false;
    node.__sig = s;
    return true;
  }

  function button(label, ui, onClick, extra) {
    var b = el("button", { type: "button", "data-ui": ui }, label);
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) b.setAttribute(k, extra[k]);
    b.addEventListener("click", function (ev) {
      if (b.disabled) return;
      onClick(ev);
    });
    return b;
  }

  function linkButton(label, name) {
    return button(label, "open-" + name, function () {
      controller.open(name);
    }, { "class": "linkish" });
  }

  var noticeTimer = null;
  function copy(what) {
    Promise.resolve(controller.copy(what)).then(function (ok) {
      if (!ok || stopped) return;
      setText(notice, T.copied);
      if (noticeTimer) win.clearTimeout(noticeTimer);
      noticeTimer = win.setTimeout(function () {
        noticeTimer = null;
        setText(notice, "");
      }, 3000);
    }, function () {});
  }

  function checkbox(ui, label, onChange) {
    var id = "cb-" + ui;
    var box = el("input", { type: "checkbox", id: id, "data-ui": ui });
    box.addEventListener("change", function () {
      if (box.disabled) return;
      onChange(!!box.checked);
    });
    var lab = el("label", { "for": id }, label);
    return { row: add(el("div", { "class": "check" }), box, lab), box: box, label: lab };
  }

  function go(name) {
    screen = name;
    // Opening Jobs is seeing it: failed rows up to now stop counting in the header.
    if (name === "jobs" && typeof controller.jobsSeen === "function") controller.jobsSeen();
    render();
  }

  // ---- the page's own navigation is cancelled

  try {
    win.open = function () {
      return null;
    };
  } catch (e) {
    // a read-only window.open stays; links are buttons anyway
  }
  function isLink(node) {
    for (var n = node; n && n !== doc; n = n.parentNode) if (n.tagName && String(n.tagName).toUpperCase() === "A") return true;
    return false;
  }
  doc.addEventListener("click", function (ev) {
    if (isLink(ev.target)) ev.preventDefault();
  });
  ["dragenter", "dragover", "drop"].forEach(function (type) {
    doc.addEventListener(type, function (ev) {
      ev.preventDefault();
    });
  });

  // ---- header

  var root = el("div", { "class": "panel" });
  var header = el("header", { "class": "bar" });
  var dot = el("span", { "class": "dot", "aria-hidden": "true" });
  var titleBtn = button("", "home", function () {
    go("main");
  }, { "class": "title" });
  var agentsBadge = el("span", { "class": "badge" }, T.agents_can_edit);
  var jobsBtn = button("", "jobs", function () {
    go(screen === "jobs" ? "main" : "jobs");
  }, { "class": "tool" });
  var jobsLabel = el("span", null, T.jobs);
  var jobsCount = el("span", { "class": "count" });
  add(jobsBtn, jobsLabel, jobsCount);
  var settingsBtn = button(T.settings, "settings", function () {
    go(screen === "settings" ? "main" : "settings");
  }, { "class": "tool" });
  add(header, dot, titleBtn, agentsBadge, el("span", { "class": "grow" }), jobsBtn, settingsBtn);

  var notice = el("p", { "class": "notice", "aria-live": "polite", "data-ui": "notice" });

  // ---- main screen

  var mainScreen = el("section", { "class": "screen", "data-ui": "screen-main" });
  var linkCard = el("div", { "class": "card warn", "data-ui": "link-text", role: "status" });

  // Connect your Scenario account (SPEC 5.1, 5.2)
  var signin = el("div", { "class": "card", "data-ui": "signin" });
  var keyInput = el("input", { type: "text", id: "api-key", "data-ui": "api-key", autocomplete: "off", spellcheck: "false", autocapitalize: "off", autocorrect: "off" });
  var secretInput = el("input", { type: "password", id: "api-secret", "data-ui": "api-secret", autocomplete: "off", spellcheck: "false", autocapitalize: "off", autocorrect: "off" });
  var signinStatus = el("p", { "class": "status", "aria-live": "polite", "data-ui": "signin-status" });
  var saveBtn = button(T.save_and_test, "save-and-test", function () {
    var k = keyInput.value;
    var s = secretInput.value;
    Promise.resolve(controller.saveAndTest(k, s)).then(function (out) {
      if (out && out.ok) {
        keyInput.value = "";
        secretInput.value = "";
      }
    }, function () {});
  }, { "class": "primary" });

  // A paste of key:secret or two lines into either field fills both.
  function fillBoth(text) {
    var pair = controller.splitPaste(text);
    if (!pair) return false;
    keyInput.value = pair.key;
    secretInput.value = pair.secret;
    return true;
  }
  [keyInput, secretInput].forEach(function (field) {
    field.addEventListener("paste", function (ev) {
      var data = ev.clipboardData && typeof ev.clipboardData.getData === "function" ? ev.clipboardData.getData("text") : null;
      if (typeof data === "string" && fillBoth(data)) ev.preventDefault();
    });
    field.addEventListener("input", function () {
      fillBoth(field.value);
    });
  });

  var browserBtn = button(T.sign_in_browser, "sign-in-browser", function () {
    controller.signInWithBrowser();
  }, { "class": "primary" });

  add(
    signin,
    el("h2", null, T.connect_title),
    el("p", { "class": "small" }, T.generative),
    el("p", null, T.connect_lead),
    el("p", null, T.browser_lead),
    browserBtn,
    el("h3", null, T.or_key),
    add(el("div", { "class": "field" }), el("label", { "for": "api-key" }, T.api_key), keyInput),
    add(el("div", { "class": "field" }), el("label", { "for": "api-secret" }, T.api_secret), secretInput),
    saveBtn,
    signinStatus,
    linkButton(T.create_key, "create_key"),
    el("p", { "class": "small" }, T.create_key_note),
    button(T.admin_request, "copy-admin-request", function () {
      copy("admin_request");
    }, { "class": "linkish" }),
    linkButton(T.create_account, "create_account"),
    linkButton(T.see_plans, "plans"),
    el("p", { "class": "small" }, T.agent_only),
    button(T.open_settings, "open-settings", function () {
      go("settings");
    })
  );

  // The work area (SPEC 5.3)
  var work = el("div", { "class": "card", "data-ui": "work" });
  var targetLine = el("p", { "class": "target", "data-ui": "target-line" });
  var subLine = el("p", { "class": "small", "data-ui": "sub-line" });
  var modesBox = el("div", { "class": "modes", role: "radiogroup", "data-ui": "modes" });
  var modeLine = el("p", { "class": "small", "data-ui": "mode-line" });
  var notesBox = el("div", { "class": "notes", "data-ui": "notes" });
  var promptInput = el("textarea", { id: "prompt", rows: "4", "data-ui": "prompt", spellcheck: "true", placeholder: T.prompt_example });
  promptInput.addEventListener("input", function () {
    controller.setPrompt(promptInput.value);
  });
  var kindBox = el("div", { "class": "kinds", "data-ui": "kinds" });
  var modelBtn = button("", "model-button", function () {
    modelListOpen = !modelListOpen;
    if (modelListOpen) controller.priceRows();
    render();
  }, { "aria-expanded": "false", "aria-controls": "model-list", "class": "select" });
  var modelList = el("div", { id: "model-list", "class": "model-list", "data-ui": "model-list" });
  var refBox = el("div", { "class": "reference", "data-ui": "reference-box" });
  var refCheck = checkbox("reference", "", function (on) {
    controller.setReference(on);
  });
  var thumb = el("img", { "class": "thumb", "data-ui": "thumb", alt: "" });
  var thumbSize = el("span", { "class": "small", "data-ui": "thumb-size" });
  var refCaption = el("p", { "class": "small", "data-ui": "reference-caption" });
  var refWarnings = el("div", { "class": "notes", "data-ui": "reference-warnings" });
  var refError = el("p", { "class": "error", "data-ui": "reference-error" });
  add(refBox, refCheck.row, add(el("div", { "class": "thumb-row" }), thumb, thumbSize), refCaption, refWarnings, refError);

  var generateBtn = button("", "generate", function () {
    controller.generate();
  }, { "class": "primary wide" });
  var under = el("div", { "class": "under", "aria-live": "polite", "data-ui": "under" });
  var priceError = el("div", { "class": "price-error", "data-ui": "price-error" });
  var priceErrorText = el("p", { "class": "error" });
  var retryBtn = button(T.retry, "retry", function () {
    controller.retryPrice();
  });
  // A refused key: Retry cannot succeed, the way out is in Settings.
  var priceSettingsBtn = button(T.open_settings, "price-error-settings", function () {
    go("settings");
  });
  add(priceError, priceErrorText, retryBtn, priceSettingsBtn);

  var confirmCard = el("div", { "class": "card confirm", role: "alertdialog", "aria-labelledby": "confirm-text", "data-ui": "confirm-card" });
  var confirmText = el("p", { id: "confirm-text" });
  var cancelBtn = button(T.cancel, "confirm-cancel", function () {
    controller.cancelConfirm();
  });
  var confirmBtn = button("", "confirm", function () {
    controller.confirm();
  }, { "class": "primary" });
  add(confirmCard, confirmText, add(el("div", { "class": "row" }), cancelBtn, confirmBtn));

  var lastBox = el("div", { "class": "last", "data-ui": "last" });
  var lastLine = el("p", { "class": "small" });
  var undoLine = el("p", { "class": "small" });
  var undoNote = el("p", { "class": "small warn-text", "data-ui": "undo-note" });
  var lastLines = el("div", { "class": "notes", "data-ui": "last-lines" });
  add(lastBox, lastLine, undoLine, undoNote, lastLines);

  add(
    work,
    targetLine,
    subLine,
    modesBox,
    modeLine,
    notesBox,
    add(el("div", { "class": "field" }), el("label", { "for": "prompt" }, T.prompt), promptInput),
    add(el("div", { "class": "row" }), kindBox, modelBtn),
    modelList,
    refBox,
    generateBtn,
    under,
    priceError,
    confirmCard,
    lastBox
  );
  // Sign in with Scenario: the code while the browser page is open, then the project to use.
  var browserCard = el("div", { "class": "card", "data-ui": "browser-signin" });
  var browserTitle = el("h2", null, T.sign_in_browser);
  var browserLine = el("p", { "class": "status", "aria-live": "polite", "data-ui": "browser-line" });
  // A choice that could not be saved: the list stays, with what went wrong.
  var browserError = el("p", { "class": "status warn-text", "aria-live": "polite", "data-ui": "browser-error" });
  var codeValue = el("p", { "class": "code", "data-ui": "browser-code" });
  var codeBox = add(
    el("div", { "data-ui": "browser-code-box" }),
    el("p", { "class": "small" }, T.browser_code_label),
    codeValue,
    add(
      el("div", { "class": "row" }),
      button(T.open_page_again, "open-sign-in-page", function () {
        controller.openSignInPage();
      }),
      button(T.copy_code, "copy-sign-in-code", function () {
        Promise.resolve(controller.copySignInCode()).then(function (ok) {
          if (ok && !stopped) setText(notice, T.copied);
        }, function () {});
      })
    )
  );
  var chooser = el("div", { "class": "chooser", "data-ui": "browser-chooser" });
  var browserCancel = button(T.cancel, "cancel-sign-in", function () {
    controller.cancelBrowser();
  });
  add(browserCard, browserTitle, browserLine, browserError, codeBox, chooser, browserCancel);

  function renderChooser(b) {
    if (!changedSig(chooser, { teams: b.teams, saving: b.saving })) {
      return;
    }
    clear(chooser);
    var teams = b.teams || [];
    for (var i = 0; i < teams.length; i++) {
      var t = teams[i];
      add(chooser, el("h3", null, t.name));
      if (t.none) add(chooser, el("p", { "class": "small" }, t.none));
      for (var j = 0; j < t.projects.length; j++) {
        (function (p) {
          var b2 = button(p.name, "choose-project", function () {
            controller.chooseProject(p.id);
          }, { "data-project": p.id, "class": p.current ? "choice current" : "choice" });
          b2.disabled = !!b.saving;
          add(chooser, b2);
        })(t.projects[j]);
      }
    }
  }

  function renderBrowser(b) {
    setText(browserTitle, b.phase === "choose" ? T.browser_choose_title : T.sign_in_browser);
    setText(browserLine, b.line || "");
    setText(browserError, b.error || "");
    show(browserError, !!b.error);
    show(codeBox, b.phase === "code" && !!b.code);
    setText(codeValue, b.code || "");
    show(chooser, b.phase === "choose");
    if (b.phase === "choose") renderChooser(b);
    else if (chooser.firstChild) {
      clear(chooser);
      chooser.__sig = null;
    }
    browserCancel.disabled = !b.can_cancel;
  }

  add(mainScreen, linkCard, browserCard, signin, work);

  // ---- jobs screen

  var jobsScreen = el("section", { "class": "screen", "data-ui": "screen-jobs" });
  var jobsEmpty = el("p", { "class": "small" }, T.jobs_empty);
  var jobsList = el("div", { "class": "jobs", "data-ui": "jobs-list" });
  var jobNodes = {}; // id -> node
  add(jobsScreen, el("h2", null, T.jobs), jobsEmpty, jobsList);

  // ---- settings screen (SPEC 5.1)

  var settingsScreen = el("section", { "class": "screen", "data-ui": "screen-settings" });

  var accountBox = el("div", { "class": "group" });
  var storedLine = el("p", { "class": "small", "data-ui": "stored" });
  var accountStatus = el("p", { "class": "status", "aria-live": "polite", "data-ui": "account-status" });
  var signedOutLine = el("p", { "class": "small", "data-ui": "signed-out" }, T.state.not_signed_in);
  var testBtn = button(T.test_connection, "test-connection", function () {
    controller.testConnection();
  });
  var signOutBtn = button(T.sign_out, "sign-out", function () {
    if (!signOutArmed) {
      setText(signOutBtn, signOutBtn.getAttribute("data-kind") === "browser" ? T.sign_out_browser_confirm : T.sign_out_confirm);
      signOutArmed = win.setTimeout(function () {
        signOutArmed = null;
        setText(signOutBtn, T.sign_out);
      }, ARM_MS);
      return;
    }
    win.clearTimeout(signOutArmed);
    signOutArmed = null;
    setText(signOutBtn, T.sign_out);
    controller.signOut();
  });
  var signOutNote = el("p", { "class": "small", "data-ui": "sign-out-note" }, T.sign_out_note);
  var signOutJobs = el("p", { "class": "small", "data-ui": "sign-out-jobs" }, T.sign_out_jobs);
  // A browser sign-in: its project, who signed in, and the way to another project.
  var projectLine = el("p", { "data-ui": "account-project" });
  var signedInAs = el("p", { "class": "small", "data-ui": "account-email" });
  // The list opens on the main screen once it is read; a read that fails stays here, where its words show.
  var chooseAnotherBtn = button(T.choose_another, "choose-another-project", function () {
    Promise.resolve(controller.chooseAnotherProject()).then(function (out) {
      if (out && out.ok && !stopped) go("main");
    }, function () {});
  });
  var signedInBox = add(el("div", { "data-ui": "account-signed-in" }), projectLine, signedInAs, storedLine, add(el("div", { "class": "row" }), testBtn, chooseAnotherBtn, signOutBtn), signOutNote, signOutJobs);
  add(accountBox, el("h3", null, T.account), signedInBox, signedOutLine, accountStatus);

  var agentBox = el("div", { "class": "group" });
  var sw1 = checkbox("agents_may_modify", T.switch_modify, function (on) {
    controller.setBridge("agents_may_modify", on);
  });
  var sw2 = checkbox("agents_may_switch_renderer", T.switch_renderer, function (on) {
    controller.setBridge("agents_may_switch_renderer", on);
  });
  var switchUnavailable = el("p", { "class": "small warn-text", "data-ui": "switch-unavailable" }, T.switch_unavailable);
  add(
    agentBox,
    el("h3", null, T.connect_agent),
    el("p", { "class": "small" }, T.agent_lead),
    button(T.connect_client, "open-clients", function () {
      go("clients");
    }),
    sw1.row,
    sw2.row,
    el("p", { "class": "small" }, T.switch_note),
    switchUnavailable
  );

  var spendBox = el("div", { "class": "group" });
  var confirmInput = el("input", { type: "number", id: "confirm-above", min: "0", max: "1000000", step: "any", "data-ui": "confirm-above", inputmode: "decimal" });
  confirmInput.addEventListener("change", function () {
    controller.setConfirmAbove(confirmInput.value);
  });
  add(
    spendBox,
    el("h3", null, T.spending),
    add(el("div", { "class": "field inline" }), el("label", { "for": "confirm-above" }, T.confirm_above), confirmInput, el("span", null, T.cu)),
    el("p", { "class": "small" }, T.confirm_note_1),
    el("p", { "class": "small" }, T.confirm_note_2)
  );

  var leaveBox = el("div", { "class": "group" });
  var leavePrompts = checkbox("leave_prompts", T.leave_prompts, function (on) {
    controller.setBridge("leave_prompts", on);
  });
  var leavePrices = checkbox("leave_prices", T.leave_prices, function (on) {
    controller.setBridge("leave_prices", on);
  });
  add(leaveBox, leavePrompts.row, leavePrices.row);

  var linkRow = el("div", { "class": "group link-row", "data-ui": "link-row" });
  var linkDot = el("span", { "class": "dot", "aria-hidden": "true" });
  var linkVersion = el("span", { "data-ui": "link-version" });
  var prefDot = el("span", { "class": "dot", "aria-hidden": "true" });
  var prefState = el("span", { "data-ui": "pref-state" });
  var prefAsOf = el("span", { "class": "small" }, T.pref_as_of);
  add(linkRow, add(el("p"), el("span", null, T.link_row + " "), linkDot, linkVersion), add(el("p"), el("span", null, T.pref_row + " "), prefDot, prefState, prefAsOf));

  var diagBox = el("div", { "class": "group" });
  var diagText = el("textarea", { readonly: "readonly", rows: "8", "aria-label": T.copy_diagnostics, "data-ui": "diagnostics", spellcheck: "false" });
  diagText.readOnly = true;
  var diagBtn = button(T.copy_diagnostics, "copy-diagnostics", function () {
    // The first click shows the text; the next one copies it.
    if (!diagnosticsShown) {
      diagnosticsShown = true;
      diagText.value = String(controller.diagnostics());
      render();
      return;
    }
    copy("diagnostics");
  });
  add(diagBox, diagText, add(el("div", { "class": "row" }), diagBtn, button(T.about, "open-about", function () {
    go("about");
  })));

  add(settingsScreen, el("h2", null, T.settings), accountBox, agentBox, spendBox, leaveBox, linkRow, diagBox);

  // ---- connect a client (SPEC 5.7)

  var clientsScreen = el("section", { "class": "screen", "data-ui": "screen-clients" });
  var clientsBody = el("div", { "data-ui": "clients" });
  add(clientsScreen, el("h2", null, T.connect_client), clientsBody);

  function buildClients(c) {
    clear(clientsBody);
    add(clientsBody, el("p", { "class": "small" }, c.last.status), c.last.from ? el("p", { "class": "small" }, c.last.from) : null, el("p", { "class": "small" }, c.note));
    c.clients.forEach(function (cl) {
      var box = add(el("div", { "class": "group client" }), el("h3", null, cl.name), el("p", { "class": "small" }, cl.status), cl.last ? el("p", { "class": "small" }, cl.last) : null, cl.note ? el("p", { "class": "small" }, cl.note) : null);
      cl.entries.forEach(function (en) {
        var row = el("div", { "class": "row wrap" });
        en.copies.forEach(function (cp) {
          var what = cp.what;
          row.appendChild(button(cp.label, "copy", function () {
            copy(what);
          }, { "aria-label": cp.label + ": " + en.title }));
        });
        add(box, el("p", { "class": "entry" }, en.title), en.note ? el("p", { "class": "small" }, en.note) : null, row);
      });
      clientsBody.appendChild(box);
    });
    var skills = c.skills;
    clientsBody.appendChild(button(skills.label, "copy-skills", function () {
      copy(skills.what);
    }));
  }

  // ---- about (SPEC 5.2)

  var aboutScreen = el("section", { "class": "screen", "data-ui": "screen-about" });
  var aboutVersion = el("p", { "data-ui": "about-version" });
  add(
    aboutScreen,
    el("h2", null, T.about),
    aboutVersion,
    el("p", null, T.generative),
    el("p", { "class": "small" }, T.licence),
    el("p", { "class": "small", "data-ui": "privacy-file" }, T.privacy_file),
    linkButton(T.privacy_policy, "privacy_policy"),
    linkButton(T.terms, "terms"),
    linkButton(T.get_help, "get_help"),
    linkButton(T.report, "report_problem")
  );

  add(root, header, notice, mainScreen, jobsScreen, settingsScreen, clientsScreen, aboutScreen);
  doc.body.appendChild(root);

  // ---- rendering

  function renderModes(v) {
    var modes = v.target.modes || [];
    if (!changedSig(modesBox, modes)) return;
    clear(modesBox);
    modes.forEach(function (m) {
      var id = "mode-" + m.id;
      var r = el("input", { type: "radio", name: "mode", id: id, value: m.id, "data-ui": "mode-" + m.id });
      r.checked = !!m.selected;
      r.addEventListener("change", function () {
        if (r.checked && !r.disabled) controller.setMode(m.id);
      });
      modesBox.appendChild(add(el("span", { "class": "radio" }), r, el("label", { "for": id }, m.label)));
    });
  }

  function renderLines(box, lines, cls) {
    lines = lines || [];
    if (!changedSig(box, lines)) return;
    clear(box);
    lines.forEach(function (t) {
      box.appendChild(el("p", { "class": cls || "small" }, t));
    });
  }

  function renderKinds(v, off) {
    if (changedSig(kindBox, v.form.kinds)) {
      clear(kindBox);
      v.form.kinds.forEach(function (k) {
        kindBox.appendChild(button(k.label, "kind-" + k.id, function () {
          controller.setKind(k.id);
        }, { "aria-pressed": k.selected ? "true" : "false", "class": "seg" }));
      });
    }
    for (var i = 0; i < kindBox.children.length; i++) kindBox.children[i].disabled = off;
  }

  function renderModels(v, off) {
    var list = v.form.models || [];
    var sel = null;
    for (var i = 0; i < list.length; i++) if (list[i].selected) sel = list[i];
    setText(modelBtn, sel ? sel.name : "");
    modelBtn.setAttribute("aria-expanded", modelListOpen ? "true" : "false");
    modelBtn.disabled = off;
    show(modelList, modelListOpen && !off);
    if (!changedSig(modelList, list)) return;
    // a model row that has the focus gets it back once the list is rebuilt (a price came in)
    var focused = doc.activeElement && doc.activeElement.parentNode === modelList ? doc.activeElement.getAttribute("data-ui") : null;
    clear(modelList);
    list.forEach(function (m) {
      var b = button("", "model-" + m.id, function () {
        modelListOpen = false;
        controller.setModel(m.id);
        render();
      }, { "aria-pressed": m.selected ? "true" : "false", "class": "model-row" });
      add(
        b,
        add(el("span", { "class": "model-head" }), el("span", { "class": "model-name" }, m.name), m.recommended ? el("span", { "class": "badge" }, T.recommended) : null, el("span", { "class": "price" }, m.price)),
        el("span", { "class": "small" }, m.blurb),
        m.price_note ? el("span", { "class": "small", "data-ui": "price-note" }, m.price_note) : null
      );
      modelList.appendChild(b);
      if (focused && focused === "model-" + m.id) b.focus();
    });
  }

  function renderReference(v, off) {
    var r = v.form.reference;
    show(refBox, !!r);
    if (!r) {
      dropThumb();
      return;
    }
    setText(refCheck.label, r.label);
    refCheck.box.checked = !!r.ticked;
    refCheck.box.disabled = off;
    // The thumbnail is remade only when the reference's version changes.
    if (r.version !== thumbVersion) {
      thumbVersion = r.version;
      revokeThumb();
      var bytes = r.ticked ? controller.referenceBytes() : null;
      if (bytes) {
        thumbUrl = win.URL.createObjectURL(new win.Blob([bytes], { type: "image/png" }));
        thumb.src = thumbUrl;
      }
    }
    var has = !!thumbUrl && !!r.ticked;
    show(thumb, has);
    thumb.setAttribute("alt", r.label);
    setText(thumbSize, has && r.width && r.height ? r.width + "x" + r.height : "");
    setText(refCaption, r.ticked ? r.caption : "");
    show(refCaption, !!(r.ticked && r.caption));
    renderLines(refWarnings, r.ticked ? r.warnings : []);
    setText(refError, r.error || "");
    show(refError, !!r.error);
  }

  function revokeThumb() {
    if (thumbUrl) {
      try {
        win.URL.revokeObjectURL(thumbUrl);
      } catch (e) {
        // nothing to free
      }
    }
    thumbUrl = null;
    thumb.removeAttribute("src");
  }

  function dropThumb() {
    if (thumbUrl) revokeThumb();
    thumbVersion = null;
  }

  function renderMain(v) {
    var linkOff = !!v.link.text;
    setText(linkCard, v.link.text || "");
    show(linkCard, linkOff);
    var b = v.account.browser || null;
    show(browserCard, !!b);
    if (b) renderBrowser(b);
    show(signin, !v.account.signed_in && !b);
    setText(signinStatus, v.account.testing || (v.account.outcome ? v.account.outcome.text : ""));
    saveBtn.disabled = !!v.account.testing;
    browserBtn.disabled = !!v.account.testing;
    show(work, !!v.account.signed_in && !b);
    if (!v.account.signed_in || b) {
      dropThumb();
      return;
    }
    var off = linkOff;
    setText(targetLine, v.target.line);
    setText(subLine, v.target.sub_line || "");
    show(subLine, !!v.target.sub_line);
    renderModes(v);
    var radios = modesBox.querySelectorAll("input");
    for (var i = 0; i < radios.length; i++) radios[i].disabled = off;
    setText(modeLine, v.target.mode_line || "");
    show(modeLine, !!v.target.mode_line);
    renderLines(notesBox, v.target.notes, "small warn-text");
    // The prompt keeps what the person is typing: its value is written only
    // when it differs and the field does not have the focus.
    if (doc.activeElement !== promptInput && promptInput.value !== v.form.prompt) promptInput.value = v.form.prompt;
    promptInput.disabled = off;
    renderKinds(v, off);
    renderModels(v, off);
    renderReference(v, off);
    var confirming = !!v.confirm;
    setText(generateBtn, v.button.label);
    generateBtn.disabled = off || confirming || !v.button.enabled;
    generateBtn.setAttribute("aria-busy", v.button.busy ? "true" : "false");
    renderLines(under, v.under);
    show(priceError, !!v.price_error);
    setText(priceErrorText, v.price_error ? v.price_error.text : "");
    if (v.price_error && v.price_error.retry) setText(retryBtn, v.price_error.retry);
    show(retryBtn, !!(v.price_error && v.price_error.retry));
    show(priceSettingsBtn, !!(v.price_error && v.price_error.settings));
    retryBtn.disabled = off;
    show(confirmCard, confirming);
    if (confirming) {
      setText(confirmText, v.confirm.text);
      setText(cancelBtn, v.confirm.cancel);
      setText(confirmBtn, v.confirm.action);
    }
    confirmBtn.disabled = off || !confirming;
    // The cost question takes the focus when it opens (on Cancel, the safe answer) and gives it back to the button
    // when it closes, if the focus was in it.
    if (confirming && !wasConfirming) cancelBtn.focus();
    if (!confirming && wasConfirming && (doc.activeElement === cancelBtn || doc.activeElement === confirmBtn || !doc.activeElement || doc.activeElement === doc.body) && !generateBtn.disabled) generateBtn.focus();
    wasConfirming = confirming;
    show(lastBox, !!v.last);
    setText(lastLine, v.last ? v.last.line : "");
    setText(undoLine, v.last && v.last.undo ? v.last.undo : "");
    show(undoLine, !!(v.last && v.last.undo));
    setText(undoNote, v.last && v.last.undo_note ? v.last.undo_note : "");
    show(undoNote, !!(v.last && v.last.undo_note));
    renderLines(lastLines, v.last ? v.last.lines : [], "small warn-text");
  }

  function disarm(id) {
    if (armed[id]) win.clearTimeout(armed[id]);
    delete armed[id];
    var node = jobNodes[id];
    var b = node ? node.querySelector('[data-ui="job-mark_not_sent"]') : null;
    var n = node ? node.querySelector('[data-ui="job-mark-note"]') : null;
    if (b) b.className = b.className.replace(/\s*\barmed\b/, "");
    if (n) show(n, false);
  }

  function buildJob(row) {
    var node = el("div", { "class": "job" + (row.attention ? " attention" : ""), "data-ui": "job" });
    add(node, el("p", { "class": "job-title" }, row.title), el("p", null, row.status), row.detail ? el("p", { "class": "small" }, row.detail) : null, row.note ? el("p", { "class": "small" }, row.note) : null);
    (row.lines || []).forEach(function (t) {
      node.appendChild(el("p", { "class": "small warn-text", "data-ui": "job-line" }, t));
    });
    var select = null;
    if (row.check) {
      node.appendChild(el("p", { "class": "small" }, row.check.text));
      if (row.check.candidates.length) {
        select = el("select", { "aria-label": T.act.link, "data-ui": "job-candidates" });
        var pick = Object.prototype.hasOwnProperty.call(chosen, row.id) ? chosen[row.id] : row.check.preselected || "";
        if (!pick) select.appendChild(el("option", { value: "" }, ""));
        row.check.candidates.forEach(function (c) {
          var o = el("option", { value: c.job_id }, c.label);
          if (c.job_id === pick) o.selected = true;
          select.appendChild(o);
        });
        select.value = pick;
        node.appendChild(select);
      }
    }
    var acts = el("div", { "class": "row wrap" });
    var linkBtn = null;
    var markNote = null;
    row.actions.forEach(function (a) {
      var b;
      if (a.name === "mark_not_sent") {
        // Two clicks: the first arms the button for 5 seconds.
        // The button keeps its name; what the second click does is said under the row.
        markNote = el("p", { "class": "small warn-text", "data-ui": "job-mark-note", "aria-live": "polite" }, T.mark_confirm);
        markNote.hidden = !armed[row.id];
        b = button(a.label, "job-mark_not_sent", function () {
          if (!armed[row.id]) {
            armed[row.id] = win.setTimeout(function () {
              disarm(row.id);
            }, ARM_MS);
            b.className += " armed";
            show(markNote, true);
            return;
          }
          disarm(row.id);
          controller.job("mark_not_sent", row.id);
        });
        if (armed[row.id]) b.className += " armed";
      } else if (a.name === "link") {
        b = linkBtn = button(a.label, "job-link", function () {
          var id = select ? select.value : "";
          if (id) controller.job("link", row.id, id);
        });
      } else {
        b = button(a.label, "job-" + a.name, function () {
          controller.job(a.name, row.id);
        });
      }
      b.disabled = !!a.disabled;
      if (a.hint) b.setAttribute("title", a.hint);
      acts.appendChild(b);
      if (a.hint && a.disabled) acts.appendChild(el("span", { "class": "small" }, a.hint));
    });
    if (select) {
      var sync = function () {
        if (linkBtn) linkBtn.disabled = !select.value;
      };
      select.addEventListener("change", function () {
        chosen[row.id] = select.value;
        sync();
      });
      sync();
    }
    node.appendChild(acts);
    if (markNote) node.appendChild(markNote);
    return node;
  }

  function renderJobs(v) {
    var list = v.jobs || [];
    show(jobsEmpty, list.length === 0);
    var keep = {};
    for (var i = 0; i < list.length; i++) {
      var row = list[i];
      keep[row.id] = true;
      var node = jobNodes[row.id];
      if (!node || node.__sig !== JSON.stringify(row)) {
        var fresh = buildJob(row);
        fresh.__sig = JSON.stringify(row);
        if (node && node.parentNode === jobsList) jobsList.replaceChild(fresh, node);
        jobNodes[row.id] = node = fresh;
      }
      if (jobsList.children[i] !== node) jobsList.insertBefore(node, jobsList.children[i] || null);
    }
    for (var id in jobNodes) {
      if (!Object.prototype.hasOwnProperty.call(jobNodes, id) || keep[id]) continue;
      if (jobNodes[id].parentNode === jobsList) jobsList.removeChild(jobNodes[id]);
      if (armed[id]) win.clearTimeout(armed[id]);
      delete armed[id];
      delete chosen[id];
      delete jobNodes[id];
    }
  }

  function renderSettings(v) {
    var s = v.settings;
    show(signedInBox, !!v.account.signed_in);
    show(signedOutLine, !v.account.signed_in);
    setText(storedLine, v.account.signed_in ? v.account.stored : "");
    setText(accountStatus, v.account.testing || (v.account.outcome ? v.account.outcome.text : ""));
    testBtn.disabled = !!v.account.testing;
    var isBrowser = v.account.kind === "browser";
    setText(projectLine, v.account.project_line || "");
    show(projectLine, !!v.account.project_line);
    setText(signedInAs, v.account.signed_in_as || "");
    show(signedInAs, !!v.account.signed_in_as);
    show(chooseAnotherBtn, isBrowser);
    chooseAnotherBtn.disabled = !!v.account.testing || !!v.account.browser;
    // no sign-out while a project of this sign-in is being saved
    signOutBtn.disabled = !!(v.account.browser && v.account.browser.saving);
    setText(signOutNote, isBrowser ? T.sign_out_browser_note : T.sign_out_note);
    setText(signOutJobs, isBrowser ? T.sign_out_jobs_browser : T.sign_out_jobs);
    if (signOutBtn.getAttribute("data-kind") !== (isBrowser ? "browser" : "key")) signOutBtn.setAttribute("data-kind", isBrowser ? "browser" : "key");
    var avail = !!s.switches.available;
    sw1.box.checked = !!s.switches.agents_may_modify;
    sw2.box.checked = !!s.switches.agents_may_switch_renderer;
    sw1.box.disabled = !avail || !s.bridge_ok;
    sw2.box.disabled = !avail || !s.bridge_ok;
    show(switchUnavailable, !avail);
    if (doc.activeElement !== confirmInput && String(confirmInput.value) !== String(s.confirm_above)) confirmInput.value = String(s.confirm_above);
    leavePrompts.box.checked = !!s.leave_prompts;
    leavePrices.box.checked = !!s.leave_prices;
    leavePrompts.box.disabled = !s.bridge_ok;
    leavePrices.box.disabled = !s.bridge_ok;
    linkDot.className = "dot " + (s.bridge_ok ? "ok" : "off");
    setText(linkVersion, v.link.version ? " " + v.link.version : "");
    prefDot.className = "dot " + (s.pref === true ? "ok" : s.pref === false ? "off" : "idle");
    // the state in words too: the dot's colour is not read out and not seen by everyone
    setText(prefState, " " + (s.pref === true ? T.pref_state.on : s.pref === false ? T.pref_state.off : T.pref_state.unknown) + " ");
    show(prefAsOf, !s.bridge_ok);
    show(diagText, diagnosticsShown);
    if (diagnosticsShown) {
      var d = String(controller.diagnostics());
      if (diagText.value !== d) diagText.value = d;
    }
  }

  function render() {
    if (stopped) return;
    var v = controller.view();
    setText(titleBtn, v.header.title);
    dot.className = "dot " + (v.header.dot || "off");
    show(agentsBadge, !!v.header.agents_can_edit);
    setText(jobsCount, v.header.attention ? " (" + v.header.attention + ")" : "");
    jobsBtn.setAttribute("aria-pressed", screen === "jobs" ? "true" : "false");
    settingsBtn.setAttribute("aria-pressed", screen === "settings" || screen === "clients" || screen === "about" ? "true" : "false");
    show(mainScreen, screen === "main");
    show(jobsScreen, screen === "jobs");
    show(settingsScreen, screen === "settings");
    show(clientsScreen, screen === "clients");
    show(aboutScreen, screen === "about");
    renderMain(v);
    renderJobs(v);
    renderSettings(v);
    if (changedSig(clientsBody, v.settings.clients)) buildClients(v.settings.clients);
    setText(aboutVersion, T.product + " " + v.version);
  }

  // ---- refresh about once a second while the panel is shown, one at a time

  var timer = null;
  var inFlight = false;

  function schedule() {
    if (timer || stopped || inFlight || doc.visibilityState !== "visible") return;
    timer = win.setTimeout(tick, REFRESH_MS);
  }

  function tick() {
    timer = null;
    if (stopped || inFlight || doc.visibilityState !== "visible") return;
    inFlight = true;
    var p;
    try {
      p = controller.refresh();
    } catch (e) {
      p = null;
    }
    Promise.resolve(p)
      .catch(function () {})
      .then(function () {
        inFlight = false;
        schedule();
      });
  }

  doc.addEventListener("visibilitychange", function () {
    if (doc.visibilityState === "visible") schedule();
    else if (timer) {
      win.clearTimeout(timer);
      timer = null;
    }
  });

  controller.onChange(render);
  render();
  schedule();

  return {
    render: render,
    screen: function () {
      return screen;
    },
    stop: function () {
      stopped = true;
      if (timer) win.clearTimeout(timer);
      timer = null;
      // the page's own short-lived timers: nothing updates a stopped page
      if (signOutArmed) win.clearTimeout(signOutArmed);
      signOutArmed = null;
      if (noticeTimer) win.clearTimeout(noticeTimer);
      noticeTimer = null;
      for (var id in armed) if (Object.prototype.hasOwnProperty.call(armed, id)) win.clearTimeout(armed[id]);
      armed = {};
      revokeThumb();
    }
  };
}

if (typeof module === "object" && module.exports) module.exports = { mount: mount };

// ---- boot
if (typeof window !== "undefined" && typeof document !== "undefined" && window.scenarioPanel && typeof window.scenarioPanel.start === "function") {
  window.scenarioPanel.start().then(
    function (controller) {
      mount(document, window, controller);
    },
    function (err) {
      // Plain text in place of the panel.
      var body = document.body;
      while (body.firstChild) body.removeChild(body.firstChild);
      var p = document.createElement("p");
      p.className = "fatal";
      p.textContent = err && err.message ? String(err.message) : String(err);
      body.appendChild(p);
      if (err && typeof err.detail === "string" && err.detail) {
        var d = document.createElement("p");
        d.className = "fatal-detail";
        d.textContent = "Detail: " + err.detail;
        body.appendChild(d);
      }
    }
  );
}
