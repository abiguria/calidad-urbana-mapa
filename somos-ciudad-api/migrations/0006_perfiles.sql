-- Perfil desde el rango Reportero: nombre de usuario (público) y correo (privado, nunca se publica).
CREATE TABLE IF NOT EXISTS perfiles (
  participante      TEXT PRIMARY KEY,
  usuario           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  correo            TEXT NOT NULL,
  correo_verificado TEXT,
  creado            TEXT NOT NULL,
  actualizado       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS codigos_correo (
  participante TEXT PRIMARY KEY,
  codigo       TEXT NOT NULL,
  intentos     INTEGER NOT NULL DEFAULT 0,
  expira       TEXT NOT NULL
);
