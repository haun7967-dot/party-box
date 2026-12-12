const { shuffle, tallyVotes } = require('./utils');

const WEREWOLF_ROLES = {
  werewolf: { id: 'werewolf', name: '늑대인간', team: 'wolf', emoji: '🐺', desc: '다른 늑대인간을 확인합니다. 혼자라면 중앙 카드 1장을 볼 수 있습니다.' },
  minion: { id: 'minion', name: '하수인', team: 'wolf', emoji: '😈', desc: '늑대인간들이 누군지 확인합니다. 자신이 처형되어도 늑대팀이 이기면 승리!' },
  mason: { id: 'mason', name: '석공', team: 'village', emoji: '🧱', desc: '다른 석공이 누구인지 서로 확인합니다.' },
  seer: { id: 'seer', name: '예언자', team: 'village', emoji: '🔮', desc: '다른 사람 1명의 카드 또는 중앙 카드 2장을 확인합니다.' },
  robber: { id: 'robber', name: '강도', team: 'village', emoji: '🦝', desc: '다른 사람 1명과 내 카드를 교환하고, 바뀐 내 새 역할을 확인합니다.' },
  troublemaker: { id: 'troublemaker', name: '말썽쟁이', team: 'village', emoji: '🤡', desc: '나를 제외한 다른 두 사람의 카드를 보지 않고 서로 바꿉니다.' },
  drunk: { id: 'drunk', name: '주정뱅이', team: 'village', emoji: '🍺', desc: '내 카드를 중앙 카드 1장과 보지 않고 교환합니다.' },
  insomniac: { id: 'insomniac', name: '불면증 환자', team: 'village', emoji: '🦉', desc: '밤이 끝날 때 내 최종 카드가 바뀌었는지 확인합니다.' },
  tanner: { id: 'tanner', name: '무두장이', team: 'tanner', emoji: '🪓', desc: '자신이 처형당해야 단독 승리합니다!' },
  hunter: { id: 'hunter', name: '사냥꾼', team: 'village', emoji: '🏹', desc: '자신이 처형당하면 자신이 지목한 사람도 함께 처형됩니다.' },
  villager: { id: 'villager', name: '마을 주민', team: 'village', emoji: '🧑‍🌾', desc: '특수 능력은 없지만 예리한 추리로 늑대인간을 찾아내세요.' }
};

function getRecommendedDeck(playerCount) {
  const n = Math.max(3, Math.min(10, playerCount));
  // Always n + 3 cards
  const base = ['werewolf', 'werewolf', 'seer', 'robber', 'troublemaker', 'villager'];
  const extras = ['insomniac', 'drunk', 'minion', 'tanner', 'mason', 'mason', 'hunter'];
  const deck = [...base];
  let idx = 0;
  while (deck.length < n + 3) {
    deck.push(extras[idx % extras.length]);
    idx++;
  }
  return deck;
}

function startWerewolf(players, config = {}) {
  if (players.length < 3 || players.length > 10) {
    return { error: '원나잇 웨어울프는 3~10명까지 플레이할 수 있습니다.' };
  }

  let deck = Array.isArray(config.deck) && config.deck.length === players.length + 3
    ? config.deck.filter((r) => WEREWOLF_ROLES[r])
    : null;
  if (!deck || deck.length !== players.length + 3) {
    deck = getRecommendedDeck(players.length);
  }

  const dealt = shuffle(deck);
  const initialRoles = {};
  const currentRoles = {};
  players.forEach((p, i) => {
    initialRoles[p.id] = dealt[i];
    currentRoles[p.id] = dealt[i];
  });
  const centerCards = [dealt[players.length], dealt[players.length + 1], dealt[players.length + 2]];

  const durationSec = Math.max(120, Math.min(600, Number(config.durationSec) || 300));

  return {
    game: {
      type: 'werewolf',
      phase: 'night_action', // 'night_action' | 'night_result' | 'day' | 'reveal'
      deck,
      initialRoles,
      currentRoles,
      initialCenter: [...centerCards],
      centerCards,
      submittedActions: {}, // playerId -> payload
      nightResults: {}, // playerId -> text summary
      nightLog: [],
      readyForDay: {}, // playerId -> true
      durationSec,
      timerEndsAt: null,
      votes: {}
    }
  };
}

