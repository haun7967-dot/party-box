const { INSIDER_WORDS } = require('../data/insiderWords');
const { shuffle, randomPick, tallyVotes } = require('./utils');

function startInsider(players, config = {}) {
  if (players.length < 4) {
    return { error: '인사이더는 최소 4명 이상 필요합니다 (마스터1 + 인사이더1 + 시민2+).' };
  }
  const shuffled = shuffle(players.map((p) => p.id));
  const masterId = shuffled[0];
  const insiderId = shuffled[1];
  const word = randomPick(INSIDER_WORDS);
  const durationSec = Math.max(120, Math.min(600, Number(config.durationSec) || 300));
  const now = Date.now();

  return {
    game: {
      type: 'insider',
      phase: 'quiz', // 'quiz' | 'debate' | 'vote' | 'reveal'
      masterId,
      insiderId,
      word,
      durationSec,
      quizStartedAt: now,
      timerEndsAt: now + durationSec * 1000,
      solvedAt: null,
      solvedByName: null,
      timedOut: false,
      votes: {}
    }
  };
}

function handleInsiderAction(game, player, action, players) {
  const canControl = player.isHost || player.id === game.masterId;

  if (action.action === 'word_solved' && canControl && game.phase === 'quiz') {
    const now = Date.now();
    const elapsedSec = Math.max(45, Math.min(game.durationSec, Math.round((now - game.quizStartedAt) / 1000)));
    game.solvedAt = now;
    game.solvedByName = String(action.solverName || '').trim().slice(0, 16) || null;
    game.phase = 'debate';
    // Official sandglass flip: debate lasts as long as the quiz took!
    game.timerEndsAt = now + elapsedSec * 1000;
    return { changed: true };
  }

  if (action.action === 'quiz_timeout' && canControl && game.phase === 'quiz') {
    game.timedOut = true;
    game.phase = 'reveal';
    return { changed: true };
  }

  if (action.action === 'start_vote' && canControl && game.phase === 'debate') {
    game.phase = 'vote';
    return { changed: true };
  }

  if (action.action === 'cast_vote' && (game.phase === 'debate' || game.phase === 'vote')) {
    const targetId = String(action.targetId || '');
    if (targetId === game.masterId || !players.some((p) => p.id === targetId)) return {};
    game.votes[player.id] = targetId;
    if (game.phase === 'vote' && Object.keys(game.votes).length >= players.length) {
      game.phase = 'reveal';
    }
    return { changed: true };
  }

  if (action.action === 'reveal' && canControl) {
    game.phase = 'reveal';
    return { changed: true };
  }

  return {};
}

function getInsiderView(game, playerId) {
  const isMaster = playerId === game.masterId;
  const isInsider = playerId === game.insiderId;
  const isReveal = game.phase === 'reveal';
  const { counts, topIds } = tallyVotes(game.votes);

  let myCard;
  if (isMaster) {
    myCard = {
      role: 'master',
      roleLabel: '마스터 (출제자) 👑',
      word: game.word,
      hint: '정체가 공개된 진행자입니다! 질문에 "예 / 아니오 / 모르겠습니다"로만 답하세요.'
    };
  } else if (isInsider) {
    myCard = {
      role: 'insider',
      roleLabel: '인사이더 👁️',
      word: game.word,
      hint: '정답을 알고 있지만 정체를 숨겨야 합니다! 시간 내에 정답이 나오도록 은근히 유도하되, 너무 티 내지 마세요!'
    };
  } else {
    myCard = {
      role: 'common',
      roleLabel: '시민 🧑',
      word: null,
      hint: '마스터에게 예/아니오로 질문해 정답을 맞힌 뒤, 교묘하게 정답을 유도한 인사이더를 찾아내세요!'
    };
  }

  const caughtInsider = isReveal && !game.timedOut && topIds.includes(game.insiderId);

  return {
    type: 'insider',
    phase: game.phase,
    masterId: game.masterId,
    timerEndsAt: game.timerEndsAt,
    solvedByName: game.solvedByName,
    myCard,
    myVote: game.votes[playerId] || null,
    votedCount: Object.keys(game.votes).length,
    votedIds: Object.keys(game.votes),
    reveal: isReveal
      ? {
          word: game.word,
          masterId: game.masterId,
          insiderId: game.insiderId,
          timedOut: game.timedOut,
          voteCounts: counts,
          topIds,
          caughtInsider,
          winnerText: game.timedOut
            ? '⏰ 시간 초과! 전원 패배 (인사이더도 패배)'
            : caughtInsider
              ? '🎉 시민 & 마스터 승리! 인사이더를 색출했습니다!'
              : '👁️ 인사이더 단독 승리! 정체를 완벽히 숨겼습니다!'
        }
      : null
  };
}

module.exports = { startInsider, handleInsiderAction, getInsiderView };
