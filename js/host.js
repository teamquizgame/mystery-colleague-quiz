/**
 * Mystery Colleague Quiz — Host Presentation & Controller (/host.html)
 * Controls game progression, timers, QR lobby, answer reveals, and stepped results.
 */
(function () {
  const { client, syncServerClock, getServerNowMs } = window.AppSupabase;
  const {
    generateJoinCode,
    escapeHtml,
    shuffleArray,
    formatSeconds,
    formatPlural,
    getContrastTextColor,
    getYouTubeEmbedUrl,
    getPlayUrl,
    showToast,
    checkConfigOrWarn,
    computeFinalResults
  } = window.AppUtils;

  const stageEl = document.getElementById('host-stage');
  const topbarMetaEl = document.getElementById('host-topbar-meta');
  const HOST_SESSION_KEY = 'mcq_active_host_session_id';

  const state = {
    quizzes: [],
    selectedQuizId: null,
    session: null,
    quiz: null,
    people: [],
    clues: [],
    players: [],
    answers: [],
    channel: null,
    timerInterval: null,
    expiringLock: false,
    busy: false
  };

  async function init() {
    if (!checkConfigOrWarn(stageEl)) return;
    await syncServerClock();

    // Resume active host session if page was refreshed
    const params = new URLSearchParams(window.location.search);
    const resumeId = params.get('session') || sessionStorage.getItem(HOST_SESSION_KEY);
    if (resumeId) {
      const resumed = await tryResumeSession(resumeId);
      if (resumed) return;
    }

    await loadSetupView();
  }

  async function tryResumeSession(sessionId) {
    const { data: session, error } = await client
      .from('sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();

    if (error || !session || session.status === 'ended') {
      sessionStorage.removeItem(HOST_SESSION_KEY);
      return false;
    }

    await enterSession(session);
    return true;
  }

  async function loadSetupView() {
    stopTimerLoop();
    unsubscribeRealtime();
    state.session = null;
    sessionStorage.removeItem(HOST_SESSION_KEY);
    updateTopbar();

    const { data: quizzes, error } = await client
      .from('quizzes')
      .select('*, people(id, clues(id))')
      .order('created_at', { ascending: false });

    if (error) {
      stageEl.innerHTML = `<div class="card setup-card"><p>Failed to load quizzes: ${escapeHtml(error.message)}</p></div>`;
      return;
    }

    state.quizzes = quizzes || [];
    if (state.quizzes.length > 0 && !state.selectedQuizId) {
      state.selectedQuizId = state.quizzes[0].id;
    }

    renderSetupView();
  }

  function renderSetupView() {
    if (state.quizzes.length === 0) {
      stageEl.innerHTML = `
        <div class="card setup-card animate-in">
          <h1>No Quizzes Found</h1>
          <p class="muted">Create your first team quiz in the Admin panel (or run <code>supabase/seed.sql</code> for the sample quiz).</p>
          <a href="admin.html" class="btn btn-primary btn-lg">Open Quiz Admin</a>
        </div>
      `;
      return;
    }

    const selected = state.quizzes.find(q => q.id === state.selectedQuizId) || state.quizzes[0];
    state.selectedQuizId = selected.id;
    const peopleCount = (selected.people || []).length;
    const incompletePeople = (selected.people || []).filter(p => (p.clues || []).length < 3).length;
    const canStart = peopleCount >= 2 && incompletePeople === 0;

    stageEl.innerHTML = `
      <div class="card setup-card animate-in">
        <h1>Host a Quiz Session</h1>
        <p class="muted" style="margin-bottom:24px;">Choose a quiz to generate a fresh join code and QR code for your team.</p>

        <div class="field">
          <label for="quiz-select" style="color:#e2e8f0;">Select Quiz</label>
          <select id="quiz-select">
            ${state.quizzes
              .map(
                q =>
                  `<option value="${escapeHtml(q.id)}" ${q.id === selected.id ? 'selected' : ''}>${escapeHtml(q.title)} (${(q.people || []).length} colleagues)</option>`
              )
              .join('')}
          </select>
        </div>

        <div class="quiz-summary-box">
          <div style="font-weight:700; font-size:1.05rem; margin-bottom:6px;">${escapeHtml(selected.title)}</div>
          ${selected.description ? `<p class="muted small" style="margin-bottom:10px;">${escapeHtml(selected.description)}</p>` : ''}
          <div class="small" style="display:flex; flex-wrap:wrap; gap:14px; color:#cbd5e1;">
            <span><strong>Rounds:</strong> ${peopleCount}</span>
            <span><strong>Order:</strong> ${selected.randomize_order ? 'Randomised' : 'Fixed'}</span>
            <span><strong>Timers:</strong> ${selected.timer_clue_1}s / ${selected.timer_clue_2}s / ${selected.timer_clue_3}s</span>
            <span><strong>Points:</strong> ${selected.points_clue_1} / ${selected.points_clue_2} / ${selected.points_clue_3}</span>
          </div>
          ${
            !canStart
              ? `<p style="color:#fca5a5; margin:10px 0 0; font-size:0.88rem; font-weight:600;">
                  ${peopleCount < 2 ? 'A quiz needs at least 2 people before hosting.' : `${formatPlural(incompletePeople, 'person', 'people')} missing all 3 clues. Complete them in Admin first.`}
                </p>`
              : ''
          }
        </div>

        <button id="create-session-btn" class="btn btn-primary btn-lg btn-block" ${canStart ? '' : 'disabled'}>
          Create Game Session
        </button>
      </div>
    `;

    document.getElementById('quiz-select').addEventListener('change', (e) => {
      state.selectedQuizId = e.target.value;
      renderSetupView();
    });

    document.getElementById('create-session-btn').addEventListener('click', handleCreateSession);
  }

  async function handleCreateSession() {
    if (state.busy) return;
    state.busy = true;
    const btn = document.getElementById('create-session-btn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Creating Session...';
    }

    try {
      const { data: quiz, error: qErr } = await client
        .from('quizzes')
        .select('*')
        .eq('id', state.selectedQuizId)
        .single();
      if (qErr) throw qErr;

      const { data: people, error: pErr } = await client
        .from('people')
        .select('id, sort_order')
        .eq('quiz_id', quiz.id)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });
      if (pErr) throw pErr;

      const orderedIds = quiz.randomize_order
        ? shuffleArray(people.map(p => p.id))
        : people.map(p => p.id);

      // Generate unique join code (retry up to 5 times on collision)
      let session = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        const joinCode = generateJoinCode(5);
        const { data, error } = await client
          .from('sessions')
          .insert({
            quiz_id: quiz.id,
            join_code: joinCode,
            status: 'lobby',
            round_order: orderedIds,
            current_round_index: 0,
            current_clue_number: 1,
            timer_duration_seconds: quiz.timer_clue_1
          })
          .select('*')
          .single();

        if (!error && data) {
          session = data;
          break;
        }
        if (error && error.code !== '23505') throw error;
      }

      if (!session) throw new Error('Could not generate a unique join code.');

      await enterSession(session);
    } catch (err) {
      console.error('Create session error:', err);
      showToast(err.message || 'Failed to create session.', 'error');
      renderSetupView();
    } finally {
      state.busy = false;
    }
  }

  async function enterSession(session) {
    state.session = session;
    sessionStorage.setItem(HOST_SESSION_KEY, session.id);

    const [quizRes, peopleRes, playersRes, answersRes] = await Promise.all([
      client.from('quizzes').select('*').eq('id', session.quiz_id).single(),
      client
        .from('people')
        .select('*')
        .eq('quiz_id', session.quiz_id)
        .order('sort_order', { ascending: true }),
      client
        .from('players')
        .select('*')
        .eq('session_id', session.id)
        .order('joined_at', { ascending: true }),
      client.from('answers').select('*').eq('session_id', session.id)
    ]);

    if (quizRes.error) throw quizRes.error;
    state.quiz = quizRes.data;
    state.people = peopleRes.data || [];
    state.players = playersRes.data || [];
    state.answers = answersRes.data || [];

    const personIds = state.people.map(p => p.id);
    if (personIds.length > 0) {
      const { data: clues, error: cErr } = await client
        .from('clues')
        .select('*')
        .in('person_id', personIds)
        .order('clue_number', { ascending: true });
      if (cErr) throw cErr;
      state.clues = clues || [];
    } else {
      state.clues = [];
    }

    subscribeRealtime(session.id);
    updateTopbar();
    renderSessionView();
  }

  function updateTopbar() {
    if (!state.session) {
      topbarMetaEl.innerHTML = `
        <a href="admin.html" class="btn btn-sm btn-secondary" style="background:#1e293b; color:#e2e8f0; border-color:#334155;">Manage Quizzes</a>
      `;
      return;
    }
    topbarMetaEl.innerHTML = `
      <span class="join-pill">Join Code: <strong>${escapeHtml(state.session.join_code)}</strong></span>
      <span class="join-pill">${formatPlural(state.players.length, 'Player')}</span>
    `;
  }

  function subscribeRealtime(sessionId) {
    unsubscribeRealtime();

    state.channel = client
      .channel(`host-session-${sessionId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'sessions', filter: `id=eq.${sessionId}` },
        (payload) => {
          state.session = payload.new;
          state.expiringLock = false;
          renderSessionView();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'players', filter: `session_id=eq.${sessionId}` },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            if (!state.players.some(p => p.id === payload.new.id)) {
              state.players.push(payload.new);
            }
          } else if (payload.eventType === 'DELETE') {
            state.players = state.players.filter(p => p.id !== payload.old.id);
          } else if (payload.eventType === 'UPDATE') {
            state.players = state.players.map(p => (p.id === payload.new.id ? payload.new : p));
          }
          updateTopbar();
          if (state.session && state.session.status === 'lobby') {
            renderLobbyView();
          } else if (state.session && (state.session.status === 'clue_active' || state.session.status === 'clue_expired')) {
            updateLiveCountersOnly();
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'answers', filter: `session_id=eq.${sessionId}` },
        (payload) => {
          if (!state.answers.some(a => a.id === payload.new.id)) {
            state.answers.push(payload.new);
          }
          if (state.session && (state.session.status === 'clue_active' || state.session.status === 'clue_expired')) {
            updateLiveCountersOnly();
          } else if (state.session && state.session.status === 'round_reveal') {
            renderRevealView();
          }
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

  function renderSessionView() {
    stopTimerLoop();
    updateTopbar();

    if (!state.session) {
      loadSetupView();
      return;
    }

    switch (state.session.status) {
      case 'lobby':
        renderLobbyView();
        break;
      case 'clue_active':
      case 'clue_expired':
        renderGameplayView();
        break;
      case 'round_reveal':
        renderRevealView();
        break;
      case 'results':
        renderResultsView();
        break;
      case 'ended':
        renderEndedView();
        break;
    }
  }

  // --------------------------------------------------------------------------
  // 1. LOBBY VIEW
  // --------------------------------------------------------------------------
  function renderLobbyView() {
    const playUrl = getPlayUrl(state.session.join_code);

    stageEl.innerHTML = `
      <div class="lobby-grid animate-in">
        <section class="card lobby-join-panel">
          <span class="badge badge-primary">Join on your phone</span>
          <div class="join-code-display">${escapeHtml(state.session.join_code)}</div>
          <div id="lobby-qr" class="qr-box"></div>
          <div class="join-url-text">${escapeHtml(playUrl)}</div>
        </section>

        <section class="card lobby-players-panel">
          <div>
            <div class="lobby-players-header">
              <div>
                <h1 style="margin-bottom:4px; font-size:1.85rem;">${escapeHtml(state.quiz.title)}</h1>
                <p class="muted" style="margin-bottom:0;">
                  ${formatPlural(state.session.round_order.length, 'round')} &middot;
                  Points: ${state.quiz.points_clue_1} / ${state.quiz.points_clue_2} / ${state.quiz.points_clue_3}
                </p>
              </div>
              <span class="player-count-badge">${formatPlural(state.players.length, 'Player')}</span>
            </div>

            <div class="player-chips">
              ${
                state.players.length === 0
                  ? '<p class="muted" style="font-size:1.1rem;">Waiting for players to scan the QR code or enter the join code...</p>'
                  : state.players
                      .map(p => `<div class="player-chip">${escapeHtml(p.name)}</div>`)
                      .join('')
              }
            </div>
          </div>

          <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
            <button id="cancel-session-btn" class="btn btn-secondary" style="background:#0f172a; color:#cbd5e1; border-color:#334155;">
              Cancel Session
            </button>
            <button id="start-game-btn" class="btn btn-primary btn-lg" ${state.players.length === 0 ? 'disabled' : ''}>
              Start Game &rarr;
            </button>
          </div>
        </section>
      </div>
    `;

    // Render crisp SVG QR code
    const qrContainer = document.getElementById('lobby-qr');
    if (window.qrcode && qrContainer) {
      const qr = window.qrcode(0, 'M');
      qr.addData(playUrl);
      qr.make();
      qrContainer.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 0 });
    } else if (qrContainer) {
      qrContainer.innerHTML = '<span style="color:#0f172a; font-size:0.85rem;">QR unavailable offline</span>';
    }

    document.getElementById('start-game-btn').addEventListener('click', () => {
      startClue(0, 1);
    });

    document.getElementById('cancel-session-btn').addEventListener('click', async () => {
      if (!confirm('Cancel this lobby and return to quiz selection?')) return;
      await client.from('sessions').update({ status: 'ended' }).eq('id', state.session.id);
      loadSetupView();
    });
  }

  // --------------------------------------------------------------------------
  // 2. GAMEPLAY VIEW (CLUE ACTIVE / EXPIRED)
  // --------------------------------------------------------------------------
  function getCurrentClueCounts() {
    const roundIdx = state.session.current_round_index;
    const clueNum = state.session.current_clue_number;
    const roundAnswers = state.answers.filter(a => a.round_index === roundIdx);

    // Players who already answered correctly on an EARLIER clue in this round are not eligible for this clue
    const solvedBeforeThisClue = new Set(
      roundAnswers
        .filter(a => a.is_correct && a.clue_number < clueNum)
        .map(a => a.player_id)
    );

    const eligiblePlayers = state.players.filter(p => !solvedBeforeThisClue.has(p.id));
    const eligibleIds = new Set(eligiblePlayers.map(p => p.id));

    const submittedThisClue = new Set(
      roundAnswers
        .filter(a => a.clue_number === clueNum && eligibleIds.has(a.player_id))
        .map(a => a.player_id)
    );

    const solvedAnyThisRound = new Set(
      roundAnswers.filter(a => a.is_correct).map(a => a.player_id)
    );

    return {
      eligibleCount: eligiblePlayers.length,
      submittedCount: submittedThisClue.size,
      allAnswered: eligiblePlayers.length > 0 && submittedThisClue.size >= eligiblePlayers.length,
      allPlayersSolvedRound: state.players.length > 0 && solvedAnyThisRound.size >= state.players.length
    };
  }

  function renderClueMedia(clue) {
    if (!clue) return '';
    if (clue.clue_type === 'colour') {
      const hex = clue.colour_hex || '#4f46e5';
      const contrast = getContrastTextColor(hex);
      return `
        <div class="clue-media-wrap">
          <div class="clue-colour-swatch" style="background:${escapeHtml(hex)}; color:${contrast};">
            ${escapeHtml(hex.toUpperCase())}
          </div>
        </div>
      `;
    }
    if (clue.clue_type === 'image' && clue.media_url) {
      return `
        <div class="clue-media-wrap">
          <img class="clue-media-image" src="${escapeHtml(clue.media_url)}" alt="Clue visual" />
        </div>
      `;
    }
    if (clue.clue_type === 'audio' && clue.media_url) {
      return `
        <div class="clue-media-wrap">
          <audio class="clue-media-audio" controls preload="auto" src="${escapeHtml(clue.media_url)}"></audio>
        </div>
      `;
    }
    if (clue.clue_type === 'video' && clue.media_url) {
      const ytUrl = getYouTubeEmbedUrl(clue.media_url);
      if (ytUrl) {
        return `
          <div class="clue-media-wrap">
            <iframe
              class="clue-media-video"
              src="${escapeHtml(ytUrl)}"
              title="YouTube video clue"
              style="aspect-ratio:16/9; border:0;"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowfullscreen
            ></iframe>
          </div>
        `;
      }
      return `
        <div class="clue-media-wrap">
          <video class="clue-media-video" controls playsinline preload="auto" src="${escapeHtml(clue.media_url)}"></video>
        </div>
      `;
    }
    return '';
  }

  function renderGameplayView() {
    const s = state.session;
    const roundIdx = s.current_round_index;
    const clueNum = s.current_clue_number;
    const totalRounds = s.round_order.length;
    const mysteryPersonId = s.round_order[roundIdx];
    const clue = state.clues.find(c => c.person_id === mysteryPersonId && c.clue_number === clueNum);

    const isPaused = s.timer_paused_remaining_ms !== null && s.timer_paused_remaining_ms !== undefined;
    const isExpired = s.status === 'clue_expired';
    const counts = getCurrentClueCounts();
    const ptsForClue =
      clueNum === 1
        ? state.quiz.points_clue_1
        : clueNum === 2
        ? state.quiz.points_clue_2
        : state.quiz.points_clue_3;

    let bannerHtml = '';
    if (counts.allPlayersSolvedRound) {
      bannerHtml = `<div id="host-status-banner" class="host-banner host-banner-success">Everyone has identified the mystery colleague! Ready to reveal the answer.</div>`;
    } else if (counts.allAnswered) {
      bannerHtml = `<div id="host-status-banner" class="host-banner host-banner-success">All eligible players have submitted! You can advance immediately.</div>`;
    } else if (isExpired) {
      bannerHtml = `<div id="host-status-banner" class="host-banner host-banner-warning">Time has expired! Advance to the next step when ready.</div>`;
    } else if (isPaused) {
      bannerHtml = `<div id="host-status-banner" class="host-banner host-banner-info">Timer is paused. Players cannot submit until you resume.</div>`;
    } else {
      bannerHtml = `<div id="host-status-banner" class="host-banner hidden"></div>`;
    }

    stageEl.innerHTML = `
      <div class="animate-in">
        <div class="gameplay-header">
          <div class="round-clue-badges">
            <span class="big-badge big-badge-round">Round ${roundIdx + 1} of ${totalRounds}</span>
            <span class="big-badge big-badge-clue">Clue ${clueNum} of 3 &middot; ${ptsForClue} pts</span>
          </div>

          <div class="live-counters">
            <div class="counter-pill">
              <div id="counter-submitted" class="counter-value">${counts.submittedCount} / ${counts.eligibleCount}</div>
              <div class="counter-label">Answered / Eligible</div>
            </div>
            <div id="host-timer-circle" class="timer-circle ${isPaused ? 'paused' : isExpired ? 'danger' : ''}">
              ${isExpired ? '0' : '--'}
            </div>
          </div>
        </div>

        ${bannerHtml}

        <section class="card clue-stage-card">
          <h1 class="clue-question-text">${escapeHtml(clue ? clue.question_text : 'Clue not found')}</h1>
          ${renderClueMedia(clue)}
        </section>

        <div class="host-controls">
          <div class="host-controls-group">
            ${
              !isExpired
                ? `<button id="pause-resume-btn" class="btn btn-secondary" style="background:#0f172a; color:#f8fafc; border-color:#475569;">
                    ${isPaused ? 'Resume Timer' : 'Pause Timer'}
                  </button>
                  <button id="skip-timer-btn" class="btn btn-secondary" style="background:#0f172a; color:#f8fafc; border-color:#475569;">
                    Skip Timer
                  </button>`
                : ''
            }
            <button id="end-game-btn" class="btn btn-ghost" style="color:#fca5a5;">
              End Game
            </button>
          </div>

          <div class="host-controls-group">
            ${
              clueNum < 3 && !counts.allPlayersSolvedRound
                ? `<button id="next-clue-btn" class="btn btn-primary btn-lg">Start Clue ${clueNum + 1} &rarr;</button>`
                : ''
            }
            <button id="reveal-answer-btn" class="btn ${clueNum === 3 || counts.allPlayersSolvedRound ? 'btn-primary btn-lg' : 'btn-accent'}">
              Reveal Answer
            </button>
          </div>
        </div>
      </div>
    `;

    const pauseBtn = document.getElementById('pause-resume-btn');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', isPaused ? handleResumeTimer : handlePauseTimer);
    }
    const skipBtn = document.getElementById('skip-timer-btn');
    if (skipBtn) {
      skipBtn.addEventListener('click', handleSkipTimer);
    }
    const nextClueBtn = document.getElementById('next-clue-btn');
    if (nextClueBtn) {
      nextClueBtn.addEventListener('click', () => startClue(roundIdx, clueNum + 1));
    }
    document.getElementById('reveal-answer-btn').addEventListener('click', handleRevealAnswer);
    document.getElementById('end-game-btn').addEventListener('click', handleEndGame);

    if (!isExpired) {
      startTimerLoop();
    }
  }

  function updateLiveCountersOnly() {
    const counts = getCurrentClueCounts();
    const counterEl = document.getElementById('counter-submitted');
    if (counterEl) {
      counterEl.textContent = `${counts.submittedCount} / ${counts.eligibleCount}`;
    }

    const bannerEl = document.getElementById('host-status-banner');
    if (bannerEl) {
      if (counts.allPlayersSolvedRound) {
        bannerEl.className = 'host-banner host-banner-success';
        bannerEl.textContent = 'Everyone has identified the mystery colleague! Ready to reveal the answer.';
      } else if (counts.allAnswered) {
        bannerEl.className = 'host-banner host-banner-success';
        bannerEl.textContent = 'All eligible players have submitted! You can advance immediately.';
      }
    }
  }

  function startTimerLoop() {
    stopTimerLoop();
    const circleEl = document.getElementById('host-timer-circle');

    const tick = async () => {
      const s = state.session;
      if (!s || s.status !== 'clue_active') {
        stopTimerLoop();
        return;
      }

      const isPaused = s.timer_paused_remaining_ms !== null && s.timer_paused_remaining_ms !== undefined;
      let remainingMs = 0;

      if (isPaused) {
        remainingMs = s.timer_paused_remaining_ms;
      } else if (s.timer_ends_at) {
        remainingMs = new Date(s.timer_ends_at).getTime() - getServerNowMs();
      }

      if (circleEl) {
        circleEl.textContent = formatSeconds(remainingMs);
        circleEl.classList.remove('warning', 'danger', 'paused');
        if (isPaused) {
          circleEl.classList.add('paused');
        } else if (remainingMs <= 5000) {
          circleEl.classList.add('danger');
        } else if (remainingMs <= 10000) {
          circleEl.classList.add('warning');
        }
      }

      if (!isPaused && s.timer_ends_at && remainingMs <= 0 && !state.expiringLock) {
        state.expiringLock = true;
        stopTimerLoop();
        await client
          .from('sessions')
          .update({
            status: 'clue_expired',
            timer_ends_at: null,
            timer_paused_remaining_ms: null
          })
          .eq('id', s.id);
      }
    };

    tick();
    state.timerInterval = setInterval(tick, 200);
  }

  function stopTimerLoop() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  async function startClue(roundIndex, clueNumber) {
    if (state.busy) return;
    state.busy = true;
    try {
      await syncServerClock();
      const durationSec =
        clueNumber === 1
          ? state.quiz.timer_clue_1
          : clueNumber === 2
          ? state.quiz.timer_clue_2
          : state.quiz.timer_clue_3;

      const endsAt = new Date(getServerNowMs() + durationSec * 1000).toISOString();

      const { data, error } = await client
        .from('sessions')
        .update({
          status: 'clue_active',
          current_round_index: roundIndex,
          current_clue_number: clueNumber,
          timer_duration_seconds: durationSec,
          timer_ends_at: endsAt,
          timer_paused_remaining_ms: null
        })
        .eq('id', state.session.id)
        .select('*')
        .single();

      if (error) throw error;
      state.session = data;
      renderSessionView();
    } catch (err) {
      showToast(err.message || 'Could not start clue.', 'error');
    } finally {
      state.busy = false;
    }
  }

  async function handlePauseTimer() {
    const s = state.session;
    if (!s || !s.timer_ends_at) return;
    const remainingMs = Math.max(1000, new Date(s.timer_ends_at).getTime() - getServerNowMs());
    const { data, error } = await client
      .from('sessions')
      .update({
        timer_ends_at: null,
        timer_paused_remaining_ms: Math.round(remainingMs)
      })
      .eq('id', s.id)
      .select('*')
      .single();

    if (!error && data) {
      state.session = data;
      renderSessionView();
    }
  }

  async function handleResumeTimer() {
    const s = state.session;
    if (!s || s.timer_paused_remaining_ms === null) return;
    await syncServerClock();
    const endsAt = new Date(getServerNowMs() + s.timer_paused_remaining_ms).toISOString();
    const { data, error } = await client
      .from('sessions')
      .update({
        timer_ends_at: endsAt,
        timer_paused_remaining_ms: null
      })
      .eq('id', s.id)
      .select('*')
      .single();

    if (!error && data) {
      state.session = data;
      renderSessionView();
    }
  }

  async function handleSkipTimer() {
    const { data, error } = await client
      .from('sessions')
      .update({
        status: 'clue_expired',
        timer_ends_at: null,
        timer_paused_remaining_ms: null
      })
      .eq('id', state.session.id)
      .select('*')
      .single();

    if (!error && data) {
      state.session = data;
      renderSessionView();
    }
  }

  async function handleRevealAnswer() {
    const { data, error } = await client
      .from('sessions')
      .update({
        status: 'round_reveal',
        timer_ends_at: null,
        timer_paused_remaining_ms: null
      })
      .eq('id', state.session.id)
      .select('*')
      .single();

    if (!error && data) {
      state.session = data;
      renderSessionView();
    }
  }

  async function handleEndGame() {
    if (!confirm('End the quiz now and go to the final results presentation?')) return;
    const { data, error } = await client
      .from('sessions')
      .update({
        status: 'results',
        results_step: 0,
        timer_ends_at: null,
        timer_paused_remaining_ms: null
      })
      .eq('id', state.session.id)
      .select('*')
      .single();

    if (!error && data) {
      state.session = data;
      renderSessionView();
    }
  }

  // --------------------------------------------------------------------------
  // 3. ANSWER REVEAL VIEW
  // --------------------------------------------------------------------------
  function renderRevealView() {
    const s = state.session;
    const roundIdx = s.current_round_index;
    const totalRounds = s.round_order.length;
    const personId = s.round_order[roundIdx];
    const person = state.people.find(p => p.id === personId);
    const personClues = state.clues
      .filter(c => c.person_id === personId)
      .sort((a, b) => a.clue_number - b.clue_number);

    // Compute per-clue solve stats for this round
    const roundAnswers = state.answers.filter(a => a.round_index === roundIdx && a.is_correct);
    const solvedMap = new Map();
    roundAnswers.forEach(a => {
      if (!solvedMap.has(a.player_id)) solvedMap.set(a.player_id, a.clue_number);
    });
    let c1 = 0, c2 = 0, c3 = 0;
    solvedMap.forEach(num => {
      if (num === 1) c1++;
      else if (num === 2) c2++;
      else if (num === 3) c3++;
    });
    const missed = Math.max(0, state.players.length - solvedMap.size);

    const initials = person
      ? person.name
          .split(/\s+/)
          .map(w => w[0])
          .slice(0, 2)
          .join('')
          .toUpperCase()
      : '?';

    const isLastRound = roundIdx + 1 >= totalRounds;

    stageEl.innerHTML = `
      <div class="animate-in">
        <div class="card reveal-card">
          <div style="margin-bottom:18px;">
            <span class="big-badge big-badge-round">Round ${roundIdx + 1} of ${totalRounds} &mdash; Answer Reveal</span>
          </div>

          <div class="reveal-hero">
            ${
              person && person.photo_url
                ? `<img class="reveal-photo" src="${escapeHtml(person.photo_url)}" alt="${escapeHtml(person.name)}" />`
                : `<div class="reveal-avatar-fallback">${escapeHtml(initials)}</div>`
            }
            <div>
              <div class="muted small" style="text-transform:uppercase; letter-spacing:0.08em; font-weight:700;">The Mystery Colleague Is</div>
              <h1 class="reveal-name">${escapeHtml(person ? person.name : 'Unknown')}</h1>
              ${person && person.bio_fact ? `<p class="reveal-bio">${escapeHtml(person.bio_fact)}</p>` : ''}
            </div>
          </div>

          <div class="reveal-grid">
            <div class="reveal-clues-list">
              ${personClues
                .map(
                  c => `
                <div class="reveal-clue-item">
                  <div class="reveal-clue-item-head">
                    <span class="badge badge-primary">Clue ${c.clue_number}</span>
                    <span class="badge badge-neutral">${escapeHtml(c.clue_type)}</span>
                    ${
                      c.clue_type === 'colour' && c.colour_hex
                        ? `<span style="display:inline-block; width:18px; height:18px; border-radius:4px; background:${escapeHtml(c.colour_hex)}; border:1px solid rgba(255,255,255,0.3);"></span>`
                        : ''
                    }
                  </div>
                  <div style="font-weight:700; font-size:1.05rem;">${escapeHtml(c.question_text)}</div>
                  ${c.reveal_note ? `<div class="muted small" style="margin-top:4px;">${escapeHtml(c.reveal_note)}</div>` : ''}
                </div>
              `
                )
                .join('')}
            </div>

            <div>
              <div class="muted small" style="text-transform:uppercase; letter-spacing:0.08em; font-weight:700; margin-bottom:12px;">
                How the Team Did
              </div>
              <div class="reveal-stats-grid">
                <div class="reveal-stat-tile">
                  <div class="reveal-stat-num" style="color:#4ade80;">${c1}</div>
                  <div class="reveal-stat-label">Clue 1 (${state.quiz.points_clue_1} pts)</div>
                </div>
                <div class="reveal-stat-tile">
                  <div class="reveal-stat-num" style="color:#38bdf8;">${c2}</div>
                  <div class="reveal-stat-label">Clue 2 (${state.quiz.points_clue_2} pts)</div>
                </div>
                <div class="reveal-stat-tile">
                  <div class="reveal-stat-num" style="color:#fbbf24;">${c3}</div>
                  <div class="reveal-stat-label">Clue 3 (${state.quiz.points_clue_3} pts)</div>
                </div>
                <div class="reveal-stat-tile">
                  <div class="reveal-stat-num" style="color:#f87171;">${missed}</div>
                  <div class="reveal-stat-label">Not Identified</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="host-controls">
          <button id="end-game-btn" class="btn btn-ghost" style="color:#fca5a5;">End Game Early</button>
          ${
            isLastRound
              ? `<button id="start-results-btn" class="btn btn-primary btn-lg">Start Results Presentation &rarr;</button>`
              : `<button id="next-round-btn" class="btn btn-primary btn-lg">Start Round ${roundIdx + 2} &rarr;</button>`
          }
        </div>
      </div>
    `;

    document.getElementById('end-game-btn').addEventListener('click', handleEndGame);
    const nextRoundBtn = document.getElementById('next-round-btn');
    if (nextRoundBtn) {
      nextRoundBtn.addEventListener('click', () => startClue(roundIdx + 1, 1));
    }
    const startResultsBtn = document.getElementById('start-results-btn');
    if (startResultsBtn) {
      startResultsBtn.addEventListener('click', async () => {
        const { data, error } = await client
          .from('sessions')
          .update({ status: 'results', results_step: 0 })
          .eq('id', state.session.id)
          .select('*')
          .single();
        if (!error && data) {
          state.session = data;
          renderSessionView();
        }
      });
    }
  }

  // --------------------------------------------------------------------------
  // 4. STEPPED FINAL RESULTS PRESENTATION
  // --------------------------------------------------------------------------
  function renderPodiumCard(placeLabel, medal, group, extraClass) {
    if (!group || group.length === 0) {
      return `
        <div class="podium-spotlight ${extraClass}">
          <div class="podium-medal">${medal}</div>
          <div class="podium-names" style="font-size:1.8rem; color:#94a3b8;">No ${placeLabel}</div>
          <p class="muted" style="margin:0;">Not enough distinct scores to fill this spot.</p>
        </div>
      `;
    }

    const names = group.map(g => g.name).join(' & ');
    const pts = group[0].totalPoints;
    return `
      <div class="podium-spotlight ${extraClass}">
        <div class="podium-medal">${medal}</div>
        <div class="podium-names">${escapeHtml(names)}</div>
        <div class="podium-points">
          ${pts} ${pts === 1 ? 'point' : 'points'}${group.length > 1 ? ' (Tied!)' : ''}
        </div>
      </div>
    `;
  }

  function renderResultsView() {
    const step = state.session.results_step || 0;
    const results = computeFinalResults({
      players: state.players,
      people: state.people,
      clues: state.clues,
      answers: state.answers,
      roundOrder: state.session.round_order || []
    });

    let bodyHtml = '';
    if (step === 0) {
      bodyHtml = `
        <div class="results-kicker">Final Presentation &middot; 1 of 5</div>
        <h1 class="results-heading">Team Highlights &amp; Awards</h1>
        ${
          results.awards.length === 0
            ? '<p class="muted" style="font-size:1.2rem;">Not enough answer data was recorded to calculate team awards.</p>'
            : `<div class="awards-grid">
                ${results.awards
                  .map(
                    a => `
                  <article class="award-card">
                    <div class="award-title">${escapeHtml(a.title)}</div>
                    <div class="award-subtitle">${escapeHtml(a.subtitle)}</div>
                    <div class="award-winner">${escapeHtml(a.winner)}</div>
                    <p class="award-detail">${escapeHtml(a.detail)}</p>
                  </article>
                `
                  )
                  .join('')}
              </div>`
        }
      `;
    } else if (step === 1) {
      bodyHtml = `
        <div class="results-kicker">Final Presentation &middot; 2 of 5</div>
        <h1 class="results-heading">Third Place</h1>
        ${renderPodiumCard('Third Place', '&#129353;', results.podium.thirdPlace, 'podium-third')}
      `;
    } else if (step === 2) {
      bodyHtml = `
        <div class="results-kicker">Final Presentation &middot; 3 of 5</div>
        <h1 class="results-heading">Second Place</h1>
        ${renderPodiumCard('Second Place', '&#129352;', results.podium.secondPlace, 'podium-second')}
      `;
    } else if (step === 3) {
      bodyHtml = `
        <div class="results-kicker">Final Presentation &middot; 4 of 5</div>
        <h1 class="results-heading">First Place!</h1>
        ${renderPodiumCard('First Place', '&#129351;', results.podium.firstPlace, 'podium-first')}
      `;
    } else {
      bodyHtml = `
        <div class="results-kicker">Final Presentation &middot; 5 of 5</div>
        <h1 class="results-heading">Final Leaderboard</h1>
        <div class="leaderboard-wrap">
          <table class="leaderboard-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Player</th>
                <th class="num">Total Pts</th>
                <th class="num">Identified</th>
                <th class="num">Clue 1</th>
                <th class="num">Clue 2</th>
                <th class="num">Clue 3</th>
                <th class="num">Missed</th>
              </tr>
            </thead>
            <tbody>
              ${results.leaderboard
                .map(
                  row => `
                <tr>
                  <td>#${row.rank}</td>
                  <td>${escapeHtml(row.name)}</td>
                  <td class="num"><strong>${row.totalPoints}</strong></td>
                  <td class="num">${row.identifiedCount}</td>
                  <td class="num">${row.clue1Count}</td>
                  <td class="num">${row.clue2Count}</td>
                  <td class="num">${row.clue3Count}</td>
                  <td class="num">${row.missedCount}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    const nextLabels = [
      'Reveal Third Place →',
      'Reveal Second Place →',
      'Reveal First Place →',
      'Show Full Leaderboard →',
      'Finish Session'
    ];

    stageEl.innerHTML = `
      <div class="animate-in">
        <section class="card results-stage">
          ${bodyHtml}
        </section>

        <div class="host-controls">
          <button id="results-prev-btn" class="btn btn-secondary" style="background:#0f172a; color:#f8fafc; border-color:#475569;" ${step === 0 ? 'disabled' : ''}>
            &larr; Previous
          </button>
          <button id="results-next-btn" class="btn btn-primary btn-lg">
            ${nextLabels[Math.min(step, 4)]}
          </button>
        </div>
      </div>
    `;

    document.getElementById('results-prev-btn').addEventListener('click', () => setResultsStep(Math.max(0, step - 1)));
    document.getElementById('results-next-btn').addEventListener('click', async () => {
      if (step < 4) {
        await setResultsStep(step + 1);
      } else {
        await client.from('sessions').update({ status: 'ended' }).eq('id', state.session.id);
        state.session.status = 'ended';
        renderEndedView();
      }
    });
  }

  async function setResultsStep(nextStep) {
    const { data, error } = await client
      .from('sessions')
      .update({ results_step: nextStep })
      .eq('id', state.session.id)
      .select('*')
      .single();

    if (!error && data) {
      state.session = data;
      renderResultsView();
    }
  }

  function renderEndedView() {
    sessionStorage.removeItem(HOST_SESSION_KEY);
    stageEl.innerHTML = `
      <div class="card setup-card animate-in" style="text-align:center;">
        <h1>Session Complete</h1>
        <p class="muted" style="margin-bottom:24px;">Thanks for playing! All scores and answers remain saved in Supabase.</p>
        <button id="new-session-btn" class="btn btn-primary btn-lg">Host Another Quiz</button>
      </div>
    `;
    document.getElementById('new-session-btn').addEventListener('click', loadSetupView);
  }

  init();
})();