function resolveNightPhase(game, players) {
  const nameOf = (id) => players.find((p) => p.id === id)?.name || '?';
  const roleLabel = (rId) => {
    const r = WEREWOLF_ROLES[rId];
    return r ? `${r.emoji} ${r.name}` : rId;
  };

  const wolfIds = players.filter((p) => game.initialRoles[p.id] === 'werewolf').map((p) => p.id);
  const masonIds = players.filter((p) => game.initialRoles[p.id] === 'mason').map((p) => p.id);

  // 1. Werewolves
  for (const id of wolfIds) {
    const act = game.submittedActions[id] || {};
    if (wolfIds.length > 1) {
      const mates = wolfIds.filter((w) => w !== id).map(nameOf).join(', ');
      game.nightResults[id] = `🐺 동료 늑대인간: ${mates}`;
    } else {
      const cIdx = [0, 1, 2].includes(Number(act.centerIdx)) ? Number(act.centerIdx) : 0;
      const seenRole = game.centerCards[cIdx];
      game.nightResults[id] = `🐺 단독 늑대인간입니다! 중앙 ${cIdx + 1}번 카드: ${roleLabel(seenRole)}`;
      game.nightLog.push(`🐺 단독 늑대(${nameOf(id)})가 중앙 ${cIdx + 1}번 카드 확인`);
    }
  }

  // 2. Minion
  for (const p of players.filter((pl) => game.initialRoles[pl.id] === 'minion')) {
    if (wolfIds.length > 0) {
      game.nightResults[p.id] = `😈 늑대인간 명단: ${wolfIds.map(nameOf).join(', ')}`;
    } else {
      game.nightResults[p.id] = '😈 플레이어 중에 늑대인간이 없습니다! (누군가 처형되면 늑대팀 승리)';
    }
  }

  // 3. Masons
  for (const id of masonIds) {
    const mates = masonIds.filter((m) => m !== id).map(nameOf);
    game.nightResults[id] = mates.length > 0
      ? `🧱 동료 석공: ${mates.join(', ')}`
      : '🧱 다른 석공은 중앙 카드에 있습니다.';
  }

  // 4. Seer (reads BEFORE swaps)
  for (const p of players.filter((pl) => game.initialRoles[pl.id] === 'seer')) {
    const act = game.submittedActions[p.id] || {};
    if (act.mode === 'player' && act.targetId && game.currentRoles[act.targetId]) {
      const seen = game.currentRoles[act.targetId];
      game.nightResults[p.id] = `🔮 ${nameOf(act.targetId)}님의 카드: ${roleLabel(seen)}`;
      game.nightLog.push(`🔮 예언자(${p.name})가 ${nameOf(act.targetId)} 확인`);
    } else {
      const c1 = [0, 1, 2].includes(Number(act.center1)) ? Number(act.center1) : 0;
      let c2 = [0, 1, 2].includes(Number(act.center2)) ? Number(act.center2) : 1;
      if (c2 === c1) c2 = (c1 + 1) % 3;
      game.nightResults[p.id] =
        `🔮 중앙 ${c1 + 1}번: ${roleLabel(game.centerCards[c1])} / 중앙 ${c2 + 1}번: ${roleLabel(game.centerCards[c2])}`;
      game.nightLog.push(`🔮 예언자(${p.name})가 중앙 ${c1 + 1}, ${c2 + 1}번 확인`);
    }
  }

  // 5. Robber (swaps self with 1 player and sees new card)
  for (const p of players.filter((pl) => game.initialRoles[pl.id] === 'robber')) {
    const act = game.submittedActions[p.id] || {};
    if (act.targetId && act.targetId !== p.id && game.currentRoles[act.targetId]) {
      const stolen = game.currentRoles[act.targetId];
      const mine = game.currentRoles[p.id];
      game.currentRoles[p.id] = stolen;
      game.currentRoles[act.targetId] = mine;
      game.nightResults[p.id] = `🦝 ${nameOf(act.targetId)}님과 교환 완료! 당신의 새 역할: ${roleLabel(stolen)}`;
      game.nightLog.push(`🦝 강도(${p.name})가 ${nameOf(act.targetId)}와 카드 교환`);
    } else {
      game.nightResults[p.id] = '🦝 카드를 교환하지 않았습니다.';
    }
  }

  // 6. Troublemaker (swaps 2 other players blindly)
  for (const p of players.filter((pl) => game.initialRoles[pl.id] === 'troublemaker')) {
    const act = game.submittedActions[p.id] || {};
    const t1 = act.target1;
    const t2 = act.target2;
    if (t1 && t2 && t1 !== t2 && t1 !== p.id && t2 !== p.id && game.currentRoles[t1] && game.currentRoles[t2]) {
      const tmp = game.currentRoles[t1];
      game.currentRoles[t1] = game.currentRoles[t2];
      game.currentRoles[t2] = tmp;
      game.nightResults[p.id] = `🤡 ${nameOf(t1)}님과 ${nameOf(t2)}님의 카드를 몰래 바꿨습니다!`;
      game.nightLog.push(`🤡 말썽쟁이(${p.name})가 ${nameOf(t1)} ↔ ${nameOf(t2)} 교환`);
    } else {
      game.nightResults[p.id] = '🤡 카드를 바꾸지 않았습니다.';
    }
  }

  // 7. Drunk (swaps self with 1 center card blindly)
  for (const p of players.filter((pl) => game.initialRoles[pl.id] === 'drunk')) {
    const act = game.submittedActions[p.id] || {};
    const cIdx = [0, 1, 2].includes(Number(act.centerIdx)) ? Number(act.centerIdx) : 0;
    const oldSelf = game.currentRoles[p.id];
    game.currentRoles[p.id] = game.centerCards[cIdx];
    game.centerCards[cIdx] = oldSelf;
    game.nightResults[p.id] = `🍺 내 카드를 중앙 ${cIdx + 1}번 카드와 보지 않고 교환했습니다!`;
    game.nightLog.push(`🍺 주정뱅이(${p.name})가 중앙 ${cIdx + 1}번과 교환`);
  }

  // 8. Insomniac (checks FINAL role at end of night!)
  for (const p of players.filter((pl) => game.initialRoles[pl.id] === 'insomniac')) {
    const finalRole = game.currentRoles[p.id];
    game.nightResults[p.id] = finalRole === 'insomniac'
      ? `🦉 밤 끝 확인: 그대로 ${roleLabel(finalRole)}입니다.`
      : `🦉 밤 끝 확인: 당신의 카드가 ${roleLabel(finalRole)}(으)로 바뀌어 있습니다!`;
  }

  // Passive roles
  for (const p of players) {
    if (!game.nightResults[p.id]) {
      const r = WEREWOLF_ROLES[game.initialRoles[p.id]];
      game.nightResults[p.id] = `${r.emoji} 밤 동안 조용히 잠들었습니다. 이제 토론을 준비하세요!`;
    }
  }

  game.phase = 'night_result';
}

