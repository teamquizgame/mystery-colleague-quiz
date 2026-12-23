-- ============================================================================
-- Mystery Colleague Quiz — Sample Seed Data
-- ============================================================================
-- Run this script AFTER schema.sql in the Supabase SQL Editor to populate a
-- ready-to-play sample quiz with 6 fictional colleagues and mixed clue types.
-- You can edit or add media (photos, audio, video) to these people in
-- /admin.html at any time.
-- ============================================================================

DO $$
DECLARE
  v_quiz_id UUID;
  v_p1 UUID;
  v_p2 UUID;
  v_p3 UUID;
  v_p4 UUID;
  v_p5 UUID;
  v_p6 UUID;
BEGIN
  -- Create sample quiz
  INSERT INTO public.quizzes (
    title,
    description,
    randomize_order,
    timer_clue_1,
    timer_clue_2,
    timer_clue_3,
    points_clue_1,
    points_clue_2,
    points_clue_3
  )
  VALUES (
    'Team Discovery — Sample Quiz',
    'A ready-to-test sample quiz featuring six fictional colleagues and a mix of text and colour clues. Try uploading audio, images, or video in the Admin panel!',
    false,
    25, 20, 15,
    5, 3, 1
  )
  RETURNING id INTO v_quiz_id;

  -- Person 1: Jamie Patel
  INSERT INTO public.people (quiz_id, name, bio_fact, sort_order)
  VALUES (v_quiz_id, 'Jamie Patel', 'Hosted a late-night indie radio show during university.', 0)
  RETURNING id INTO v_p1;

  INSERT INTO public.clues (person_id, clue_number, clue_type, question_text, colour_hex, reveal_note) VALUES
    (v_p1, 1, 'colour', 'Whose favourite colour is this?', '#0D9488', 'Deep Teal (#0D9488)'),
    (v_p1, 2, 'text',   'Who has visited every continent except Antarctica?', NULL, 'Has been to 34 countries so far.'),
    (v_p1, 3, 'text',   'Who once worked as a student radio presenter?', NULL, 'Hosted "Midnight Vinyl" every Thursday.');

  -- Person 2: Samira Chen
  INSERT INTO public.people (quiz_id, name, bio_fact, sort_order)
  VALUES (v_quiz_id, 'Samira Chen', 'Bakes sourdough every Sunday morning and names every starter.', 1)
  RETURNING id INTO v_p2;

  INSERT INTO public.clues (person_id, clue_number, clue_type, question_text, colour_hex, reveal_note) VALUES
    (v_p2, 1, 'text',   'Whose go-to karaoke song is "Mr. Brightside"?', NULL, 'Never turns down the microphone.'),
    (v_p2, 2, 'colour', 'Whose favourite colour is this?', '#F59E0B', 'Warm Amber (#F59E0B)'),
    (v_p2, 3, 'text',   'Who has a 6-year-old sourdough starter named "Clint Yeastwood"?', NULL, 'Brings fresh loaves to Monday standups.');

  -- Person 3: Liam O''Connor
  INSERT INTO public.people (quiz_id, name, bio_fact, sort_order)
  VALUES (v_quiz_id, 'Liam O''Connor', 'Completed an ultramarathon across the coastal trail last autumn.', 2)
  RETURNING id INTO v_p3;

  INSERT INTO public.clues (person_id, clue_number, clue_type, question_text, colour_hex, reveal_note) VALUES
    (v_p3, 1, 'text',   'Who drinks black filter coffee even when it is 30 degrees outside?', NULL, 'Owns four different pour-over drippers.'),
    (v_p3, 2, 'text',   'Who speaks three languages fluently, including Irish?', NULL, 'English, Irish, and Spanish.'),
    (v_p3, 3, 'colour', 'Whose favourite colour is this?', '#1D4ED8', 'Cobalt Blue (#1D4ED8)');

  -- Person 4: Priya Nair
  INSERT INTO public.people (quiz_id, name, bio_fact, sort_order)
  VALUES (v_quiz_id, 'Priya Nair', 'Built a custom mechanical keyboard from scratch during lockdown.', 3)
  RETURNING id INTO v_p4;

  INSERT INTO public.clues (person_id, clue_number, clue_type, question_text, colour_hex, reveal_note) VALUES
    (v_p4, 1, 'colour', 'Whose favourite colour is this?', '#7C3AED', 'Electric Violet (#7C3AED)'),
    (v_p4, 2, 'text',   'Who has won a local pub trivia championship three years running?', NULL, 'Team name: "Ctrl+Alt+Defeat".'),
    (v_p4, 3, 'text',   'Who hand-soldered their own split ergonomic keyboard?', NULL, 'Uses silent tactile switches at work.');

  -- Person 5: Noah Williams
  INSERT INTO public.people (quiz_id, name, bio_fact, sort_order)
  VALUES (v_quiz_id, 'Noah Williams', 'Adopted two retired racing greyhounds who sleep 20 hours a day.', 4)
  RETURNING id INTO v_p5;

  INSERT INTO public.clues (person_id, clue_number, clue_type, question_text, colour_hex, reveal_note) VALUES
    (v_p5, 1, 'text',   'Who can solve a Rubik''s Cube in under 45 seconds?', NULL, 'Personal best is 38 seconds.'),
    (v_p5, 2, 'colour', 'Whose favourite colour is this?', '#DC2626', 'Crimson Red (#DC2626)'),
    (v_p5, 3, 'text',   'Who owns two retired racing greyhounds named Dash and Noodle?', NULL, 'They regularly appear on video calls.');

  -- Person 6: Chloe Dubois
  INSERT INTO public.people (quiz_id, name, bio_fact, sort_order)
  VALUES (v_quiz_id, 'Chloe Dubois', 'Restores vintage 1970s film cameras as a weekend hobby.', 5)
  RETURNING id INTO v_p6;

  INSERT INTO public.clues (person_id, clue_number, clue_type, question_text, colour_hex, reveal_note) VALUES
    (v_p6, 1, 'text',   'Who once accidentally got locked inside a museum after closing time?', NULL, 'Security let them out 20 minutes later.'),
    (v_p6, 2, 'text',   'Who plays cello in a community orchestra every Tuesday night?', NULL, 'Started playing at age nine.'),
    (v_p6, 3, 'colour', 'Whose favourite colour is this?', '#059669', 'Emerald Green (#059669)');
END $$;
