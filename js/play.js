/**
 * Mystery Colleague Quiz — Player Controller (/play.html)
 * Minimal, mobile-first answer controller with Realtime sync & seamless reconnect.
 */
(function () {
  const { client, syncServerClock, getServerNowMs } = window.AppSupabase;
  const {
    escapeHtml,
    sortPeopleAlphabetically,
    checkConfigOrWarn,
    showToast
  } = window.AppUtils;

  const root = document.getElementById('play-root');
  const identityEl = document.getElementById('play-identity');
  const identityNameEl = document.getElementById('identity-name');
  const identityCodeEl = document.getElementById('identity-code');

  const STORAGE_PREFIX = 'mcq_player_session_';
  const LAST_CODE_KEY = 'mcq_last_join_code';

  const state = {
    session: null,
    quiz: null,
    player: null,
    people: [],       // Alphabetically sorted list of all people in the quiz
    myAnswers: [],    // All answers submitted by this player in this session
    channel: null,
    timerInterval: null,
    submitting: false,
    localExpired: false,
    lastRenderedKey: ''
  };

  function getSavedPlayer(joinCode) {
    try {
      const raw = localStorage.getItem(STORAGE_PREFIX + joinCode.toUpperCase());
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function savePlayer(joinCode, data) {
    try {
      const code = joinCode.toUpperCase();
      localStorage.setItem(STORAGE_PREFIX + code, JSON.stringify(data));
      localStorage.setItem(LAST_CODE_KEY, code);
    } catch {
      // Ignore storage quota errors in private browsing
    }
  }

  function clearSavedPlayer(joinCode) {
    try {
      if (joinCode) {
        localStorage.removeItem(STORAGE_PREFIX + joinCode.toUpperCase());
      }
      localStorage.removeItem(LAST_CODE_KEY);
    } catch {
      // Ignore
    }
  }

  async function init() {
    if (!checkConfigOrWarn(root)) return;
    await syncServerClock();

    const params = new URLSearchParams(window.location.search);
    const urlCode = (params.get('code') || '').trim().toUpperCase();
    const lastCode = localStorage.getItem(LAST_CODE_KEY) || '';
    const candidateCode = urlCode || lastCode;

    if (candidateCode) {
      const saved = getSavedPlayer(candidateCode);
      if (saved && saved.playerId && saved.reconnectToken) {
        const reconnected = await tryReconnect(candidateCode, saved);
        if (reconnected) return;
      }
    }

    renderJoinScreen(urlCode);
  }

  async function tryReconnect(joinCode, saved) {
    try {
      const { data: session, error: sErr } = await client
        .from('sessions')
        .select('*')
        .eq('join_code', joinCode)
        .maybeSingle();

      if (sErr || !session || session.status === 'ended') {
        clearSavedPlayer(joinCode);
        return false;
      }

      const { data: player, error: pErr } = await client
        .from('players')
        .select('*')
        .eq('id', saved.playerId)
        .eq('session_id', session.id)
        .eq('reconnect_token', saved.reconnectToken)
        .maybeSingle();

      if (pErr || !player) {
        clearSavedPlayer(joinCode);
        return false;
      }

      await enterSession(session, player);
      showToast(`Reconnected as ${player.name}`, 'info', 2500);
      return true;
    } catch (err) {
      console.error('Reconnect error:', err);
      return false;
    }
  }

  function renderJoinScreen(prefillCode = '', errorMsg = '') {
    stopTimerLoop();
    unsubscribeRealtime();
    identityEl.classList.add('hidden');

    root.innerHTML = `
      <div class="animate-in">
        <h1 class="play-title">Join Quiz</h1>
        <p class="play-subtitle">Enter your name and the game code shown on the main screen.</p>
        ${errorMsg ? `<div class="form-error">${escapeHtml(errorMsg)}</div>` : ''}
        <form id="join-form" autocomplete="off">
          <div class="field">
            <label for="player-name">Your Name</label>
            <input
              id="player-name"
              type="text"
              maxlength="40"
              placeholder="e.g. Alex"
              required
              autofocus
            />
          </div>
          <div class="field">
            <label for="join-code">Game Code</label>
            <input
              id="join-code"
              class="code-input"
              type="text"
              maxlength="8"
              placeholder="ABCDE"
              value="${escapeHtml(prefillCode)}"
              required
            />
          </div>
          <button id="join-submit-btn" type="submit" class="btn btn-primary btn-block play-submit-btn">
            Join Game
          </button>
        </form>
      </div>
    `;

    const form = document.getElementById('join-form');
    const codeInput = document.getElementById('join-code');
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });

    form.addEventListener('submit', handleJoinSubmit);
  }

  async function handleJoinSubmit(e) {
    e.preventDefault();
    const name = document.getElementById('player-name').value.trim();
    const joinCode = document.getElementById('join-code').value.trim().toUpperCase();
    const btn = document.getElementById('join-submit-btn');

    if (!name || !joinCode) return;

    btn.disabled = true;
    btn.textContent = 'Joining...';

    try {
      // 1. Find session
      const { data: session, error: sErr } = await client
        .from('sessions')
        .select('*')
        .eq('join_code', joinCode)
        .maybeSingle();

      if (sErr) throw sErr;
      if (!session) {
        renderJoinScreen(joinCode, 'Game code not found. Please check the code on the host screen.');
        return;
      }

      if (session.status === 'ended') {
        renderJoinScreen(joinCode, 'This game session has already ended.');
        return;
      }

      // 2. Check if this device already joined this session
      const saved = getSavedPlayer(joinCode);
      if (saved && saved.playerId && saved.reconnectToken) {
        const reconnected = await tryReconnect(joinCode, saved);
        if (reconnected) return;
      }

      // 3. Block late joining once the game has started
      if (session.status !== 'lobby') {
        renderJoinScreen(
          joinCode,
          'This game has already started. Late joining is not allowed.'
        );
        return;
      }

      // 4. Insert new player record
      const { data: player, error: pErr } = await client
        .from('players')
        .insert({
          session_id: session.id,
          name
        })
        .select('*')
        .single();

      if (pErr) {
        if (pErr.code === '23505') {
          renderJoinScreen(joinCode, 'That name is already taken in this session. Please choose another name.');
          return;
        }
        renderJoinScreen(joinCode, pErr.message || 'Could not join game.');
        return;
      }

      savePlayer(joinCode, {
        playerId: player.id,
        reconnectToken: player.reconnect_token,
        sessionId: session.id,
        name: player.name
      });

      await enterSession(session, player);
    } catch (err) {
      console.error('Join error:', err);
      renderJoinScreen(joinCode, err.message || 'Something went wrong while joining.');
    }
  }

  async function enterSession(session, player) {
    state.session = session;
    state.player = player;
    state.lastRenderedKey = '';

    // Update top bar identity
    identityNameEl.textContent = player.name;
    identityCodeEl.textContent = session.join_code;
    identityEl.classList.remove('hidden');

    // Load quiz metadata, people list (for dropdown), and this player's existing answers
    const [quizRes, peopleRes, answersRes] = await Promise.all([
      client.from('quizzes').select('*').eq('id', session.quiz_id).single(),
      client.from('people').select('id, name').eq('quiz_id', session.quiz_id),
      client
        .from('answers')
        .select('*')
        .eq('session_id', session.id)
        .eq('player_id', player.id)
    ]);

    if (quizRes.error) throw quizRes.error;
    if (peopleRes.error) throw peopleRes.error;
    if (answersRes.error) throw answersRes.error;

    state.quiz = quizRes.data;
    // Always sort alphabetically so dropdown ordering never hints at the answer
    state.people = sortPeopleAlphabetically(peopleRes.data || []);
    state.myAnswers = answersRes.data || [];

    // Touch last_seen_at silently
    client
      .from('players')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', player.id)
      .then(() => {});

    subscribeRealtime(session.id);
    renderCurrentState(true);
  }

  function subscribeRealtime(sessionId) {
    unsubscribeRealtime();

    state.channel = client
      .channel(`player-session-${sessionId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'sessions',
          filter: `id=eq.${sessionId}`
        },
        async (payload) => {
          const updated = payload.new;
          const roundChanged = state.session && updated.current_round_index !== state.session.current_round_index;
          state.session = updated;
          state.localExpired = false;

          if (roundChanged) {
            await refreshMyAnswers();
          }
          renderCurrentState(false);
        }
      )
      .subscribe();
  }

  function unsubscribeRealtime() {
    if (state.channel) {
      client.removeChannel(state.channel);
      state.channel = null;
    }
  }

  async function refreshSessionAndAnswers() {
    if (!state.session || !state.player) return;
    await syncServerClock();
    const [sRes, aRes] = await Promise.all([
      client.from('sessions').select('*').eq('id', state.session.id).maybeSingle(),
      client
        .from('answers')
        .select('*')
        .eq('session_id', state.session.id)
        .eq('player_id', state.player.id)
    ]);

    if (!sRes.error && sRes.data) {
      state.session = sRes.data;
      state.localExpired = false;
    }
    if (!aRes.error && aRes.data) {
      state.myAnswers = aRes.data;
    }
    renderCurrentState(false);
  }

  async function refreshMyAnswers() {
    if (!state.session || !state.player) return;
    const { data, error } = await client
      .from('answers')
      .select('*')
      .eq('session_id', state.session.id)
      .eq('player_id', state.player.id);
    if (!error && data) {
      state.myAnswers = data;
    }
  }

  function getRoundAnswers(roundIndex) {
    return state.myAnswers.filter(a => a.round_index === roundIndex);
  }

  function getTotalPersonalPoints() {
    const solved = new Map();
    state.myAnswers.filter(a => a.is_correct).forEach(a => {
      if (!solved.has(a.round_index)) {
        solved.set(a.round_index, Number(a.points_awarded || 0));
      }
    });
    let sum = 0;
    solved.forEach(pts => { sum += pts; });
    return sum;
  }

  function renderCurrentState(force = false) {
    const session = state.session;
    if (!session) return;

    const roundIndex = session.current_round_index;
    const clueNum = session.current_clue_number;
    const roundAnswers = getRoundAnswers(roundIndex);
    const correctAnswer = roundAnswers.find(a => a.is_correct);
    const currentClueAnswer = roundAnswers.find(a => a.clue_number === clueNum);
    const isPaused = session.timer_paused_remaining_ms !== null && session.timer_paused_remaining_ms !== undefined;

    // Determine effective expired state
    let isExpired = session.status === 'clue_expired' || state.localExpired;
    if (session.status === 'clue_active' && !isPaused && session.timer_ends_at) {
      const rem = new Date(session.timer_ends_at).getTime() - getServerNowMs();
      if (rem <= 0) {
        isExpired = true;
        state.localExpired = true;
      }
    }

    const renderKey = JSON.stringify({
      status: session.status,
      roundIndex,
      clueNum,
      isPaused,
      isExpired,
      solved: !!correctAnswer,
      answeredCurrent: !!currentClueAnswer,
      wrongCount: roundAnswers.filter(a => !a.is_correct).length
    });

    if (!force && renderKey === state.lastRenderedKey) {
      return;
    }
    state.lastRenderedKey = renderKey;
    stopTimerLoop();

    // 1. LOBBY
    if (session.status === 'lobby') {
      root.innerHTML = `
        <div class="status-box status-waiting animate-in">
          <div class="status-icon">&#9203;</div>
          <div class="status-heading">You're in, ${escapeHtml(state.player.name)}!</div>
          <p class="status-text">
            <span class="pulse-dot"></span>Waiting for the host to start <strong>${escapeHtml(state.quiz.title)}</strong>...
          </p>
          <button id="leave-game-btn" type="button" class="leave-link">Leave game</button>
        </div>
      `;
      document.getElementById('leave-game-btn').addEventListener('click', handleLeaveGame);
      return;
    }

    // 2. FINAL RESULTS OR ENDED
    if (session.status === 'results' || session.status === 'ended') {
      const totalPts = getTotalPersonalPoints();
      root.innerHTML = `
        <div class="status-box status-waiting animate-in">
          <div class="status-icon">&#127942;</div>
          <div class="status-heading">Quiz Complete!</div>
          <p class="status-text" style="margin-bottom: 14px;">
            Look at the main screen for the final results and leaderboard.
          </p>
          ${
            session.status === 'ended'
              ? `<p class="status-text" style="font-weight:700; margin-bottom:20px;">Your final score: ${totalPts} ${totalPts === 1 ? 'point' : 'points'}</p>
                 <button id="join-another-btn" type="button" class="btn btn-primary btn-block">Join Another Game</button>`
              : `<p class="muted small">Your personal total: ${totalPts} ${totalPts === 1 ? 'point' : 'points'}</p>`
          }
        </div>
      `;
      const joinAnotherBtn = document.getElementById('join-another-btn');
      if (joinAnotherBtn) {
        joinAnotherBtn.addEventListener('click', () => {
          clearSavedPlayer(session.join_code);
          state.session = null;
          state.player = null;
          renderJoinScreen('');
        });
      }
      return;
    }

    const totalRounds = (session.round_order || []).length;
    const roundDisplay = roundIndex + 1;

    // 3. ALREADY SOLVED THIS ROUND (stays on waiting screen for remaining clues & round reveal)
    if (correctAnswer) {
      const pts = Number(correctAnswer.points_awarded || 0);
      root.innerHTML = `
        <div class="animate-in">
          <div class="round-meta">
            <span class="badge badge-primary">Round ${roundDisplay} of ${totalRounds}</span>
            <span class="badge badge-success">Solved</span>
          </div>
          <div class="status-box status-correct">
            <div class="status-icon">&#10003;</div>
            <div class="status-heading">Correct! You scored ${pts} ${pts === 1 ? 'point' : 'points'}.</div>
            <p class="status-text">Waiting for the next round...</p>
          </div>
        </div>
      `;
      return;
    }

    // 4. ROUND REVEAL (and player did NOT get it right)
    if (session.status === 'round_reveal') {
      root.innerHTML = `
        <div class="animate-in">
          <div class="round-meta">
            <span class="badge badge-primary">Round ${roundDisplay} of ${totalRounds}</span>
            <span class="badge badge-neutral">Reveal</span>
          </div>
          <div class="status-box status-neutral">
            <div class="status-icon">&#128064;</div>
            <div class="status-heading">No points this round.</div>
            <p class="status-text">Waiting for the next round...</p>
          </div>
        </div>
      `;
      return;
    }

    // 5. CLUE 3 FINISHED (either answered wrong on Clue 3 OR timer expired on Clue 3)
    if (clueNum === 3 && (currentClueAnswer || isExpired)) {
      root.innerHTML = `
        <div class="animate-in">
          <div class="round-meta">
            <span class="badge badge-primary">Round ${roundDisplay} of ${totalRounds}</span>
            <span class="badge badge-neutral">Clue 3 of 3</span>
          </div>
          <div class="status-box status-incorrect">
            <div class="status-icon">&times;</div>
            <div class="status-heading">No points this round.</div>
            <p class="status-text">Waiting for the next round...</p>
          </div>
        </div>
      `;
      return;
    }

    // 6. SUBMITTED INCORRECT ANSWER FOR CLUE 1 OR 2
    if (currentClueAnswer && !currentClueAnswer.is_correct) {
      root.innerHTML = `
        <div class="animate-in">
          <div class="round-meta">
            <span class="badge badge-primary">Round ${roundDisplay} of ${totalRounds}</span>
            <span class="badge badge-accent">Clue ${clueNum} of 3</span>
          </div>
          <div class="status-box status-incorrect">
            <div class="status-icon">&times;</div>
            <div class="status-heading">Incorrect.</div>
            <p class="status-text">Wait for the next clue.</p>
          </div>
        </div>
      `;
      return;
    }

    // 7. TIMER EXPIRED ON CLUE 1 OR 2 WITHOUT SUBMITTING
    if (isExpired) {
      root.innerHTML = `
        <div class="animate-in">
          <div class="round-meta">
            <span class="badge badge-primary">Round ${roundDisplay} of ${totalRounds}</span>
            <span class="badge badge-warning">Clue ${clueNum} of 3</span>
          </div>
          <div class="status-box status-neutral">
            <div class="status-icon">&#9200;</div>
            <div class="status-heading">Time's up!</div>
            <p class="status-text">Wait for the next clue.</p>
          </div>
        </div>
      `;
      return;
    }

    // 8. ACTIVE QUESTION CONTROLLER (eligible to answer)
    const wrongIds = new Set(
      roundAnswers.filter(a => !a.is_correct).map(a => a.selected_person_id)
    );
    const availablePeople = state.people.filter(p => !wrongIds.has(p.id));

    const optionsHtml = [
      '<option value="" disabled selected>Select a colleague...</option>',
      ...availablePeople.map(
        p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`
      )
    ].join('');

    const pillsHtml = [1, 2, 3]
      .map(n => {
        const cls = n === clueNum ? 'active' : n < clueNum ? 'past' : '';
        return `<span class="clue-pill ${cls}"></span>`;
      })
      .join('');

    root.innerHTML = `
      <div class="animate-in">
        <div class="round-meta">
          <span class="badge badge-primary">Round ${roundDisplay} of ${totalRounds}</span>
          <div class="clue-pills" aria-label="Clue ${clueNum} of 3">${pillsHtml}</div>
        </div>

        <h2 class="play-title" style="margin-bottom:4px;">Clue ${clueNum} of 3</h2>
        <p class="play-subtitle" style="margin-bottom:14px;">
          ${isPaused ? 'Timer paused by host...' : 'Watch the main screen and choose your answer.'}
        </p>

        <div class="player-timer-bar" aria-hidden="true">
          <div id="player-timer-fill" class="player-timer-fill"></div>
        </div>

        <form id="answer-form">
          <div class="field">
            <label for="answer-select">Who is the mystery colleague?</label>
            <select
              id="answer-select"
              class="player-select"
              required
              ${isPaused ? 'disabled' : ''}
            >
              ${optionsHtml}
            </select>
          </div>
          <button
            id="answer-submit-btn"
            type="submit"
            class="btn btn-primary btn-block play-submit-btn"
            ${isPaused ? 'disabled' : ''}
          >
            ${isPaused ? 'Timer Paused' : 'Submit Answer'}
          </button>
        </form>
      </div>
    `;

    document.getElementById('answer-form').addEventListener('submit', handleAnswerSubmit);
    startTimerLoop();
  }

  function startTimerLoop() {
    stopTimerLoop();
    const session = state.session;
    if (!session || session.status !== 'clue_active') return;

    const fillEl = document.getElementById('player-timer-fill');
    const totalMs = (session.timer_duration_seconds || 20) * 1000;

    const updateBar = () => {
      if (!state.session || state.session.status !== 'clue_active') {
        stopTimerLoop();
        return;
      }

      let remainingMs = 0;
      if (state.session.timer_paused_remaining_ms !== null && state.session.timer_paused_remaining_ms !== undefined) {
        remainingMs = state.session.timer_paused_remaining_ms;
      } else if (state.session.timer_ends_at) {
        remainingMs = new Date(state.session.timer_ends_at).getTime() - getServerNowMs();
      }

      if (fillEl) {
        const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
        fillEl.style.width = `${pct}%`;
        fillEl.classList.remove('warning', 'danger');
        if (pct <= 25) fillEl.classList.add('danger');
        else if (pct <= 50) fillEl.classList.add('warning');
      }

      if (
        state.session.timer_paused_remaining_ms === null &&
        state.session.timer_ends_at &&
        remainingMs <= 0
      ) {
        state.localExpired = true;
        stopTimerLoop();
        renderCurrentState(false);
      }
    };

    updateBar();
    state.timerInterval = setInterval(updateBar, 200);
  }

  function stopTimerLoop() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  async function handleAnswerSubmit(e) {
    e.preventDefault();
    if (state.submitting) return;

    const selectEl = document.getElementById('answer-select');
    const submitBtn = document.getElementById('answer-submit-btn');
    const selectedPersonId = selectEl ? selectEl.value : '';

    if (!selectedPersonId) {
      showToast('Please select a name first.', 'warning');
      return;
    }

    state.submitting = true;
    selectEl.disabled = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting...';

    try {
      const { data, error } = await client
        .from('answers')
        .insert({
          session_id: state.session.id,
          player_id: state.player.id,
          // Trigger authoritatively overwrites person_id, is_correct, and points_awarded
          person_id: selectedPersonId,
          round_index: state.session.current_round_index,
          clue_number: state.session.current_clue_number,
          selected_person_id: selectedPersonId
        })
        .select('*')
        .single();

      if (error) {
        // Duplicate submit (e.g. double-tap) -> resync cleanly
        if (error.code === '23505') {
          await refreshMyAnswers();
          renderCurrentState(true);
          return;
        }
        showToast(error.message || 'Could not submit answer.', 'error');
        await refreshSessionAndAnswers();
        return;
      }

      state.myAnswers.push(data);
      renderCurrentState(true);
    } catch (err) {
      console.error('Submit error:', err);
      showToast('Network error — please check your connection.', 'error');
      await refreshSessionAndAnswers();
    } finally {
      state.submitting = false;
    }
  }

  async function handleLeaveGame() {
    if (!state.session || !state.player) return;
    if (state.session.status === 'lobby') {
      await client.from('players').delete().eq('id', state.player.id);
    }
    clearSavedPlayer(state.session.join_code);
    state.session = null;
    state.player = null;
    renderJoinScreen('');
  }

  // Resync when mobile browser wakes up from background or regains network
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.session) {
      refreshSessionAndAnswers();
    }
  });

  window.addEventListener('online', () => {
    if (state.session) {
      refreshSessionAndAnswers();
    }
  });

  init();
})();
