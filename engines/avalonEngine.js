const { shuffle } = require('./utils');

const AVALON_ROLES = {
  merlin: { id: 'merlin', name: '멀린', team: 'good', emoji: '🧙‍♂️', desc: '모드레드를 제외한 악의 세력을 모두 알고 있습니다. 암살당하지 않도록 정체를 숨기세요!' },
  percival: { id: 'percival', name: '퍼시벌', team: 'good', emoji: '🛡️', desc: '멀린과 모르가나 후보 2명을 봅니다. 진짜 멀린을 찾아 보호하세요!' },
  loyal: { id: 'loyal', name: '아서의 충직한 신하', team: 'good', emoji: '⚔️', desc: '선 진영 시민입니다. 원정 3회 성공을 이끌어내세요!' },
  assassin: { id: 'assassin', name: '암살자', team: 'evil', emoji: '🗡️', desc: '악의 세력입니다. 선 진영이 3승해도 마지막에 멀린을 맞히면 역전 승리합니다!' },
  morgana: { id: 'morgana', name: '모르가나', team: 'evil', emoji: '🔮', desc: '악의 세력입니다. 퍼시벌의 눈에 멀린처럼 보입니다!' },
  mordred: { id: 'mordred', name: '모드레드', team: 'evil', emoji: '👑', desc: '악의 세력입니다. 멀린의 눈에도 정체가 보이지 않습니다!' },
  oberon: { id: 'oberon', name: '오베론', team: 'evil', emoji: '👻', desc: '악의 세력이지만 다른 악 동료들과 서로 정체를 모릅니다!' },
  minion: { id: 'minion', name: '모드레드의 하수인', team: 'evil', emoji: '😈', desc: '악의 세력입니다. 원정을 방해해 실패 3회를 만들어내세요!' }
};

// Official 5~10 player config: [evilCount, questSizes[5], round4NeedsTwoFails]
const AVALON_TABLE = {
  5: { evil: 2, quests: [2, 3, 2, 3, 3], twoFailsR4: false },
  6: { evil: 2, quests: [2, 3, 4, 3, 4], twoFailsR4: false },
  7: { evil: 3, quests: [2, 3, 3, 4, 4], twoFailsR4: true },
  8: { evil: 3, quests: [3, 4, 4, 5, 5], twoFailsR4: true },
  9: { evil: 3, quests: [3, 4, 4, 5, 5], twoFailsR4: true },
  10: { evil: 4, quests: [3, 4, 4, 5, 5], twoFailsR4: true }
};

function startAvalon(players, config = {}) {
  const n = players.length;
  if (n < 5 || n > 10) {
    return { error: '아발론은 5~10명까지 플레이할 수 있습니다.' };
  }
  const spec = AVALON_TABLE[n];
  const goodCount = n - spec.evil;

  const usePercivalMorgana = config.percivalMorgana !== false;
  const useMordred = Boolean(config.mordred) && spec.evil >= 3;
  const useOberon = Boolean(config.oberon) && spec.evil >= 3;

  const goodRoles = ['merlin'];
  if (usePercivalMorgana && goodRoles.length < goodCount) goodRoles.push('percival');
  while (goodRoles.length < goodCount) goodRoles.push('loyal');

  const evilRoles = ['assassin'];
  if (usePercivalMorgana && evilRoles.length < spec.evil) evilRoles.push('morgana');
  if (useMordred && evilRoles.length < spec.evil) evilRoles.push('mordred');
  if (useOberon && evilRoles.length < spec.evil) evilRoles.push('oberon');
  while (evilRoles.length < spec.evil) evilRoles.push('minion');

  const allRoles = shuffle([...goodRoles, ...evilRoles]);
  const rolesByPlayer = {};
  players.forEach((p, i) => {
    rolesByPlayer[p.id] = allRoles[i];
  });

  const order = players.map((p) => p.id);

  return {
    game: {
      type: 'avalon',
      phase: 'team_select', // 'team_select' | 'team_vote' | 'quest_vote' | 'assassinate' | 'reveal'
      rolesByPlayer,
      questSizes: spec.quests,
      twoFailsR4: spec.twoFailsR4,
      round: 0, // 0..4
      rejectTrack: 0, // 0..4 (5 -> evil wins)
      leaderIdx: Math.floor(Math.random() * order.length),
      playerOrder: order,
      proposedTeam: [],
      teamVotes: {}, // playerId -> 'approve' | 'reject'
      lastTeamVoteResult: null,
      questVotes: {}, // memberId -> 'success' | 'fail'
      questResults: [], // [{ round, team, successCount, failCount, passed }]
      assassinatedId: null,
      winner: null, // 'good' | 'evil'
      winnerReason: ''
    }
  };
}

