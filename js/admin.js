/**
 * Three Clues — Password-Protected Admin Interface (/admin.html)
 * All writes & media upload URLs go through the `admin-api` Supabase Edge Function.
 */
(function () {
  const { client, bucket } = window.AppSupabase;
  const { escapeHtml, getYouTubeEmbedUrl, showToast, checkConfigOrWarn } = window.AppUtils;

  const root = document.getElementById('admin-root');
  const lockBtn = document.getElementById('admin-lock-btn');
  const ADMIN_PW_STORAGE_KEY = 'three_clues_admin_pw';

  const state = {
    adminPassword: '',
    unlocked: false,
    quizzes: [],
    selectedQuizId: null,
    quiz: null,
    people: [],
    deletedPersonIds: [],
    saving: false
  };

  function createEmptyClue(clueNumber) {
    return {
      clue_number: clueNumber,
      clue_type: 'text',
      question_text: '',
      media_url: '',
      colour_hex: '#6366f1',
      reveal_note: ''
    };
  }

  function createEmptyPerson(sortOrder) {
    return {
      id: null,
      _tempId: 'tmp_' + Math.random().toString(36).slice(2, 10),
      name: '',
      photo_url: '',
      bio_fact: '',
      sort_order: sortOrder,
      clues: [createEmptyClue(1), createEmptyClue(2), createEmptyClue(3)]
    };
  }

  async function callAdminApi(payload, passwordOverride = null) {
    const pw = passwordOverride !== null ? passwordOverride : state.adminPassword;
    const { data, error } = await client.functions.invoke('admin-api', {
      body: payload,
      headers: { 'x-admin-password': pw }
    });

    if (error) {
      let msg = error.message || 'Admin request failed.';
      try {
        if (error.context && typeof error.context.json === 'function') {
          const body = await error.context.json();
          if (body && body.error) msg = body.error;
        }
      } catch {
        // Ignore parse failures
      }
      throw new Error(msg);
    }

    if (data && data.error) {
      throw new Error(data.error);
    }
    return data;
  }

  async function init() {
    if (!checkConfigOrWarn(root)) return;

    if (lockBtn) {
      lockBtn.addEventListener('click', handleLock);
    }

    const savedPw = sessionStorage.getItem(ADMIN_PW_STORAGE_KEY);
    if (savedPw) {
      try {
        await callAdminApi({ action: 'verify' }, savedPw);
        state.adminPassword = savedPw;
        state.unlocked = true;
        if (lockBtn) lockBtn.classList.remove('hidden');
        await loadQuizList();
        return;
      } catch {
        sessionStorage.removeItem(ADMIN_PW_STORAGE_KEY);
      }
    }

    renderLockScreen();
  }

  function handleLock() {
    state.adminPassword = '';
    state.unlocked = false;
    sessionStorage.removeItem(ADMIN_PW_STORAGE_KEY);
    if (lockBtn) lockBtn.classList.add('hidden');
    showToast('Admin locked.', 'info');
    renderLockScreen();
  }

  function renderLockScreen(errorMsg = '') {
    if (lockBtn) lockBtn.classList.add('hidden');
    root.innerHTML = `
      <div class="admin-lock-wrap">
        <div class="card admin-lock-card animate-in">
          <div class="lock-badge-icon">&#128274;</div>
          <h1 style="font-size:1.6rem; margin-bottom:6px;">Admin Access</h1>
          <p class="muted small" style="margin-bottom:22px;">
            Enter the admin password to create quizzes, edit people, or upload media.
          </p>
          ${errorMsg ? `<div class="lock-error animate-shake">${escapeHtml(errorMsg)}</div>` : ''}
          <form id="admin-unlock-form" autocomplete="off">
            <div class="field" style="text-align:left;">
              <label for="admin-password-input">Admin Password</label>
              <input
                id="admin-password-input"
                type="password"
                placeholder="Enter password..."
                required
                autofocus
              />
            </div>
            <button id="admin-unlock-btn" type="submit" class="btn btn-primary btn-block">
              Unlock Admin
            </button>
          </form>
        </div>
      </div>
    `;

    document.getElementById('admin-unlock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('admin-password-input');
      const btn = document.getElementById('admin-unlock-btn');
      const pw = input.value;
      if (!pw) return;

      btn.disabled = true;
      btn.textContent = 'Verifying...';

      try {
        await callAdminApi({ action: 'verify' }, pw);
        state.adminPassword = pw;
        state.unlocked = true;
        sessionStorage.setItem(ADMIN_PW_STORAGE_KEY, pw);
        if (lockBtn) lockBtn.classList.remove('hidden');
        showToast('Admin unlocked!', 'success');
        await loadQuizList();
      } catch (err) {
        renderLockScreen(err.message || 'Incorrect password or Edge Function not deployed yet.');
      }
    });
  }

  async function loadQuizList(selectId = null) {
    const { data, error } = await client
      .from('quizzes')
      .select('id, title, created_at, people(id)')
      .order('created_at', { ascending: false });

    if (error) {
      root.innerHTML = `<div class="card config-warning"><p>Error loading quizzes: ${escapeHtml(error.message)}</p></div>`;
      return;
    }

    state.quizzes = data || [];
    if (selectId && state.quizzes.some(q => q.id === selectId)) {
      state.selectedQuizId = selectId;
    } else if (state.quizzes.length > 0 && !state.quizzes.some(q => q.id === state.selectedQuizId)) {
      state.selectedQuizId = state.quizzes[0].id;
    } else if (state.quizzes.length === 0) {
      state.selectedQuizId = null;
    }

    if (state.selectedQuizId) {
      await loadQuizDetails(state.selectedQuizId);
    } else {
      state.quiz = null;
      state.people = [];
      render();
    }
  }

  async function loadQuizDetails(quizId) {
    const [qRes, pRes] = await Promise.all([
      client.from('quizzes').select('*').eq('id', quizId).single(),
      client
        .from('people')
        .select('*')
        .eq('quiz_id', quizId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true })
    ]);

    if (qRes.error) {
      showToast('Failed to load quiz details.', 'error');
      return;
    }

    const peopleRows = pRes.data || [];
    const personIds = peopleRows.map(p => p.id);
    let clueRows = [];
    if (personIds.length > 0) {
      const cRes = await client
        .from('clues')
        .select('*')
        .in('person_id', personIds)
        .order('clue_number', { ascending: true });
      clueRows = cRes.data || [];
    }

    state.quiz = qRes.data;
    state.deletedPersonIds = [];
    state.people = peopleRows.map((p, idx) => {
      const existingClues = clueRows.filter(c => c.person_id === p.id);
      const clues = [1, 2, 3].map(num => {
        const found = existingClues.find(c => c.clue_number === num);
        return found
          ? {
              id: found.id,
              clue_number: num,
              clue_type: found.clue_type || 'text',
              question_text: found.question_text || '',
              media_url: found.media_url || '',
              colour_hex: found.colour_hex || '#6366f1',
              reveal_note: found.reveal_note || ''
            }
          : createEmptyClue(num);
      });
      return {
        id: p.id,
        _tempId: p.id,
        name: p.name || '',
        photo_url: p.photo_url || '',
        bio_fact: p.bio_fact || '',
        sort_order: idx,
        clues
      };
    });

    render();
  }

  function render() {
    root.innerHTML = `
      <div class="admin-layout animate-in">
        <aside class="card quiz-sidebar">
          <div class="quiz-sidebar-head">
            <h2 style="font-size:1.1rem; margin:0;">Quizzes</h2>
            <button id="new-quiz-btn" class="btn btn-sm btn-primary">+ New Quiz</button>
          </div>
          <div class="quiz-list">
            ${
              state.quizzes.length === 0
                ? '<p class="muted small">No quizzes yet. Click "+ New Quiz" to create one.</p>'
                : state.quizzes
                    .map(
                      q => `
                  <button
                    type="button"
                    class="quiz-list-item ${q.id === state.selectedQuizId ? 'active' : ''}"
                    data-quiz-id="${escapeHtml(q.id)}"
                  >
                    <div class="quiz-list-title">${escapeHtml(q.title)}</div>
                    <div class="quiz-list-meta">${(q.people || []).length} ${(q.people || []).length === 1 ? 'person' : 'people'}</div>
                  </button>
                `
                    )
                    .join('')
            }
          </div>
        </aside>

        <section style="min-width:0;">
          <div class="security-badge-bar">
            <span>&#128274; Protected Mode Active &mdash; Changes and media uploads are verified by your Supabase Edge Function.</span>
          </div>
          ${state.quiz ? renderQuizEditor() : renderEmptyState()}
        </section>
      </div>
    `;

    bindEvents();
  }

  function renderEmptyState() {
    return `
      <div class="card" style="text-align:center; padding:48px 24px;">
        <h2>Create Your First Quiz</h2>
        <p class="muted" style="max-width:460px; margin:0 auto 20px;">
          Add people, attach three clues each (text, image, audio, video, YouTube link, or colour), and reuse the quiz across any number of games.
        </p>
        <button id="empty-new-quiz-btn" class="btn btn-primary btn-lg">+ Create Quiz</button>
      </div>
    `;
  }

  function renderQuizEditor() {
    const q = state.quiz;
    return `
      <div class="card admin-section">
        <div class="section-header">
          <h2>Quiz Settings</h2>
          <div style="display:flex; gap:10px; flex-wrap:wrap;">
            <button id="delete-quiz-btn" type="button" class="btn btn-sm btn-danger">Delete Quiz</button>
            <button id="save-quiz-top-btn" type="button" class="btn btn-sm btn-primary" ${state.saving ? 'disabled' : ''}>
              ${state.saving ? 'Saving...' : 'Save All Changes'}
            </button>
          </div>
        </div>

        <div class="field">
          <label for="quiz-title">Quiz Title</label>
          <input id="quiz-title" type="text" value="${escapeHtml(q.title)}" placeholder="e.g. Friday Night Crew Quiz" />
        </div>

        <div class="field">
          <label for="quiz-desc">Description (optional)</label>
          <textarea id="quiz-desc" rows="2" placeholder="Short note about this quiz...">${escapeHtml(q.description || '')}</textarea>
        </div>

        <div class="settings-grid">
          <div class="field">
            <label for="timer-1">Clue 1 Timer (sec)</label>
            <input id="timer-1" type="number" min="5" max="300" value="${q.timer_clue_1}" />
          </div>
          <div class="field">
            <label for="timer-2">Clue 2 Timer (sec)</label>
            <input id="timer-2" type="number" min="5" max="300" value="${q.timer_clue_2}" />
          </div>
          <div class="field">
            <label for="timer-3">Clue 3 Timer (sec)</label>
            <input id="timer-3" type="number" min="5" max="300" value="${q.timer_clue_3}" />
          </div>
          <div class="field">
            <label for="points-1">Clue 1 Points</label>
            <input id="points-1" type="number" min="0" max="100" value="${q.points_clue_1}" />
          </div>
          <div class="field">
            <label for="points-2">Clue 2 Points</label>
            <input id="points-2" type="number" min="0" max="100" value="${q.points_clue_2}" />
          </div>
          <div class="field">
            <label for="points-3">Clue 3 Points</label>
            <input id="points-3" type="number" min="0" max="100" value="${q.points_clue_3}" />
          </div>
        </div>

        <label class="checkbox-row">
          <input id="randomize-order" type="checkbox" ${q.randomize_order ? 'checked' : ''} />
          <span><strong>Randomise round order</strong> for each new game session (unchecked = play in the exact order below)</span>
        </label>
      </div>

      <div class="card admin-section">
        <div class="section-header">
          <div>
            <h2>People &amp; Rounds (${state.people.length})</h2>
            <p class="muted small" style="margin:4px 0 0;">
              Every person added here automatically becomes an option in the players' answer dropdown.
            </p>
          </div>
          <button id="add-person-btn" type="button" class="btn btn-accent btn-sm">+ Add Person</button>
        </div>

        <div class="people-list">
          ${
            state.people.length === 0
              ? '<p class="muted">No people added yet. Click "+ Add Person" to begin.</p>'
              : state.people.map((p, idx) => renderPersonCard(p, idx)).join('')
          }
        </div>

        <div style="margin-top:24px; display:flex; justify-content:flex-end; gap:12px; flex-wrap:wrap;">
          <button id="add-person-bottom-btn" type="button" class="btn btn-secondary">+ Add Person</button>
          <button id="save-quiz-bottom-btn" type="button" class="btn btn-primary btn-lg" ${state.saving ? 'disabled' : ''}>
            ${state.saving ? 'Saving...' : 'Save Quiz'}
          </button>
        </div>
      </div>
    `;
  }

  function renderPersonCard(person, idx) {
    const initials = (person.name || '?')
      .trim()
      .split(/\s+/)
      .map(w => w[0] || '')
      .slice(0, 2)
      .join('')
      .toUpperCase();

    return `
      <article class="person-card" data-person-idx="${idx}">
        <div class="person-card-header">
          <div class="person-header-left">
            ${
              person.photo_url
                ? `<img class="person-thumb" src="${escapeHtml(person.photo_url)}" alt="" />`
                : `<div class="person-thumb-placeholder">${escapeHtml(initials || '#')}</div>`
            }
            <strong style="word-break:break-word;">Round ${idx + 1}: ${escapeHtml(person.name || 'Unnamed Person')}</strong>
          </div>

          <div style="display:flex; gap:6px; align-items:center;">
            <button type="button" class="btn btn-sm btn-secondary move-up-btn" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} title="Move round up">&uarr;</button>
            <button type="button" class="btn btn-sm btn-secondary move-down-btn" data-idx="${idx}" ${idx === state.people.length - 1 ? 'disabled' : ''} title="Move round down">&darr;</button>
            <button type="button" class="btn btn-sm btn-ghost remove-person-btn" data-idx="${idx}" style="color:var(--danger-dark);">Remove</button>
          </div>
        </div>

        <div class="person-card-body">
          <div class="person-info-grid">
            <div class="field" style="margin-bottom:0;">
              <label>Person's Name *</label>
              <input type="text" class="person-name-input" data-idx="${idx}" value="${escapeHtml(person.name)}" placeholder="e.g. Jamie Patel" />
            </div>

            <div class="field" style="margin-bottom:0;">
              <label>Profile Photo (optional, shown on reveal)</label>
              <div class="upload-row">
                <input type="url" class="person-photo-input" data-idx="${idx}" value="${escapeHtml(person.photo_url)}" placeholder="Paste image URL or upload..." />
                <label class="btn btn-sm btn-secondary" style="margin:0; cursor:pointer; flex-shrink:0;">
                  Upload
                  <input type="file" accept="image/*" class="file-input-hidden upload-photo-input" data-idx="${idx}" />
                </label>
              </div>
            </div>
          </div>

          <div class="field" style="margin-top:14px;">
            <label>Reveal Fun Fact / Bio (optional)</label>
            <input type="text" class="person-bio-input" data-idx="${idx}" value="${escapeHtml(person.bio_fact)}" placeholder="Shown when the mystery person is revealed..." />
          </div>

          <div class="clues-grid">
            ${person.clues.map((clue, cIdx) => renderClueEditor(idx, cIdx, clue)).join('')}
          </div>
        </div>
      </article>
    `;
  }

  function renderClueEditor(pIdx, cIdx, clue) {
    const num = cIdx + 1;
    let extraFieldHtml = '';

    if (clue.clue_type === 'colour') {
      extraFieldHtml = `
        <div>
          <label class="small" style="font-weight:700; display:block; margin-bottom:4px;">Colour Value</label>
          <div class="colour-picker-row">
            <input type="color" class="clue-colour-picker" data-pidx="${pIdx}" data-cidx="${cIdx}" value="${escapeHtml(clue.colour_hex || '#6366f1')}" />
            <input type="text" class="clue-colour-hex" data-pidx="${pIdx}" data-cidx="${cIdx}" value="${escapeHtml(clue.colour_hex || '#6366f1')}" placeholder="#6366f1" />
          </div>
        </div>
      `;
    } else if (['image', 'audio', 'video'].includes(clue.clue_type)) {
      const acceptMap = { image: 'image/*', audio: 'audio/*', video: 'video/*' };
      let previewHtml = '';
      if (clue.media_url) {
        if (clue.clue_type === 'image') {
          previewHtml = `<div class="media-preview"><img src="${escapeHtml(clue.media_url)}" alt="Clue preview" /></div>`;
        } else if (clue.clue_type === 'audio') {
          previewHtml = `<div class="media-preview"><audio controls src="${escapeHtml(clue.media_url)}"></audio></div>`;
        } else if (clue.clue_type === 'video') {
          const ytUrl = getYouTubeEmbedUrl(clue.media_url);
          if (ytUrl) {
            previewHtml = `<div class="media-preview"><iframe src="${escapeHtml(ytUrl)}" title="YouTube preview" style="width:100%; aspect-ratio:16/9; border:0; border-radius:8px;" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>`;
          } else {
            previewHtml = `<div class="media-preview"><video controls src="${escapeHtml(clue.media_url)}"></video></div>`;
          }
        }
      }

      extraFieldHtml = `
        <div>
          <label class="small" style="font-weight:700; display:block; margin-bottom:4px;">
            ${clue.clue_type === 'video' ? 'Video Upload or YouTube URL' : `Media File (${clue.clue_type})`}
          </label>
          <div class="upload-row">
            <input type="url" class="clue-media-url" data-pidx="${pIdx}" data-cidx="${cIdx}" value="${escapeHtml(clue.media_url)}" placeholder="${clue.clue_type === 'video' ? 'YouTube URL or upload...' : 'Upload or paste URL...'}" />
            <label class="btn btn-sm btn-secondary" style="margin:0; cursor:pointer; flex-shrink:0;">
              Upload
              <input type="file" accept="${acceptMap[clue.clue_type]}" class="file-input-hidden upload-clue-media-input" data-pidx="${pIdx}" data-cidx="${cIdx}" />
            </label>
          </div>
          ${previewHtml}
        </div>
      `;
    }

    return `
      <div class="clue-editor-box">
        <h4>Clue ${num}</h4>
        <div>
          <label class="small" style="font-weight:700; display:block; margin-bottom:4px;">Clue Type</label>
          <select class="clue-type-select" data-pidx="${pIdx}" data-cidx="${cIdx}">
            <option value="text" ${clue.clue_type === 'text' ? 'selected' : ''}>Text</option>
            <option value="image" ${clue.clue_type === 'image' ? 'selected' : ''}>Image</option>
            <option value="audio" ${clue.clue_type === 'audio' ? 'selected' : ''}>Audio</option>
            <option value="video" ${clue.clue_type === 'video' ? 'selected' : ''}>Video / YouTube</option>
            <option value="colour" ${clue.clue_type === 'colour' ? 'selected' : ''}>Colour</option>
          </select>
        </div>

        <div>
          <label class="small" style="font-weight:700; display:block; margin-bottom:4px;">Question Text *</label>
          <textarea class="clue-question-input" data-pidx="${pIdx}" data-cidx="${cIdx}" rows="2" placeholder="e.g. Whose favourite song is this?">${escapeHtml(clue.question_text)}</textarea>
        </div>

        ${extraFieldHtml}

        <div>
          <label class="small" style="font-weight:700; display:block; margin-bottom:4px;">Reveal Note (optional)</label>
          <input type="text" class="clue-note-input" data-pidx="${pIdx}" data-cidx="${cIdx}" value="${escapeHtml(clue.reveal_note)}" placeholder="Extra context shown on reveal" />
        </div>
      </div>
    `;
  }

  function bindEvents() {
    root.querySelectorAll('.quiz-list-item').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedQuizId = btn.dataset.quizId;
        loadQuizDetails(state.selectedQuizId);
      });
    });

    const newQuizHandler = async () => {
      const title = prompt('Enter a title for the new quiz:', 'New Three Clues Quiz');
      if (!title || !title.trim()) return;
      try {
        const res = await callAdminApi({ action: 'create_quiz', title: title.trim() });
        showToast('Quiz created!', 'success');
        await loadQuizList(res.quiz.id);
      } catch (err) {
        showToast(err.message || 'Could not create quiz.', 'error');
      }
    };

    const newBtn = document.getElementById('new-quiz-btn');
    if (newBtn) newBtn.addEventListener('click', newQuizHandler);
    const emptyNewBtn = document.getElementById('empty-new-quiz-btn');
    if (emptyNewBtn) emptyNewBtn.addEventListener('click', newQuizHandler);

    if (!state.quiz) return;

    document.getElementById('quiz-title').addEventListener('input', e => (state.quiz.title = e.target.value));
    document.getElementById('quiz-desc').addEventListener('input', e => (state.quiz.description = e.target.value));
    document.getElementById('timer-1').addEventListener('input', e => (state.quiz.timer_clue_1 = parseInt(e.target.value, 10) || 25));
    document.getElementById('timer-2').addEventListener('input', e => (state.quiz.timer_clue_2 = parseInt(e.target.value, 10) || 20));
    document.getElementById('timer-3').addEventListener('input', e => (state.quiz.timer_clue_3 = parseInt(e.target.value, 10) || 15));
    document.getElementById('points-1').addEventListener('input', e => (state.quiz.points_clue_1 = parseInt(e.target.value, 10) || 0));
    document.getElementById('points-2').addEventListener('input', e => (state.quiz.points_clue_2 = parseInt(e.target.value, 10) || 0));
    document.getElementById('points-3').addEventListener('input', e => (state.quiz.points_clue_3 = parseInt(e.target.value, 10) || 0));
    document.getElementById('randomize-order').addEventListener('change', e => (state.quiz.randomize_order = e.target.checked));

    const addPerson = () => {
      state.people.push(createEmptyPerson(state.people.length));
      render();
    };
    document.getElementById('add-person-btn').addEventListener('click', addPerson);
    document.getElementById('add-person-bottom-btn').addEventListener('click', addPerson);

    document.getElementById('save-quiz-top-btn').addEventListener('click', handleSaveQuiz);
    document.getElementById('save-quiz-bottom-btn').addEventListener('click', handleSaveQuiz);
    document.getElementById('delete-quiz-btn').addEventListener('click', handleDeleteQuiz);

    root.querySelectorAll('.move-up-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        if (i > 0) {
          [state.people[i - 1], state.people[i]] = [state.people[i], state.people[i - 1]];
          render();
        }
      });
    });

    root.querySelectorAll('.move-down-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        if (i < state.people.length - 1) {
          [state.people[i + 1], state.people[i]] = [state.people[i], state.people[i + 1]];
          render();
        }
      });
    });

    root.querySelectorAll('.remove-person-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.idx);
        const person = state.people[i];
        if (!confirm(`Remove ${person.name || 'this person'} from the quiz?`)) return;
        if (person.id) state.deletedPersonIds.push(person.id);
        state.people.splice(i, 1);
        render();
      });
    });

    root.querySelectorAll('.person-name-input').forEach(el => {
      el.addEventListener('input', () => (state.people[Number(el.dataset.idx)].name = el.value));
    });
    root.querySelectorAll('.person-photo-input').forEach(el => {
      el.addEventListener('input', () => (state.people[Number(el.dataset.idx)].photo_url = el.value));
    });
    root.querySelectorAll('.person-bio-input').forEach(el => {
      el.addEventListener('input', () => (state.people[Number(el.dataset.idx)].bio_fact = el.value));
    });

    root.querySelectorAll('.clue-type-select').forEach(el => {
      el.addEventListener('change', () => {
        state.people[Number(el.dataset.pidx)].clues[Number(el.dataset.cidx)].clue_type = el.value;
        render();
      });
    });
    root.querySelectorAll('.clue-question-input').forEach(el => {
      el.addEventListener('input', () => {
        state.people[Number(el.dataset.pidx)].clues[Number(el.dataset.cidx)].question_text = el.value;
      });
    });
    root.querySelectorAll('.clue-note-input').forEach(el => {
      el.addEventListener('input', () => {
        state.people[Number(el.dataset.pidx)].clues[Number(el.dataset.cidx)].reveal_note = el.value;
      });
    });
    root.querySelectorAll('.clue-media-url').forEach(el => {
      el.addEventListener('input', () => {
        state.people[Number(el.dataset.pidx)].clues[Number(el.dataset.cidx)].media_url = el.value;
      });
      el.addEventListener('change', () => render());
    });
    root.querySelectorAll('.clue-colour-picker').forEach(el => {
      el.addEventListener('input', () => {
        const pIdx = Number(el.dataset.pidx);
        const cIdx = Number(el.dataset.cidx);
        state.people[pIdx].clues[cIdx].colour_hex = el.value;
        const hexInput = root.querySelector(`.clue-colour-hex[data-pidx="${pIdx}"][data-cidx="${cIdx}"]`);
        if (hexInput) hexInput.value = el.value;
      });
    });
    root.querySelectorAll('.clue-colour-hex').forEach(el => {
      el.addEventListener('input', () => {
        const pIdx = Number(el.dataset.pidx);
        const cIdx = Number(el.dataset.cidx);
        state.people[pIdx].clues[cIdx].colour_hex = el.value;
        if (/^#[0-9a-fA-F]{6}$/.test(el.value)) {
          const picker = root.querySelector(`.clue-colour-picker[data-pidx="${pIdx}"][data-cidx="${cIdx}"]`);
          if (picker) picker.value = el.value;
        }
      });
    });

    root.querySelectorAll('.upload-photo-input').forEach(el => {
      el.addEventListener('change', async () => {
        const file = el.files && el.files[0];
        if (!file) return;
        const idx = Number(el.dataset.idx);
        const url = await uploadFileViaSignedUrl(file, `quizzes/${state.quiz.id}/photos`);
        if (url) {
          state.people[idx].photo_url = url;
          render();
          showToast('Profile photo uploaded. Remember to Save Quiz.', 'success');
        }
      });
    });

    root.querySelectorAll('.upload-clue-media-input').forEach(el => {
      el.addEventListener('change', async () => {
        const file = el.files && el.files[0];
        if (!file) return;
        const pIdx = Number(el.dataset.pidx);
        const cIdx = Number(el.dataset.cidx);
        const url = await uploadFileViaSignedUrl(file, `quizzes/${state.quiz.id}/clues`);
        if (url) {
          state.people[pIdx].clues[cIdx].media_url = url;
          render();
          showToast('Clue media uploaded. Remember to Save Quiz.', 'success');
        }
      });
    });
  }

  async function uploadFileViaSignedUrl(file, folderPath) {
    const maxBytes = 45 * 1024 * 1024;
    if (file.size > maxBytes) {
      showToast('File is too large (max 45 MB).', 'error');
      return null;
    }

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${folderPath}/${Date.now()}_${safeName}`;
    showToast(`Uploading ${file.name}...`, 'info', 2500);

    try {
      const signed = await callAdminApi({
        action: 'create_upload_url',
        bucket,
        path
      });

      const { error } = await client.storage
        .from(bucket)
        .uploadToSignedUrl(signed.path, signed.token, file);

      if (error) throw error;
      return signed.publicUrl;
    } catch (err) {
      showToast(`Upload failed: ${err.message || 'Unknown error'}`, 'error', 5000);
      return null;
    }
  }

  async function handleSaveQuiz() {
    if (state.saving) return;

    if (!state.quiz.title || !state.quiz.title.trim()) {
      showToast('Quiz title is required.', 'error');
      return;
    }

    for (let i = 0; i < state.people.length; i++) {
      const p = state.people[i];
      if (!p.name || !p.name.trim()) {
        showToast(`Round ${i + 1}: Name is required.`, 'error');
        return;
      }
      for (let c = 0; c < 3; c++) {
        const clue = p.clues[c];
        if (!clue.question_text || !clue.question_text.trim()) {
          showToast(`Round ${i + 1} (${p.name}): Clue ${c + 1} question text is required.`, 'error');
          return;
        }
        if (['image', 'audio', 'video'].includes(clue.clue_type) && !clue.media_url.trim()) {
          showToast(`Round ${i + 1} (${p.name}): Clue ${c + 1} needs an uploaded file or URL.`, 'error');
          return;
        }
      }
    }

    state.saving = true;
    render();

    try {
      await callAdminApi({
        action: 'save_quiz',
        quiz: state.quiz,
        people: state.people,
        deleted_person_ids: state.deletedPersonIds
      });

      state.deletedPersonIds = [];
      showToast('Quiz saved successfully!', 'success');
      await loadQuizList(state.quiz.id);
    } catch (err) {
      console.error('Save error:', err);
      showToast(err.message || 'Failed to save quiz.', 'error', 5000);
    } finally {
      state.saving = false;
      render();
    }
  }

  async function handleDeleteQuiz() {
    if (!state.quiz) return;
    if (!confirm(`Delete "${state.quiz.title}" and all of its people, clues, and past sessions? This cannot be undone.`)) {
      return;
    }

    try {
      await callAdminApi({ action: 'delete_quiz', quiz_id: state.quiz.id });
      showToast('Quiz deleted.', 'info');
      state.selectedQuizId = null;
      await loadQuizList();
    } catch (err) {
      showToast(err.message || 'Could not delete quiz.', 'error');
    }
  }

  init();
})();
