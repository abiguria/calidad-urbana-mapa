-- Verificación de celular para canjear beneficios con aliados y recuperar la cuenta.
-- Se guarda solo una huella HMAC del número (nunca el número en claro).
CREATE TABLE IF NOT EXISTS celulares (
  participante TEXT PRIMARY KEY,
  tel_huella   TEXT NOT NULL UNIQUE,
  verificado   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS envios_sms (
  participante TEXT NOT NULL,
  tel_huella   TEXT NOT NULL,
  creado       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_envios_sms ON envios_sms (participante, creado);
CREATE INDEX IF NOT EXISTS idx_envios_sms_tel ON envios_sms (tel_huella, creado);