function computeWerewolfOutcome(game, players) {
  const { counts, maxVotes, topIds } = tallyVotes(game.votes);
  // Official rule: If everyone gets at most 1 vote (circle vote), NOBODY is executed!
  let executedIds = maxVotes >= 2 ? [...topIds] : [];

  // Hunter ability: if Hunter dies, whoever Hunter voted for also dies
  for (const deadId of [...executedIds]) {
    if (game.currentRoles[deadId] === 'hunter') {
      const shot = game.votes[deadId];
      if (shot && !executedIds.includes(shot)) {
        executedIds.push(shot);
      }
    }
  }

  const playersWithWolf = players.filter((p) => game.currentRoles[p.id] === 'werewolf').map((p) => p.id);
  const deadWolves = executedIds.filter((id) => game.currentRoles[id] === 'werewolf');
  const deadTanner = executedIds.filter((id) => game.currentRoles[id] === 'tanner');

  let winnerTeam = 'village';
  let winnerText = '';

  if (deadTanner.length > 0 && deadWolves.length === 0) {
    winnerTeam = 'tanner';
    winnerText = '🪓 무두장이 단독 승리! (무두장이가 처형되었습니다!)';
  } else if (deadTanner.length > 0 && deadWolves.length > 0) {
    winnerTeam = 'village';
    winnerText = '🪓 무두장이 & 🧑‍🌾 마을팀 공동 승리! (무두장이와 늑대 동시 처형)';
  } else if (playersWithWolf.length === 0) {
    if (executedIds.length === 0) {
      winnerTeam = 'village';
      winnerText = '🧑‍🌾 마을팀 승리! (늑대가 없었고 아무도 처형되지 않았습니다!)';
    } else {
      winnerTeam = 'wolf';
      winnerText = '😈 하수인/늑대팀 승리! (늑대가 없었는데 무고한 시민을 처형했습니다)';
    }
  } else if (deadWolves.length > 0) {
    winnerTeam = 'village';
    winnerText = '🧑‍🌾 마을팀 승리! 늑대인간을 처형했습니다!';
  } else {
    winnerTeam = 'wolf';
    winnerText = '🐺 늑대인간 팀 승리! 늑대가 살아남았습니다!';
  }

  return { voteCounts: counts, executedIds, winnerTeam, winnerText };
}

