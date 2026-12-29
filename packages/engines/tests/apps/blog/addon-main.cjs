'use strict'
// The v1 shim: an app with the classic build (ember-cli) loads the v2 addon through it.
const { addonV1Shim } = require('@embroider/addon-shim')
module.exports = addonV1Shim(__dirname)
