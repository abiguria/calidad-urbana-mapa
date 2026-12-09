# Calidad Urbana: mapa web

Mapa en Leaflet con los puntos **verificados** del mapeo ciudadano. Se publica con GitHub Pages y se embebe en syntropy.earth (Wix).

```
index.html            mapa (Leaflet, sin dependencias locales)
data/puntos.geojson   puntos verificados: sin autores ni correos
data/resumen.json     fecha de actualización y conteos
fotos/                solo fotos revisadas sin caras ni placas, 640 px, sin metadatos
```

## Actualizar después de cada revisión
```
python analisis/analisis_levantamiento.py --salida salida/ --publicar ruta/al/repo
cd ruta/al/repo && git add -A && git commit -m "Actualiza puntos" && git push
```
Pages se actualiza solo en uno o dos minutos y el iframe de Wix muestra la versión nueva.

## Embeber en Wix
En el editor de Wix: **Agregar → Insertar código → Insertar un sitio** (Embed a Site), y pega la URL de Pages.
Ajusta el marco a todo el ancho y unos 700 px de alto.

## Privacidad
El sitio de Pages es público. Solo entra lo marcado `verificado = si` en `revision.csv`, y una foto solo si `foto_publicable = si`.
