-- SOMOS CIUDAD: esquema inicial
CREATE TABLE IF NOT EXISTS reportes (
  id TEXT PRIMARY KEY,
  creado TEXT NOT NULL,            -- hora en el teléfono
  recibido TEXT NOT NULL,          -- hora en el servidor
  participante TEXT NOT NULL,      -- identificador anónimo
  version TEXT,
  lat REAL NOT NULL, lon REAL NOT NULL,
  precision_m INTEGER, ubicacion TEXT,
  eje TEXT NOT NULL, categoria TEXT NOT NULL, tipo TEXT NOT NULL,
  gravedad INTEGER, afecta TEXT, comentario TEXT,
  foto_key TEXT,                   -- clave en R2 (privada hasta aprobarse)
  moderacion TEXT NOT NULL DEFAULT 'pendiente',  -- pendiente | aprobado | rechazado
  foto_publica INTEGER NOT NULL DEFAULT 0,
  moderado TEXT,
  ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_reportes_mod ON reportes (moderacion, lat, lon);
CREATE INDEX IF NOT EXISTS idx_reportes_ip ON reportes (ip_hash, recibido);

CREATE TABLE IF NOT EXISTS confirmaciones (
  reporte_id TEXT NOT NULL,
  participante TEXT NOT NULL,
  voto TEXT NOT NULL CHECK (voto IN ('sigue','resuelto')),
  creado TEXT NOT NULL,
  PRIMARY KEY (reporte_id, participante)
);
