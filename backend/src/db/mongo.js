'use strict';
const mongoose = require('mongoose');
const config = require('../config');

async function connectMongo() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 8000 });
  return mongoose.connection;
}

module.exports = { connectMongo };
