'use strict';
const config = require('../config');
const adapter = config.storageMode === 'pinata' ? require('./pinata') : require('./local');
module.exports = adapter;
