-- ============================================================================
-- Mystery Colleague Quiz — Supabase PostgreSQL Schema
-- ============================================================================
-- Run this entire script in the Supabase SQL Editor (Dashboard -> SQL Editor).
-- It creates all tables, indexes, scoring & validation triggers, clock-sync
-- RPC, Row Level Security (RLS) policies, Realtime publications, and the
-- Storage bucket for uploaded clue media and profile photos.
-- ============================================================================

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.quizzes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (char_length(trim(title)) > 0),
  description TEXT NOT NULL DEFAULT '',
  randomize_order BOOLEAN NOT NULL DEFAULT false,
  timer_clue_1 INTEGER NOT NULL DEFAULT 25 CHECK (timer_clue_1 BETWEEN 5 AND 300),
  timer_clue_2 INTEGER NOT NULL DEFAULT 20 CHECK (timer_clue_2 BETWEEN 5 AND 300),
  timer_clue_3 INTEGER NOT NULL DEFAULT 15 CHECK (timer_clue_3 BETWEEN 5 AND 300),
  points_clue_1 INTEGER NOT NULL DEFAULT 5 CHECK (points_clue_1 >= 0),
  points_clue_2 INTEGER NOT NULL DEFAULT 3 CHECK (points_clue_2 >= 0),
  points_clue_3 INTEGER NOT NULL DEFAULT 1 CHECK (points_clue_3 >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  photo_url TEXT,
  bio_fact TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_people_quiz_order
  ON public.people (quiz_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS public.clues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id UUID NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  clue_number INTEGER NOT NULL CHECK (clue_number IN (1, 2, 3)),
  clue_type TEXT NOT NULL CHECK (clue_type IN ('text', 'image', 'audio', 'video', 'colour')),
  question_text TEXT NOT NULL CHECK (char_length(trim(question_text)) > 0),
  media_url TEXT,
  colour_hex TEXT,
  reveal_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (person_id, clue_number)
);

CREATE INDEX IF NOT EXISTS idx_clues_person
  ON public.clues (person_id, clue_number);

CREATE TABLE IF NOT EXISTS public.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  join_code TEXT NOT NULL UNIQUE CHECK (char_length(join_code) BETWEEN 4 AND 8),
  status TEXT NOT NULL DEFAULT 'lobby'
    CHECK (status IN ('lobby', 'clue_active', 'clue_expired', 'round_reveal', 'results', 'ended')),
  round_order UUID[] NOT NULL DEFAULT '{}',
  current_round_index INTEGER NOT NULL DEFAULT 0 CHECK (current_round_index >= 0),
  current_clue_number INTEGER NOT NULL DEFAULT 1 CHECK (current_clue_number IN (1, 2, 3)),
  timer_duration_seconds INTEGER NOT NULL DEFAULT 25 CHECK (timer_duration_seconds > 0),
  timer_ends_at TIMESTAMPTZ,
  timer_paused_remaining_ms INTEGER,
  results_step INTEGER NOT NULL DEFAULT 0 CHECK (results_step >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_join_code
  ON public.sessions (join_code);

CREATE TABLE IF NOT EXISTS public.players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 40),
  reconnect_token UUID NOT NULL DEFAULT gen_random_uuid(),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_players_session_name_unique
  ON public.players (session_id, lower(trim(name)));

CREATE INDEX IF NOT EXISTS idx_players_session
  ON public.players (session_id, joined_at);

CREATE TABLE IF NOT EXISTS public.answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  player_id UUID NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  round_index INTEGER NOT NULL CHECK (round_index >= 0),
  clue_number INTEGER NOT NULL CHECK (clue_number IN (1, 2, 3)),
  selected_person_id UUID NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  is_correct BOOLEAN NOT NULL DEFAULT false,
  points_awarded INTEGER NOT NULL DEFAULT 0 CHECK (points_awarded >= 0),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, player_id, round_index, clue_number)
);

CREATE INDEX IF NOT EXISTS idx_answers_session_round
  ON public.answers (session_id, round_index, clue_number);

CREATE INDEX IF NOT EXISTS idx_answers_player_round
  ON public.answers (player_id, round_index);

-- ----------------------------------------------------------------------------
-- 2. UPDATED_AT TRIGGER HELPER
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_quizzes_updated_at ON public.quizzes;
CREATE TRIGGER trg_quizzes_updated_at
  BEFORE UPDATE ON public.quizzes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_sessions_updated_at ON public.sessions;