function getVisionForPlayer(game, playerId, players) {
  const roleId = game.rolesByPlayer[playerId];
  const role = AVALON_ROLES[roleId];
  const nameOf = (id) => players.find((p) => p.id === id)?.name || '?';

  if (roleId === 'merlin') {
    const visibleEvil = players
      .filter((p) => {
        const r = game.rolesByPlayer[p.id];
        return AVALON_ROLES[r].team === 'evil' && r !== 'mordred';
      })
      .map((p) => p.name);
    return {
      title: '🧙‍♂️ 멀린의 시야 (악의 세력)',
      names: visibleEvil,
      note: '모드레드가 게임에 있다면 시야에서 숨겨져 있습니다.'
    };
  }

  if (roleId === 'percival') {
    const candidates = players
      .filter((p) => game.rolesByPlayer[p.id] === 'merlin' || game.rolesByPlayer[p.id] === 'morgana')
      .map((p) => p.name);
    return {
      title: '🛡️ 퍼시벌의 시야 (멀린 후보)',
      names: shuffle(candidates),
      note: candidates.length > 1
        ? '이 중 한 명이 진짜 멀린, 다른 한 명이 모르가나입니다.'
        : '이 플레이어가 멀린입니다!'
    };
  }

  if (role.team === 'evil' && roleId !== 'oberon') {
    const teammates = players
      .filter((p) => {
        const r = game.rolesByPlayer[p.id];
        return p.id !== playerId && AVALON_ROLES[r].team === 'evil' && r !== 'oberon';
      })
      .map((p) => p.name);
    return {
      title: '😈 악의 세력 동료',
      names: teammates,
      note: '오베론이 있다면 서로 정체를 모릅니다.'
    };
  }

  return {
    title: roleId === 'oberon' ? '👻 외로운 오베론' : '⚔️ 시야 정보 없음',
    names: [],
    note: roleId === 'oberon'
      ? '다른 악의 세력 동료를 볼 수 없습니다. 원정 실패를 노리세요!'
      : '다른 사람의 정체를 모르는 상태에서 추리로 승리를 이끄세요!'
  };
}

