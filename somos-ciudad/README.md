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

## Servidor (Cloudflare) · v0.2
La carpeta `somos-ciudad-api/` despliega **un solo Worker** que sirve la app y la API `/api` (D1 para reportes, R2 para fotos).
Cada reporte entra como *pendiente*; solo lo aprobado en `moderar.html` aparece en el mapa de todos. Sus fotos se publican solo con «Aprobar»; «Aprobar sin foto» borra la foto.
El despliegue es automático con GitHub Actions (`.github/workflows/desplegar-somos-ciudad.yml`) usando los secretos `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` y `MOD_KEY`.
Prueba local: `cd somos-ciudad-api && npm install && echo 'MOD_KEY="prueba"' > .dev.vars && npm run dev`.
En GitHub Pages la app sigue funcionando sin servidor (solo en el teléfono).
