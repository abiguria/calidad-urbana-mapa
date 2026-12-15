-- SOMOS CIUDAD: municipios, retos, invitaciones y credenciales de rango
ALTER TABLE reportes ADD COLUMN municipio TEXT;                 -- id del municipio (geoBoundaries ADM2)
CREATE INDEX IF NOT EXISTS idx_reportes_municipio ON reportes (municipio, moderacion, recibido);
CREATE TABLE IF NOT EXISTS codigos (                            -- código para invitar vecinos
  codigo TEXT PRIMARY KEY, participante TEXT NOT NULL UNIQUE, creado TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invitados (                          -- quién invitó a quién (uno por invitado)
  participante TEXT PRIMARY KEY, invitador TEXT NOT NULL, creado TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_invitados_invitador ON invitados (invitador);
CREATE TABLE IF NOT EXISTS credenciales (                       -- credencial temporal de rango para canjear beneficios
  codigo TEXT PRIMARY KEY, rango TEXT NOT NULL, nivel INTEGER NOT NULL, expira TEXT NOT NULL);
