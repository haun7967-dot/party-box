const crypto = require('crypto');

function shuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function randomPick(items) {
  return items[crypto.randomInt(items.length)];
}

function tallyVotes(votesMap) {
  const counts = {};
  for (const targetId of Object.values(votesMap)) {
    counts[targetId] = (counts[targetId] || 0) + 1;
  }
  let maxVotes = 0;
  for (const c of Object.values(counts)) {
    if (c > maxVotes) maxVotes = c;
  }
  const topIds = Object.keys(counts).filter((id) => counts[id] === maxVotes && maxVotes > 0);
  return { counts, maxVotes, topIds };
}

module.exports = { shuffle, randomPick, tallyVotes };
