const { SPYFALL_LOCATIONS } = require('../data/spyfallLocations');
const { shuffle, randomPick, tallyVotes } = require('./utils');

function startSpyfall(players, config = {}) {
  if (players.length < 3) {
    return { error: '스파이폴은 최소 3명 이상 필요합니다.' };
  }
  const loc = randomPick(SPYFALL_LOCATIONS);
  const maxSpies = players.length >= 8 ? 2 : 1;
  const spyCount = Math.min(maxSpies, Math.max(1, Number(config.spyCount) || 1));
  const shuffledIds = shuffle(players.map((p) => p.id));
  const spyIds = shuffledIds.slice(0, spyCount);

  const shuffledRoles = shuffle(loc.roles);
  const rolesByPlayer = {};
  let roleIdx = 0;
  for (const p of players) {
    if (spyIds.includes(p.id)) {
      rolesByPlayer[p.id] = '스파이';
    } else {
      rolesByPlayer[p.id] = shuffledRoles[roleIdx % shuffledRoles.length];
      roleIdx++;
    }
  }

  const durationSec = Math.max(180, Math.min(900, Number(config.durationSec) || 480));

  return {
    game: {
      type: 'spyfall',
      phase: 'play', // 'play' | 'vote' | 'reveal'
      location: loc.name,
      spyIds,
      rolesByPlayer,
      firstQuestionerId: randomPick(players).id,
      durationSec,
      timerEndsAt: Date.now() + durationSec * 1000,
      votes: {},
      spyGuessLocation: null
    }
  };
}

function handleSpyfallAction(game, player, action, players) {
  if (action.action === 'start_vote' && player.isHost && game.phase === 'play') {
    game.phase = 'vote';
    return { changed: true };
  }

  if (action.action === 'cast_vote' && (game.phase === 'play' || game.phase === 'vote')) {
    const targetId = String(action.targetId || '');
    if (!players.some((p) => p.id === targetId)) return {};
    game.votes[player.id] = targetId;
    if (game.phase === 'vote' && Object.keys(game.votes).length >= players.length) {
      game.phase = 'reveal';
    }
    return { changed: true };
  }

  if (action.action === 'spy_declare' && game.phase !== 'reveal' && game.spyIds.includes(player.id)) {
    const guess = String(action.location || '').trim();
    if (!guess) return {};
    game.spyGuessLocation = guess;
    game.phase = 'reveal';
    return { changed: true };
  }

  if (action.action === 'reveal' && player.isHost) {
    game.phase = 'reveal';
    return { changed: true };
  }

  return {};
}

function getSpyfallView(game, playerId) {
  const isSpy = game.spyIds.includes(playerId);
  const isReveal = game.phase === 'reveal';
  const { counts, topIds } = tallyVotes(game.votes);

  return {
    type: 'spyfall',
    phase: game.phase,
    firstQuestionerId: game.firstQuestionerId,
    timerEndsAt: game.timerEndsAt,
    allLocations: SPYFALL_LOCATIONS.map((l) => l.name),
    myCard: isSpy
      ? {
          isSpy: true,
          location: null,
          role: '스파이 🕵️',
          hint: '장소를 모르는 스파이입니다! 질문과 대답을 듣고 아래 24개 장소 중 정답을 추리해 선언하세요.'
        }
      : {
          isSpy: false,
          location: game.location,
          role: game.rolesByPlayer[playerId],
          hint: '스파이에게 장소를 들키지 않으면서 서로 같은 장소임을 확인하고 스파이를 찾아내세요!'
        },
    myVote: game.votes[playerId] || null,
    votedCount: Object.keys(game.votes).length,
    votedIds: Object.keys(game.votes),
    reveal: isReveal
      ? {
          location: game.location,
          spyIds: game.spyIds,
          rolesByPlayer: game.rolesByPlayer,
          voteCounts: counts,
          topIds,
          spyGuessLocation: game.spyGuessLocation,
          spyWonByGuess: game.spyGuessLocation === game.location
        }
      : null
  };
}

module.exports = { startSpyfall, handleSpyfallAction, getSpyfallView };
