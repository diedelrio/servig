# Video «Despiece en la web» (fuente)

Genera `frontend/public/videos/despiece-publico.mp4` (la carpeta `public` se sirve tal cual: con el sitio desplegado, el video queda en `/videos/despiece-publico.mp4`) (1280×720, 30 fps, voz Microsoft Helena es-ES).

1. `npm i playwright-core ffmpeg-static` en esta carpeta (necesita Chrome instalado).
2. Con el sitio en marcha y `gsis.publicEnabled = 1`: `node capture.mjs && node capture2.mjs` (capturas reales de /despiece con BDCDD12).
3. Voz: `powershell -File tts.ps1 -Dir <esta carpeta>` (lee `script.json`), luego `node timing.mjs && node data.mjs`.
4. `node render.mjs` (fotogramas) y `ffmpeg -framerate 30 -i frames/f%05d.jpg -i narration.wav -c:v libx264 -pix_fmt yuv420p -c:a aac despiece-publico.mp4`.

El guion y los textos en pantalla están en `script.json`; la animación, en `video.html` (`?t=12.5` muestra un instante).
