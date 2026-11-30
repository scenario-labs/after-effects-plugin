"use strict";
// The one module the adapter loads: everything else in core/ is reached from
// here. No Node and no CEP name appears in core/ (panel/build.py checks it), so
// the same code moves to UXP with another adapter.

var controller = require("./controller.js");

module.exports = { create: controller.create, VERSION: controller.VERSION };
