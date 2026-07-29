-- ARKA: Face Embeddings Table + Schema Enhancements
-- Separates embeddings from people table for multi-photo support
-- Adds device_info to recognition_logs, status enum to sos_alerts

-- ============================================================
-- 1. Face Embeddings Table (supports multiple photos per person)
-- ============================================================

CREATE TABLE IF NOT EXISTS face_embeddings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  embedding VECTOR(512) NOT NULL,
  model_version TEXT NOT NULL DEFAULT 'ArcFace',
  source_image_path TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ivfflat index for cosine similarity search
-- lists=100 is appropriate for up to ~10k embeddings
CREATE INDEX IF NOT EXISTS idx_face_embeddings_person 
  ON face_embeddings(person_id);

CREATE INDEX IF NOT EXISTS idx_face_embeddings_vector 
  ON face_embeddings USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

-- RLS
ALTER TABLE face_embeddings ENABLE ROW LEVEL SECURITY;

-- Patients can read embeddings for their own people
DROP POLICY IF EXISTS "Patients read own face embeddings" ON face_embeddings;
CREATE POLICY "Patients read own face embeddings" ON face_embeddings
  FOR SELECT USING (
    person_id IN (SELECT id FROM people WHERE patient_id = auth.uid())
  );

-- Caretakers can read embeddings for their patients' people
DROP POLICY IF EXISTS "Caretakers read patient face embeddings" ON face_embeddings;
CREATE POLICY "Caretakers read patient face embeddings" ON face_embeddings
  FOR SELECT USING (
    person_id IN (
      SELECT p.id FROM people p 
      JOIN profiles pr ON p.patient_id = pr.id 
      WHERE pr.caretaker_id = auth.uid()
    )
  );

-- Caretakers can insert embeddings for their patients' people
DROP POLICY IF EXISTS "Caretakers insert face embeddings" ON face_embeddings;
CREATE POLICY "Caretakers insert face embeddings" ON face_embeddings
  FOR INSERT WITH CHECK (
    person_id IN (
      SELECT p.id FROM people p 
      JOIN profiles pr ON p.patient_id = pr.id 
      WHERE pr.caretaker_id = auth.uid()
    )
  );

-- Caretakers can delete embeddings for their patients' people
DROP POLICY IF EXISTS "Caretakers delete face embeddings" ON face_embeddings;
CREATE POLICY "Caretakers delete face embeddings" ON face_embeddings
  FOR DELETE USING (
    person_id IN (
      SELECT p.id FROM people p 
      JOIN profiles pr ON p.patient_id = pr.id 
      WHERE pr.caretaker_id = auth.uid()
    )
  );

-- Service-role bypass: allow backend (using service key) full access
-- This is handled automatically by Supabase when using the service_role key


-- ============================================================
-- 2. Migrate existing embeddings from people table
-- ============================================================

-- Copy any existing embeddings from the people.face_embedding column
INSERT INTO face_embeddings (person_id, embedding, model_version, source_image_path)
SELECT id, face_embedding, 'ArcFace', image_path
FROM people
WHERE face_embedding IS NOT NULL
ON CONFLICT DO NOTHING;


-- ============================================================
-- 3. Add device_info to recognition_logs
-- ============================================================

ALTER TABLE recognition_logs 
  ADD COLUMN IF NOT EXISTS device_info JSONB;


-- ============================================================
-- 4. Add status enum to sos_alerts (replaces boolean resolved)
-- ============================================================

-- Create the enum type
DO $$ BEGIN
  CREATE TYPE sos_status AS ENUM ('active', 'acknowledged', 'resolved');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Add status column
ALTER TABLE sos_alerts 
  ADD COLUMN IF NOT EXISTS status sos_status DEFAULT 'active';

-- Migrate existing data: resolved=true → 'resolved', resolved=false → 'active'
UPDATE sos_alerts SET status = 'resolved' WHERE resolved = TRUE AND status IS NULL;
UPDATE sos_alerts SET status = 'active' WHERE resolved = FALSE AND status IS NULL;

-- Add index on status for fast queries
CREATE INDEX IF NOT EXISTS idx_sos_alerts_status 
  ON sos_alerts(patient_id, status);


-- ============================================================
-- 5. pgvector similarity search function
-- ============================================================

-- Function to find the best face match for a patient using cosine distance
CREATE OR REPLACE FUNCTION find_face_match(
  query_embedding VECTOR(512),
  target_patient_id UUID,
  match_threshold FLOAT DEFAULT 0.68
)
RETURNS TABLE (
  person_id UUID,
  person_name TEXT,
  relationship TEXT,
  distance FLOAT,
  confidence INT,
  embedding_id UUID
) AS $$
BEGIN
  RETURN QUERY
  SELECT 
    p.id AS person_id,
    p.name AS person_name,
    p.relationship,
    (fe.embedding <=> query_embedding)::FLOAT AS distance,
    GREATEST(0, LEAST(100, (100 - ((fe.embedding <=> query_embedding) / match_threshold) * 40)))::INT AS confidence,
    fe.id AS embedding_id
  FROM face_embeddings fe
  JOIN people p ON fe.person_id = p.id
  WHERE p.patient_id = target_patient_id
  ORDER BY fe.embedding <=> query_embedding
  LIMIT 1;
END;
$$ LANGUAGE plpgsql STABLE;


-- ============================================================
-- 6. Enable Realtime on sos_alerts for instant notifications
-- ============================================================

-- Enable Realtime publication for sos_alerts table
ALTER PUBLICATION supabase_realtime ADD TABLE sos_alerts;
