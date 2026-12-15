-- SOMOS CIUDAD: gamificación (rango, validaciones en sitio, «Tu impacto»)
ALTER TABLE confirmaciones ADD COLUMN cerca INTEGER NOT NULL DEFAULT 0;   -- 1 si se validó a ≤300 m del punto
CREATE INDEX IF NOT EXISTS idx_conf_participante ON confirmaciones (participante, creado);
CREATE INDEX IF NOT EXISTS idx_reportes_participante ON reportes (participante, moderacion);