function handleAvalonAction(game, player, action, players) {
  const leaderId = game.playerOrder[game.leaderIdx];
  const requiredSize = game.questSizes[game.round];

  // 1. Leader proposes quest team
  if (action.action === 'propose_team' && game.phase === 'team_select' && (player.id === leaderId || player.isHost)) {
    const team = Array.isArray(action.team)
      ? [...new Set(action.team)].filter((id) => game.playerOrder.includes(id))
      : [];
    if (team.length !== requiredSize) {
      return { error: `이번 라운드 원정대는 정확히 ${requiredSize}명을 선택해야 합니다.` };
    }
    game.proposedTeam = team;
    game.teamVotes = {};
    game.phase = 'team_vote';
    return { changed: true };
  }

  // 2. All players vote Approve / Reject on proposed team
  if (action.action === 'team_vote' && game.phase === 'team_vote') {
    const vote = action.vote === 'approve' ? 'approve' : 'reject';
    game.teamVotes[player.id] = vote;

    if (Object.keys(game.teamVotes).length >= players.length) {
      const approvals = Object.values(game.teamVotes).filter((v) => v === 'approve').length;
      const passed = approvals > players.length / 2;
      game.lastTeamVoteResult = {
        round: game.round + 1,
        team: [...game.proposedTeam],
        votes: { ...game.teamVotes },
        passed
      };

      if (passed) {
        game.rejectTrack = 0;
        game.questVotes = {};
        game.phase = 'quest_vote';
      } else {
        game.rejectTrack += 1;
        game.leaderIdx = (game.leaderIdx + 1) % game.playerOrder.length;
        game.proposedTeam = [];
        if (game.rejectTrack >= 5) {
          game.winner = 'evil';
          game.winnerReason = '원정대 구성이 5연속 부결되어 악의 세력이 승리했습니다!';
          game.phase = 'reveal';
        } else {
          game.phase = 'team_select';
        }
      }
    }
    return { changed: true };
  }

  // 3. Selected quest members vote Success / Fail
  if (action.action === 'quest_vote' && game.phase === 'quest_vote') {
    if (!game.proposedTeam.includes(player.id)) return {};
    const myTeam = AVALON_ROLES[game.rolesByPlayer[player.id]].team;
    const vote = myTeam === 'evil' && action.vote === 'fail' ? 'fail' : 'success';
    game.questVotes[player.id] = vote;

    if (Object.keys(game.questVotes).length >= game.proposedTeam.length) {
      const failCount = Object.values(game.questVotes).filter((v) => v === 'fail').length;
      const successCount = game.proposedTeam.length - failCount;
      const failsNeeded = game.round === 3 && game.twoFailsR4 ? 2 : 1;
      const passed = failCount < failsNeeded;

      game.questResults.push({
        round: game.round + 1,
        team: [...game.proposedTeam],
        successCount,
        failCount,
        passed
      });

      const goodWins = game.questResults.filter((r) => r.passed).length;
      const evilWins = game.questResults.filter((r) => !r.passed).length;

      if (evilWins >= 3) {
        game.winner = 'evil';
        game.winnerReason = '원정 3회 실패! 악의 세력이 승리했습니다!';
        game.phase = 'reveal';
      } else if (goodWins >= 3) {
        game.phase = 'assassinate';
      } else {
        game.round += 1;
        game.leaderIdx = (game.leaderIdx + 1) % game.playerOrder.length;
        game.proposedTeam = [];
        game.questVotes = {};
        game.phase = 'team_select';
      }
    }
    return { changed: true };
  }

  // 4. Assassin picks Merlin when Good wins 3 quests
  if (action.action === 'assassinate' && game.phase === 'assassinate') {
    const isAssassin = game.rolesByPlayer[player.id] === 'assassin';
    if (!isAssassin && !player.isHost) return {};
    const targetId = String(action.targetId || '');
    if (!game.rolesByPlayer[targetId]) return {};

    game.assassinatedId = targetId;
    if (game.rolesByPlayer[targetId] === 'merlin') {
      game.winner = 'evil';
      game.winnerReason = '🗡️ 암살자가 멀린을 정확히 찾아내 악의 세력이 역전 승리했습니다!';
    } else {
      game.winner = 'good';
      game.winnerReason = '⚔️ 멀린이 암살을 피했습니다! 선 진영 최종 승리!';
    }
    game.phase = 'reveal';
    return { changed: true };
  }

  return {};
}

function getAvalonView(game, playerId, players) {
  const myRoleId = game.rolesByPlayer[playerId];
  const myRole = AVALON_ROLES[myRoleId];
  const isReveal = game.phase === 'reveal';
  const leaderId = game.playerOrder[game.leaderIdx];
  const assassinId = players.find((p) => game.rolesByPlayer[p.id] === 'assassin')?.id || null;

  return {
    type: 'avalon',
    phase: game.phase,
    roleMeta: AVALON_ROLES,
    round: game.round,
    questSizes: game.questSizes,
    twoFailsR4: game.twoFailsR4,
    rejectTrack: game.rejectTrack,
    leaderId,
    proposedTeam: game.proposedTeam,
    questResults: game.questResults,
    lastTeamVoteResult: game.lastTeamVoteResult,
    myRole,
    myVision: getVisionForPlayer(game, playerId, players),
    myTeamVote: game.teamVotes[playerId] || null,
    teamVotedCount: Object.keys(game.teamVotes).length,
    isOnQuest: game.proposedTeam.includes(playerId),
    myQuestVote: game.questVotes[playerId] || null,
    questVotedCount: Object.keys(game.questVotes).length,
    isAssassin: playerId === assassinId,
    reveal: isReveal
      ? {
          rolesByPlayer: game.rolesByPlayer,
          assassinatedId: game.assassinatedId,
          winner: game.winner,
          winnerReason: game.winnerReason
        }
      : null
  };
}

module.exports = { AVALON_ROLES, startAvalon, handleAvalonAction, getAvalonView };
