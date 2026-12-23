/**
 * Three Clues — Shared Utilities, YouTube Embeds, Confetti & Game Statistics
 */
window.AppUtils = (function () {
  const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  function generateJoinCode(length = 5) {
    let code = '';
    const array = new Uint32Array(length);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(array);
      for (let i = 0; i < length; i++) {
        code += CODE_CHARS[array[i] % CODE_CHARS.length];
      }
    } else {
      for (let i = 0; i < length; i++) {
        code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      }
    }
    return code;
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shuffleArray(items) {
    const arr = items.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function sortPeopleAlphabetically(people) {
    return people.slice().sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  }

  function formatSeconds(ms) {
    const secs = Math.max(0, Math.ceil(ms / 1000));
    return String(secs);
  }

  function formatPlural(count, singular, plural) {
    return `${count} ${count === 1 ? singular : (plural || singular + 's')}`;
  }

  function formatNameList(names) {
    if (!names || names.length === 0) return '';
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} & ${names[1]}`;
    return `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
  }

  function getContrastTextColor(hex) {
    if (!hex || !/^#?[0-9a-fA-F]{6}$/.test(hex)) return '#ffffff';
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const yiq = (r * 299 + g * 587 + b * 114) / 1000;
    return yiq >= 150 ? '#0f172a' : '#ffffff';
  }

  function getYouTubeEmbedUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
      const url = new URL(rawUrl.trim());
      const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');
      let videoId = null;

      if (host === 'youtu.be') {
        videoId = url.pathname.slice(1).split('/')[0];
      } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
        if (url.pathname === '/watch') {
          videoId = url.searchParams.get('v');
        } else if (url.pathname.startsWith('/embed/')) {
          videoId = url.pathname.split('/embed/')[1].split('/')[0];
        } else if (url.pathname.startsWith('/shorts/')) {
          videoId = url.pathname.split('/shorts/')[1].split('/')[0];
        }
      }

      if (!videoId || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return null;

      let startSec = 0;
      const tParam = url.searchParams.get('t') || url.searchParams.get('start');
      if (tParam) {
        if (/^\d+$/.test(tParam)) {
          startSec = parseInt(tParam, 10);
        } else {
          const m = tParam.match(/(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i);
          if (m) {
            startSec =
              (parseInt(m[1] || '0', 10) * 3600) +
              (parseInt(m[2] || '0', 10) * 60) +
              parseInt(m[3] || '0', 10);
          }
        }
      }

      const embed = new URL(`https://www.youtube.com/embed/${videoId}`);
      embed.searchParams.set('rel', '0');
      if (startSec > 0) embed.searchParams.set('start', String(startSec));
      return embed.toString();
    } catch {
      return null;
    }
  }

  function getPlayUrl(joinCode) {
    const url = new URL('play.html', window.location.href);
    if (joinCode) {
      url.searchParams.set('code', joinCode);
    }
    return url.toString();
  }

  function showToast(message, type = 'info', durationMs = 3500) {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 250);
    }, durationMs);
  }

  function launchConfetti(durationMs = 2600) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    let canvas = document.getElementById('confetti-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'confetti-canvas';
      document.body.appendChild(canvas);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#6366f1', '#22d3ee', '#fbbf24', '#4ade80', '#f472b6', '#ffffff'];
    const particles = Array.from({ length: 110 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * canvas.height * 0.4,
      w: 7 + Math.random() * 6,
      h: 4 + Math.random() * 5,
      vx: (Math.random() - 0.5) * 4.5,
      vy: 3.2 + Math.random() * 4.8,
      rot: Math.random() * Math.PI * 2,
      vRot: (Math.random() - 0.5) * 0.2,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    const start = performance.now();
    function frame(now) {
      const elapsed = now - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const alpha = Math.max(0, 1 - Math.max(0, elapsed - durationMs * 0.65) / (durationMs * 0.35));
      ctx.globalAlpha = alpha;

      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.06;
        p.rot += p.vRot;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }

      if (elapsed < durationMs) {
        requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.remove();
      }
    }
    requestAnimationFrame(frame);
  }

  function checkConfigOrWarn(containerEl) {
    if (!window.AppSupabase || !window.AppSupabase.isConfigured) {
      if (containerEl) {
        containerEl.innerHTML = `
          <div class="config-warning card">
            <h2>Supabase Not Connected Yet</h2>
            <p>Open <code>js/config.js</code> and add your Supabase <strong>Project URL</strong> and <strong>Publishable / Anon Key</strong>, then refresh this page.</p>
            <p class="muted">See <code>README.md</code> for step-by-step setup instructions.</p>
          </div>
        `;
      }
      return false;
    }
    return true;
  }

  function computeFinalResults({ players, people, clues, answers, roundOrder }) {
    const totalRounds = roundOrder.length;
    const personById = new Map(people.map(p => [p.id, p]));
    const clueByPersonAndNum = new Map();
    clues.forEach(c => {
      clueByPersonAndNum.set(`${c.person_id}:${c.clue_number}`, c);
    });

    const playerRows = players.map(player => {
      const pAnswers = answers.filter(a => a.player_id === player.id);
      const correctAnswers = pAnswers.filter(a => a.is_correct);
      const solvedRounds = new Map();
      correctAnswers.forEach(a => {
        if (!solvedRounds.has(a.round_index)) {
          solvedRounds.set(a.round_index, a);
        }
      });

      let totalPoints = 0;
      let clue1Count = 0;
      let clue2Count = 0;
      let clue3Count = 0;

      solvedRounds.forEach(a => {
        totalPoints += Number(a.points_awarded || 0);
        if (a.clue_number === 1) clue1Count++;
        else if (a.clue_number === 2) clue2Count++;
        else if (a.clue_number === 3) clue3Count++;
      });

      const identifiedCount = solvedRounds.size;
      const missedCount = Math.max(0, totalRounds - identifiedCount);

      return {
        playerId: player.id,
        name: player.name,
        totalPoints,
        identifiedCount,
        clue1Count,
        clue2Count,
        clue3Count,
        missedCount,
        rank: 1
      };
    });

    playerRows.sort((a, b) => {
      if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
      if (b.identifiedCount !== a.identifiedCount) return b.identifiedCount - a.identifiedCount;
      if (b.clue1Count !== a.clue1Count) return b.clue1Count - a.clue1Count;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    for (let i = 0; i < playerRows.length; i++) {
      if (i > 0 && playerRows[i].totalPoints === playerRows[i - 1].totalPoints) {
        playerRows[i].rank = playerRows[i - 1].rank;
      } else {
        playerRows[i].rank = i + 1;
      }
    }

    const firstPlace = playerRows.filter(r => r.rank === 1);
    const secondPlace = playerRows.filter(r => r.rank === 2);
    const thirdPlace = playerRows.filter(r => r.rank === 3);

    const totalPlayers = players.length;
    const roundStats = roundOrder.map((personId, roundIndex) => {
      const person = personById.get(personId);
      const rAnswers = answers.filter(a => a.round_index === roundIndex);
      const solvedByPlayer = new Map();
      rAnswers.filter(a => a.is_correct).forEach(a => {
        if (!solvedByPlayer.has(a.player_id)) {
          solvedByPlayer.set(a.player_id, a.clue_number);
        }
      });

      let c1 = 0, c2 = 0, c3 = 0;
      solvedByPlayer.forEach(num => {
        if (num === 1) c1++;
        else if (num === 2) c2++;
        else if (num === 3) c3++;
      });
      const identified = solvedByPlayer.size;
      const missed = Math.max(0, totalPlayers - identified);
      const clue1Answers = rAnswers.filter(a => a.clue_number === 1);
      const clue1CorrectRate = totalPlayers > 0 ? c1 / totalPlayers : 0;
      const overallIdentifyRate = totalPlayers > 0 ? identified / totalPlayers : 0;
      const easeScore = totalPlayers > 0 ? (c1 * 3 + c2 * 2 + c3 * 1) / totalPlayers : 0;

      return {
        roundIndex,
        personId,
        personName: person ? person.name : 'Unknown',
        photoUrl: person ? person.photo_url : null,
        c1,
        c2,
        c3,
        identified,
        missed,
        clue1Submissions: clue1Answers.length,
        clue1CorrectRate,
        overallIdentifyRate,
        easeScore,
        clue1: clueByPersonAndNum.get(`${personId}:1`) || null
      };
    });

    const awards = [];

    if (totalPlayers > 0 && answers.length > 0) {
      const maxIdentified = Math.max(...playerRows.map(r => r.identifiedCount));
      if (maxIdentified > 0) {
        const winners = playerRows.filter(r => r.identifiedCount === maxIdentified);
        awards.push({
          id: 'master-detective',
          title: 'Master Detective',
          subtitle: 'Most people identified',
          winner: formatNameList(winners.map(w => w.name)),
          detail: `${maxIdentified} of ${totalRounds} ${totalRounds === 1 ? 'round' : 'rounds'} solved${winners.length > 1 ? ' (tied)' : ''}`
        });
      }

      const maxC1 = Math.max(...playerRows.map(r => r.clue1Count));
      if (maxC1 > 0) {
        const winners = playerRows.filter(r => r.clue1Count === maxC1);
        awards.push({
          id: 'first-clue-expert',
          title: 'First-Clue Expert',
          subtitle: 'Most correct guesses on Clue 1',
          winner: formatNameList(winners.map(w => w.name)),
          detail: `${formatPlural(maxC1, 'first-clue solve')}${winners.length > 1 ? ' (tied)' : ''}`
        });
      }

      if (roundStats.length > 0) {
        const maxPersonC1 = Math.max(...roundStats.map(r => r.c1));
        if (maxPersonC1 > 0) {
          const winners = roundStats.filter(r => r.c1 === maxPersonC1);
          const pct = Math.round((maxPersonC1 / totalPlayers) * 100);
          awards.push({
            id: 'most-recognisable',
            title: 'Most Recognisable',
            subtitle: 'Most often guessed on Clue 1',
            winner: formatNameList(winners.map(w => w.personName)),
            detail: `${formatPlural(maxPersonC1, 'player')} (${pct}%) on Clue 1${winners.length > 1 ? ' (tied)' : ''}`
          });
        }
      }

      if (roundStats.length >= 2) {
        const minIdentified = Math.min(...roundStats.map(r => r.identified));
        const candidates = roundStats.filter(r => r.identified === minIdentified);
        const minEase = Math.min(...candidates.map(r => r.easeScore));
        const winners = candidates.filter(r => Math.abs(r.easeScore - minEase) < 0.0001);
        if (minEase < 3) {
          const pct = Math.round((minIdentified / totalPlayers) * 100);
          awards.push({
            id: 'most-mysterious',
            title: 'Most Mysterious',
            subtitle: 'Hardest person to identify',
            winner: formatNameList(winners.map(w => w.personName)),
            detail: `Identified by ${formatPlural(minIdentified, 'player')} (${pct}%)${winners.length > 1 ? ' (tied)' : ''}`
          });
        }
      }

      const roundsWithClue1 = roundStats.filter(r => r.clue1);
      if (roundsWithClue1.length >= 2) {
        const minRate = Math.min(...roundsWithClue1.map(r => r.clue1CorrectRate));
        if (minRate < 1) {
          const hardest = roundsWithClue1.filter(r => Math.abs(r.clue1CorrectRate - minRate) < 0.0001);
          const pct = Math.round(minRate * 100);
          const first = hardest[0];
          const label = hardest.length === 1
            ? `"${first.clue1.question_text}" (${first.personName})`
            : `${hardest.length} clues tied (${formatNameList(hardest.map(h => h.personName))})`;
          awards.push({
            id: 'hardest-clue',
            title: 'Hardest First Clue',
            subtitle: 'Lowest Clue 1 correct rate',
            winner: label,
            detail: `${pct}% guessed correctly on Clue 1`
          });
        }
      }
    }

    return {
      leaderboard: playerRows,
      podium: { firstPlace, secondPlace, thirdPlace },
      roundStats,
      awards,
      totalRounds,
      totalPlayers
    };
  }

  return {
    generateJoinCode,
    escapeHtml,
    shuffleArray,
    sortPeopleAlphabetically,
    formatSeconds,
    formatPlural,
    formatNameList,
    getContrastTextColor,
    getYouTubeEmbedUrl,
    getPlayUrl,
    showToast,
    launchConfetti,
    checkConfigOrWarn,
    computeFinalResults
  };
})();