CREATE TRIGGER trg_sessions_updated_at
  BEFORE UPDATE ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. PLAYER JOIN GUARD (PREVENT LATE JOINING ONCE GAME HAS STARTED)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_player_join()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status
  FROM public.sessions
  WHERE id = NEW.session_id;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Session not found.';
  END IF;

  IF v_status <> 'lobby' THEN
    RAISE EXCEPTION 'This game has already started. Late joining is not allowed.';
  END IF;

  NEW.name := trim(NEW.name);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_player_join ON public.players;
CREATE TRIGGER trg_validate_player_join
  BEFORE INSERT ON public.players
  FOR EACH ROW EXECUTE FUNCTION public.validate_player_join();

-- ----------------------------------------------------------------------------
-- 4. ANSWER VALIDATION & AUTOMATIC SCORING TRIGGER
-- ----------------------------------------------------------------------------
-- Guarantees consistent scoring, blocks late/paused submissions, prevents
-- answering after already solving the round, and derives correctness directly
-- from the session's active round_order + quiz point configuration.

CREATE OR REPLACE FUNCTION public.validate_and_score_answer()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_session RECORD;
  v_quiz RECORD;
  v_expected_person_id UUID;
  v_already_correct BOOLEAN;
BEGIN
  SELECT * INTO v_session
  FROM public.sessions
  WHERE id = NEW.session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Game session not found.';
  END IF;

  -- Must be in an active clue
  IF v_session.status <> 'clue_active' THEN
    RAISE EXCEPTION 'Answers are not currently being accepted for this clue.';
  END IF;

  -- Timer must not be paused
  IF v_session.timer_paused_remaining_ms IS NOT NULL THEN
    RAISE EXCEPTION 'The timer is currently paused.';
  END IF;

  -- Timer must not have expired (1.5s grace window for mobile network latency)
  IF v_session.timer_ends_at IS NOT NULL AND NOW() > (v_session.timer_ends_at + INTERVAL '1.5 seconds') THEN
    RAISE EXCEPTION 'Time has expired for this clue.';
  END IF;

  -- Must match the current round and clue
  IF NEW.round_index <> v_session.current_round_index OR NEW.clue_number <> v_session.current_clue_number THEN
    RAISE EXCEPTION 'This clue is no longer active.';
  END IF;

  -- Verify player belongs to this session
  IF NOT EXISTS (
    SELECT 1 FROM public.players
    WHERE id = NEW.player_id AND session_id = NEW.session_id
  ) THEN
    RAISE EXCEPTION 'Player does not belong to this session.';
  END IF;

  -- Prevent answering again if player already answered correctly this round
  SELECT EXISTS (
    SELECT 1 FROM public.answers
    WHERE session_id = NEW.session_id
      AND player_id = NEW.player_id
      AND round_index = NEW.round_index
      AND is_correct = true
  ) INTO v_already_correct;

  IF v_already_correct THEN
    RAISE EXCEPTION 'You have already identified this person.';
  END IF;

  -- Prevent re-selecting a previously wrong guess in the same round
  IF EXISTS (
    SELECT 1 FROM public.answers
    WHERE session_id = NEW.session_id
      AND player_id = NEW.player_id
      AND round_index = NEW.round_index
      AND selected_person_id = NEW.selected_person_id
  ) THEN
    RAISE EXCEPTION 'You have already guessed that person in this round.';
  END IF;

  -- Determine the actual mystery person from round_order (PostgreSQL arrays are 1-indexed)
  v_expected_person_id := v_session.round_order[NEW.round_index + 1];
  IF v_expected_person_id IS NULL THEN
    RAISE EXCEPTION 'Invalid round index for this session.';
  END IF;

  -- Load quiz scoring config
  SELECT points_clue_1, points_clue_2, points_clue_3
  INTO v_quiz
  FROM public.quizzes
  WHERE id = v_session.quiz_id;

  -- Authoritatively set person_id, is_correct, points_awarded, submitted_at
  NEW.person_id := v_expected_person_id;
  NEW.is_correct := (NEW.selected_person_id = v_expected_person_id);
  NEW.submitted_at := NOW();

  IF NEW.is_correct THEN
    IF NEW.clue_number = 1 THEN
      NEW.points_awarded := v_quiz.points_clue_1;
    ELSIF NEW.clue_number = 2 THEN
      NEW.points_awarded := v_quiz.points_clue_2;
    ELSE
      NEW.points_awarded := v_quiz.points_clue_3;
    END IF;
  ELSE
    NEW.points_awarded := 0;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_and_score_answer ON public.answers;
