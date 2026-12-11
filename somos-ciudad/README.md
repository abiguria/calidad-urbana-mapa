# SOMOS CIUDAD · prototipo PWA (v0.1)

App web instalable para reportar en tres toques lo que funciona y lo que falta en la ciudad:
**eje → qué es → tipo (Problema / Funciona bien / Propuesta = enviar)**. GPS y hora automáticos; foto, gravedad, a quién afecta y comentario son opcionales.

- Validación entre ciudadanos estilo Waze: cerca de un problema ajeno aparece «¿Sigue ahí?»; cada reporte guarda confirmaciones «Sigue ahí / Ya se resolvió».
- Regla de seguridad: aviso al entrar y alerta si el GPS marca más de 25 km/h.
- Sin señal: la app y los mosaicos del mapa ya vistos quedan en caché; los reportes se guardan en el teléfono (IndexedDB).
- Exporta GeoJSON (con o sin fotos) desde el menú.
- Fotos reducidas a 1280 px y sin metadatos EXIF.

## Archivos
```
index.html, estilos.css, app.js   interfaz y lógica
datos.js                          catálogo de ejes y categorías (con etiqueta OSM)
sw.js, manifest.webmanifest       PWA (sin señal, instalable)
icons/                            Maki y Temaki (CC0)
vendor/                           Leaflet
```

## Siguiente paso: servidor
En `app.js`, `ENDPOINT` está en `null`, así que cada teléfono guarda solo sus reportes. Para un mapa compartido:
Cloudflare Worker que recibe `POST multipart` (`reporte` JSON + `foto`), guarda en D1 y la foto en R2.
