'use strict';
// Registry of all DSP cores. Wrappers (standalone today, VST3/LV2 later)
// resolve effects through this single list.

const defs = [
  require('./sonic-maximizer'),
  require('./loudness-maximizer'),
  require('./harmonic-maximizer'),
  require('./bass-enhancer'),
  require('./chorus'),
  require('./flanger'),
  require('./phaser'),
  require('./tremolo'),
  require('./vibrato'),
  require('./delay'),
  require('./reverb'),
  require('./compressor'),
  require('./gate'),
  require('./eq'),
  require('./drive')
];

const byId = new Map(defs.map(d => [d.id, d]));

function listEffects() {
  return defs.map(d => ({ id: d.id, displayName: d.displayName, family: d.family }));
}

function getEffect(id) {
  const d = byId.get(id);
  if (!d) throw new Error('unknown effect id: ' + id);
  return d;
}

module.exports = { listEffects, getEffect, defs };