CREATE TRIGGER trg_validate_and_score_answer
  BEFORE INSERT ON public.answers
  FOR EACH ROW EXECUTE FUNCTION public.validate_and_score_answer();

-- ----------------------------------------------------------------------------
-- 5. SERVER CLOCK SYNCHRONISATION RPC
-- ----------------------------------------------------------------------------
-- Allows host and player browsers to measure clock offset against Supabase's
-- database clock so timers stay tightly synchronised across all devices.

CREATE OR REPLACE FUNCTION public.get_server_time()
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
AS $$
  SELECT NOW();
$$;

GRANT EXECUTE ON FUNCTION public.get_server_time() TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. ROW LEVEL SECURITY (RLS) POLICIES
-- ----------------------------------------------------------------------------
-- NOTE: For friendly team events without login/authentication, these policies
-- allow the public anon key to operate the admin, host, and player interfaces.
-- See README.md for instructions on locking down admin/host writes with
-- Supabase Auth in a future version.

ALTER TABLE public.quizzes  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.people   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clues    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.players  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.answers  ENABLE ROW LEVEL SECURITY;

-- Quizzes: full access for anon/authenticated (admin UI uses anon key in v1)
DROP POLICY IF EXISTS "quizzes_all" ON public.quizzes;
CREATE POLICY "quizzes_all" ON public.quizzes
  FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

-- People: full access for anon/authenticated
DROP POLICY IF EXISTS "people_all" ON public.people;
CREATE POLICY "people_all" ON public.people
  FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

-- Clues: full access for anon/authenticated
DROP POLICY IF EXISTS "clues_all" ON public.clues;
CREATE POLICY "clues_all" ON public.clues
  FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

-- Sessions: full access for anon/authenticated
DROP POLICY IF EXISTS "sessions_all" ON public.sessions;
CREATE POLICY "sessions_all" ON public.sessions
  FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

-- Players: select, insert, update (last_seen_at), delete
DROP POLICY IF EXISTS "players_all" ON public.players;
CREATE POLICY "players_all" ON public.players
  FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

-- Answers: allow select & insert only (immutable once submitted — no update/delete)
DROP POLICY IF EXISTS "answers_select" ON public.answers;
CREATE POLICY "answers_select" ON public.answers
  FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "answers_insert" ON public.answers;
CREATE POLICY "answers_insert" ON public.answers
  FOR INSERT TO anon, authenticated
  WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- 7. SUPABASE REALTIME PUBLICATION
-- ----------------------------------------------------------------------------
-- Enables live postgres_changes broadcasts for sessions, players, and answers.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'sessions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sessions;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'players'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.players;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'answers'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.answers;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 8. SUPABASE STORAGE BUCKET FOR UPLOADED MEDIA
-- ----------------------------------------------------------------------------
-- Creates a public bucket 'quiz-media' for profile photos, clue images,
-- audio clips, and video clips.

INSERT INTO storage.buckets (id, name, public)
VALUES ('quiz-media', 'quiz-media', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DROP POLICY IF EXISTS "quiz_media_public_read" ON storage.objects;
CREATE POLICY "quiz_media_public_read" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'quiz-media');

DROP POLICY IF EXISTS "quiz_media_public_insert" ON storage.objects;
CREATE POLICY "quiz_media_public_insert" ON storage.objects
  FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'quiz-media');

DROP POLICY IF EXISTS "quiz_media_public_update" ON storage.objects;
CREATE POLICY "quiz_media_public_update" ON storage.objects
  FOR UPDATE TO anon, authenticated
  USING (bucket_id = 'quiz-media')
  WITH CHECK (bucket_id = 'quiz-media');

DROP POLICY IF EXISTS "quiz_media_public_delete" ON storage.objects;
CREATE POLICY "quiz_media_public_delete" ON storage.objects
  FOR DELETE TO anon, authenticated
  USING (bucket_id = 'quiz-media');
