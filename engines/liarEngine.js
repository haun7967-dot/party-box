const { LIAR_CATEGORIES } = require('../data/liarWords');
const { shuffle, randomPick, tallyVotes } = require('./utils');

function assignLiarRolesAndWords(game, players, citizenWord, foolWord, avoidLiarIds = []) {
  const maxLiars = Math.max(1, Math.min(2, Math.floor(players.length / 4) || 1));
  const liarCount = Math.min(maxLiars, Math.max(1, Number(game.liarCount) || 1));

  // Try to avoid making the chosen word's author the liar in normal mode for fairness
  const preferredPool = players.map((p) => p.id).filter((id) => !avoidLiarIds.includes(id));
  const fallbackPool = players.map((p) => p.id).filter((id) => avoidLiarIds.includes(id));
  const ordered = [...shuffle(preferredPool), ...shuffle(fallbackPool)];

  game.citizenWord = citizenWord;
  game.foolWord = game.mode === 'fool' ? foolWord : null;
  game.liarIds = ordered.slice(0, liarCount);
  game.firstSpeakerId = randomPick(players).id;
  game.timerEndsAt = Date.now() + game.durationSec * 1000;
  game.phase = 'discuss';
}

function getDistinctSubmissions(submissions) {
  const seen = new Map();
  for (const item of submissions) {
    const key = item.word.toLowerCase();
    if (!seen.has(key)) seen.set(key, item);
  }
  return [...seen.values()];
}

function finalizeCustomWords(game, players) {
  const distinct = getDistinctSubmissions(game.customSubmissions);
  if (game.mode === 'fool') {
    if (distinct.length < 2) {
      return { error: '바보 모드는 서로 다른 제시어가 최소 2개 이상 필요합니다!' };
    }
    const picked = shuffle(distinct).slice(0, 2);
    assignLiarRolesAndWords(game, players, picked[0].word, picked[1].word, []);
    return { changed: true };
  }

  if (distinct.length < 1) {
    return { error: '최소 1개 이상의 제시어가 제출되어야 시작할 수 있습니다!' };
  }
  const picked = randomPick(distinct);
  // In normal mode, avoid assigning the author of the chosen word as the liar when possible
  assignLiarRolesAndWords(game, players, picked.word, null, [picked.authorId]);
  return { changed: true };
}

function startLiar(players, config = {}) {
  if (players.length < 3) {
    return { error: '라이어 게임은 최소 3명 이상 필요합니다.' };
  }
  const mode = config.mode === 'fool' ? 'fool' : 'normal';
  const wordSource = config.wordSource === 'custom' ? 'custom' : 'pack';
  const durationSec = Math.max(60, Math.min(600, Number(config.durationSec) || 180));
  const maxLiars = Math.max(1, Math.min(2, Math.floor(players.length / 4) || 1));
  const liarCount = Math.min(maxLiars, Math.max(1, Number(config.liarCount) || 1));

  if (wordSource === 'custom') {
    const customTopic = String(config.customTopic || '').trim().slice(0, 20) || '직접 출제';
    return {
      game: {
        type: 'liar',
        phase: 'submit_words', // 'submit_words' | 'discuss' | 'vote' | 'reveal'
        mode,
        wordSource: 'custom',
        category: customTopic,
        liarCount,
        citizenWord: null,
        foolWord: null,
        liarIds: [],
        firstSpeakerId: null,
        durationSec,
        timerEndsAt: null,
        customSubmissions: [], // [{ authorId, word }]
        submittedPlayerIds: [],
        votes: {},
        liarGuess: ''
      }
    };
  }

  const catNames = Object.keys(LIAR_CATEGORIES);
  const chosenCat = config.category && LIAR_CATEGORIES[config.category]
    ? config.category
    : randomPick(catNames);
  const pair = randomPick(LIAR_CATEGORIES[chosenCat]);
  const [citizenWord, foolWord] = Math.random() < 0.5 ? pair : [pair[1], pair[0]];

  const game = {
    type: 'liar',
    phase: 'discuss',
    mode,
    wordSource: 'pack',
    category: chosenCat,
    liarCount,
    citizenWord: null,
    foolWord: null,
    liarIds: [],
    firstSpeakerId: null,
    durationSec,
    timerEndsAt: null,
    customSubmissions: [],
    submittedPlayerIds: [],
    votes: {},
    liarGuess: ''
  };
  assignLiarRolesAndWords(game, players, citizenWord, foolWord, []);
  return { game };
}

function handleLiarAction(game, player, action, players) {
  // Custom word submission phase
  if (action.action === 'submit_custom_word' && game.phase === 'submit_words') {
    const word = String(action.word || '').trim().slice(0, 24);
    if (!word) return { error: '제시어를 입력해주세요.' };

    // Replace previous single word if action.replace, else allow adding (up to 3 words per player)
    const myWords = game.customSubmissions.filter((s) => s.authorId === player.id);
    if (myWords.length >= 3) {
      return { error: '한 사람당 최대 3개까지 제출할 수 있습니다.' };
    }
    const alreadySame = myWords.some((s) => s.word.toLowerCase() === word.toLowerCase());
    if (alreadySame) {
      return { error: '이미 같은 단어를 제출했습니다.' };
    }

    game.customSubmissions.push({ authorId: player.id, word });
    if (!game.submittedPlayerIds.includes(player.id)) {
      game.submittedPlayerIds.push(player.id);
    }

    // Auto-start when every player has submitted at least 1 word AND enough distinct words exist
    const distinct = getDistinctSubmissions(game.customSubmissions);
    const minNeeded = game.mode === 'fool' ? 2 : 1;
    if (game.submittedPlayerIds.length >= players.length && distinct.length >= minNeeded) {
      return finalizeCustomWords(game, players);
    }
    return { changed: true };
  }

  if (action.action === 'start_with_custom_words' && player.isHost && game.phase === 'submit_words') {
    return finalizeCustomWords(game, players);
  }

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

  if (action.action === 'reveal' && player.isHost && game.phase !== 'submit_words') {
    game.phase = 'reveal';
    return { changed: true };
  }

  if (action.action === 'liar_guess' && game.phase === 'reveal' && game.liarIds.includes(player.id)) {
    game.liarGuess = String(action.guess || '').trim().slice(0, 24);
    return { changed: true };
  }

  return {};
}

function getLiarView(game, playerId) {
  const isLiar = game.liarIds.includes(playerId);
  const { counts, topIds } = tallyVotes(game.votes);
  const isReveal = game.phase === 'reveal';
  const distinctCount = getDistinctSubmissions(game.customSubmissions).length;
  const mySubmittedWords = game.customSubmissions
    .filter((s) => s.authorId === playerId)
    .map((s) => s.word);

  let myCard = null;
  if (game.phase !== 'submit_words') {
    if (game.mode === 'fool') {
      myCard = {
        roleLabel: '제시어 확인',
        isSecretLiar: false,
        word: isLiar ? game.foolWord : game.citizenWord,
        hint: '주제에 맞춰 자연스럽게 설명하세요. (바보 모드: 누군가는 다른 제시어를 받았습니다!)'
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
  }

  const caughtLiar = isReveal && topIds.some((id) => game.liarIds.includes(id));

  return {
    type: 'liar',
    phase: game.phase,
    mode: game.mode,
    wordSource: game.wordSource,
    category: game.category,
    firstSpeakerId: game.firstSpeakerId,
    timerEndsAt: game.timerEndsAt,
    mySubmittedWords,
    submittedPlayerIds: game.submittedPlayerIds,
    totalSubmissions: game.customSubmissions.length,
    distinctWordCount: distinctCount,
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
