-- Llaves de acceso (passkeys / WebAuthn): Face ID o huella del propio teléfono.
-- Solo se guarda la clave pública; la cara o la huella nunca salen del teléfono.
CREATE TABLE IF NOT EXISTS llaves (
  id           TEXT PRIMARY KEY,      -- credential id (base64url)
  participante TEXT NOT NULL,
  clave        TEXT NOT NULL,         -- clave pública SPKI (base64url)
  alg          INTEGER NOT NULL,      -- -7 ES256 | -257 RS256
  creado       TEXT NOT NULL,
  usado        TEXT
);
CREATE INDEX IF NOT EXISTS idx_llaves_participante ON llaves (participante);
CREATE TABLE IF NOT EXISTS retos_llave (
  reto         TEXT PRIMARY KEY,
  participante TEXT,
  expira       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sesiones_llave (
  token        TEXT PRIMARY KEY,
  participante TEXT NOT NULL,
  expira       TEXT NOT NULL
);
