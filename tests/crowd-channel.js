// Discrete-event what-if model for the crowd benchmark. The parameters are
// explicit assumptions, not a calibration of any phone or a range forecast.
// Geometry in metres, times in ms, received *power* relative to local noise.
'use strict';

const BASE = 6;              // dB at 3 m for a nominal unobstructed path
const SENSE = 3;             // a weaker carrier can still postpone transmission
const FLOOR = -6;            // ignore individually weaker interference tails
const SPEED = 343;           // m/s, constant for this model
const COST = { ULTRASOUND:0, C32:2.5, C64:5.5, C96:8.5 };

function generator(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let z = Math.imul(x ^ (x >>> 15), 1 | x);
    z ^= z + Math.imul(z ^ (z >>> 7), 61 | z);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

// Jittered cells keep listeners in a crowd apart. Move the nearest device
// to the centre, then swap indices so device 0 is always the source.
function layout({ n, width, height, seed = 1, noise = 0 }) {
  if (!Number.isInteger(n) || n < 1 || ![width,height,seed,noise].every(Number.isFinite)
      || width <= 0 || height <= 0) throw new RangeError('Invalid crowd layout');
  const rnd = generator(seed);
  const positions = [], links = Array.from({length:n}, () => []);
  const rows = Math.max(1, Math.min(n, Math.round(Math.sqrt(n*height/width))));
  let nearest = 0, best = Infinity;
  for (let row = 0; row < rows; row++) {
    const columns = Math.round((row+1)*n/rows) - Math.round(row*n/rows);
    for (let column = 0; column < columns; column++) {
      const x = width*(column + 0.5 + 0.58*(rnd()-0.5))/columns;
      const y = height*(row + 0.5 + 0.58*(rnd()-0.5))/rows;
      const d2 = (x-width/2)**2 + (y-height/2)**2;
      if (d2 < best) { best = d2; nearest = positions.length; }
      positions.push([x,y]);
    }
  }
  positions[nearest] = positions[0];
  positions[0] = [width/2,height/2];

  // One fixed scene per seed. Shared path variation of ±5 dB (triangular)
  // plus independent ±1.5 dB speaker and microphone offsets per phone.
  // Keep weaker links that affect other receivers even if a transmitter
  // cannot sense them. Senders do not have access to this graph.
  const tx = positions.map(() => 3*(rnd()-0.5));
  const rx = positions.map(() => 3*(rnd()-0.5));
  function add(from,to,db,delay) {
    db += tx[from] + rx[to];
    if (db >= FLOOR) links[from].push({
      to, delay, power:10**(db/10), sense:db >= SENSE, eligible:db >= BASE
    });
  }
  for (let i = 0; i < n; i++) {
    const [x,y] = positions[i];
    for (let j = i+1; j < n; j++) {
      const [a,b] = positions[j], d = Math.sqrt((a-x)**2 + (b-y)**2);
      // Geometric spreading plus a simple excess loss term for people
      // obstructing longer paths. The near-field level is capped at 35 cm.
      const r = Math.max(0.35,d);
      const db = BASE - 20*Math.log10(r/3) - 1.2*(r-3) + 5*(rnd()-rnd()) - noise;
      const delay = d*1000/SPEED;
      add(i,j,db,delay); add(j,i,db,delay);
    }
  }
  return {positions,links};
}

const unit = x => Math.min(1, Math.max(0,x));
function probability(margin) {
  // Smooth transition spanning ±4 dB around the assumed format threshold.
  const x = unit((margin+4)/8);
  return x*x*(3-2*x);
}

function decode({power,mode,fast = false,copies = 1,duration,
                 interference = 0,peak = 0,overlap = 0,random}) {
  const cost = COST[mode];
  if (typeof cost !== 'number' || !(power > 0 && duration > 0 && copies >= 1 &&
      random >= 0 && random < 1 && interference >= 0 && peak >= 0 && overlap >= 0))
    throw new RangeError('Invalid crowd reception');
  // 'interference' is the time average of the SUM of competing powers
  // over the whole frame. A brief spike cannot erase an entire packet by
  // itself. Penalise uneven interference by at most 25% of its mean.
  const uneven = Math.min(interference, Math.max(0,peak*unit(overlap)-interference));
  const competing = interference + 0.25*uneven;
  // Repetition helps against independent noise, with diminishing returns.
  // No processing gain is assumed against another overlapping transmission.
  const noise = copies**(-0.75);
  const length = Math.min(2,Math.max(0,0.65*Math.log2(duration/(1600*copies))));
  const threshold = BASE + cost + (fast ? 3 : 0) + length;
  const margin = 10*Math.log10(power/(noise+competing))-threshold;
  const quality = unit((margin+5)/11);
  if (random < probability(margin)) return {outcome:'ok',quality};
  // Keep the same random draw for the no-interference counterfactual.
  // Count a collision only if removing competing signals would save it.
  const solo = 10*Math.log10(power/noise)-threshold;
  return {outcome:random < probability(solo) ? 'collision' : 'noise',quality};
}

module.exports = {layout,decode};
