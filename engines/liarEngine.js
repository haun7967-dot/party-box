const { LIAR_CATEGORIES } = require('../data/liarWords');
const { shuffle, randomPick, tallyVotes } = require('./utils');

function startLiar(players, config = {}) {
  if (players.length < 3) {
    return { error: '라이어 게임은 최소 3명 이상 필요합니다.' };
  }
  const mode = config.mode === 'fool' ? 'fool' : 'normal';
  const catNames = Object.keys(LIAR_CATEGORIES);
  const chosenCat = config.category && LIAR_CATEGORIES[config.category]
    ? config.category
    : randomPick(catNames);
  const pair = randomPick(LIAR_CATEGORIES[chosenCat]);
  const [citizenWord, foolWord] = Math.random() < 0.5 ? pair : [pair[1], pair[0]];

  const maxLiars = Math.max(1, Math.min(2, Math.floor(players.length / 4) || 1));
  const liarCount = Math.min(maxLiars, Math.max(1, Number(config.liarCount) || 1));
  const shuffled = shuffle(players.map((p) => p.id));
  const liarIds = shuffled.slice(0, liarCount);
  const durationSec = Math.max(60, Math.min(600, Number(config.durationSec) || 180));

  return {
    game: {
      type: 'liar',
      phase: 'discuss', // 'discuss' | 'vote' | 'reveal'
      mode,
      category: chosenCat,
      citizenWord,
      foolWord: mode === 'fool' ? foolWord : null,
      liarIds,
      firstSpeakerId: randomPick(players).id,
      durationSec,
      timerEndsAt: Date.now() + durationSec * 1000,
      votes: {}, // voterId -> targetId
      liarGuess: ''
    }
  };
}

function handleLiarAction(game, player, action, players) {
  if (action.action === 'start_vote' && player.isHost && game.phase === 'discuss') {
    game.phase = 'vote';
    return { changed: true };
  }

  if (action.action === 'cast_vote' && (game.phase === 'discuss' || game.phase === 'vote')) {
    const targetId = String(action.targetId || '');
    if (!players.some((p) => p.id === targetId)) return {};
    game.votes[player.id] = targetId;
    if (game.phase === 'vote' && Object.keys(game.votes).length >= players.length) {
      game.phase = 'reveal';
    }
    return { changed: true };
  }

  if (action.action === 'reveal' && player.isHost) {
    game.phase = 'reveal';
    return { changed: true };
  }

  if (action.action === 'liar_guess' && game.phase === 'reveal' && game.liarIds.includes(player.id)) {
    game.liarGuess = String(action.guess || '').trim().slice(0, 24);
    return { changed: true };
  }

  return {};
}

function getLiarView(game, playerId, players) {
  const isLiar = game.liarIds.includes(playerId);
  const { counts, topIds } = tallyVotes(game.votes);
  const isReveal = game.phase === 'reveal';

  let myCard;
  if (game.mode === 'fool') {
    // Fool mode: liar also thinks they are a citizen!
    myCard = {
      roleLabel: '제시어 확인',
      isSecretLiar: false,
      word: isLiar ? game.foolWord : game.citizenWord,
      hint: '주제에 맞춰 자연스럽게 설명하세요. (바보 모드: 누군가는 다른 단어를 받았습니다!)'
    };
  } else if (isLiar) {
    myCard = {
      roleLabel: '당신은 라이어입니다! 🤥',
      isSecretLiar: true,
      word: null,
      hint: '제시어를 모르는 상태입니다. 다른 사람들의 설명을 듣고 정체를 숨기며 제시어를 추리하세요!'
    };
  } else {
    myCard = {
      roleLabel: '시민 🧑',
      isSecretLiar: false,
      word: game.citizenWord,
      hint: '라이어에게 들키지 않으면서 시민끼리 통할 수 있게 단어를 설명하세요!'
    };
  }

  const caughtLiar = isReveal && topIds.some((id) => game.liarIds.includes(id));

  return {
    type: 'liar',
    phase: game.phase,
    mode: game.mode,
    category: game.category,
    firstSpeakerId: game.firstSpeakerId,
    timerEndsAt: game.timerEndsAt,
    myCard,
    myVote: game.votes[playerId] || null,
    votedCount: Object.keys(game.votes).length,
    votedIds: Object.keys(game.votes),
    reveal: isReveal
      ? {
          citizenWord: game.citizenWord,
          foolWord: game.foolWord,
          liarIds: game.liarIds,
          voteCounts: counts,
          topIds,
          caughtLiar,
          liarGuess: game.liarGuess
        }
      : null
  };
}

module.exports = { startLiar, handleLiarAction, getLiarView };