function handleWerewolfAction(game, player, action, players) {
  if (action.action === 'submit_night' && game.phase === 'night_action') {
    game.submittedActions[player.id] = action.payload || { done: true };
    if (Object.keys(game.submittedActions).length >= players.length) {
      resolveNightPhase(game, players);
    }
    return { changed: true };
  }

  if (action.action === 'force_resolve_night' && player.isHost && game.phase === 'night_action') {
    resolveNightPhase(game, players);
    return { changed: true };
  }

  if (action.action === 'ready_day' && game.phase === 'night_result') {
    game.readyForDay[player.id] = true;
    if (Object.keys(game.readyForDay).length >= players.length) {
      game.phase = 'day';
      game.timerEndsAt = Date.now() + game.durationSec * 1000;
    }
    return { changed: true };
  }

  if (action.action === 'start_day' && player.isHost && game.phase === 'night_result') {
    game.phase = 'day';
    game.timerEndsAt = Date.now() + game.durationSec * 1000;
    return { changed: true };
  }

  if (action.action === 'cast_vote' && game.phase === 'day') {
    const targetId = String(action.targetId || '');
    if (targetId === player.id || !players.some((p) => p.id === targetId)) return {};
    game.votes[player.id] = targetId;
    if (Object.keys(game.votes).length >= players.length) {
      game.phase = 'reveal';
    }
    return { changed: true };
  }

  if (action.action === 'reveal' && player.isHost && game.phase === 'day') {
    game.phase = 'reveal';
    return { changed: true };
  }

  return {};
}

function getWerewolfView(game, playerId, players) {
  const initRoleId = game.initialRoles[playerId];
  const initRole = WEREWOLF_ROLES[initRoleId];
  const wolfCount = players.filter((p) => game.initialRoles[p.id] === 'werewolf').length;
  const isLoneWolf = initRoleId === 'werewolf' && wolfCount === 1;
  const isReveal = game.phase === 'reveal';

  return {
    type: 'werewolf',
    phase: game.phase,
    deck: game.deck,
    roleMeta: WEREWOLF_ROLES,
    timerEndsAt: game.timerEndsAt,
    myInitialRole: initRole,
    isLoneWolf,
    submittedNight: Boolean(game.submittedActions[playerId]),
    submittedCount: Object.keys(game.submittedActions).length,
    myNightResult: game.phase !== 'night_action' ? game.nightResults[playerId] : null,
    readyForDay: Boolean(game.readyForDay[playerId]),
    readyCount: Object.keys(game.readyForDay).length,
    myVote: game.votes[playerId] || null,
    votedCount: Object.keys(game.votes).length,
    votedIds: Object.keys(game.votes),
    reveal: isReveal
      ? {
          initialRoles: game.initialRoles,
          currentRoles: game.currentRoles,
          centerCards: game.centerCards,
          nightLog: game.nightLog,
          ...computeWerewolfOutcome(game, players)
        }
      : null
  };
}

module.exports = { WEREWOLF_ROLES, getRecommendedDeck, startWerewolf, handleWerewolfAction, getWerewolfView };
