# TROPSIQ — Football Intelligence Platform

*Decode the Game.* (Antes se llamaba **CanchaTag**.)

Es un programa básico, al estilo de Nacsport o LongoMatch, que funciona **en el navegador**. No necesita instalación ni internet.

## Cómo abrirlo
**Programa de escritorio (recomendado):** descarga `TROPSIQ_x.y.z_x64-setup.exe` de la página de
[Releases](https://github.com/ramosum24-crypto/canchatag/releases/latest) e instálalo. No pide permisos de administrador.
Cuando haya una versión nueva aparece el botón verde **⬆ Actualizar a x.y.z** arriba a la derecha: un clic y se reinicia ya actualizado.
Quien tenga instalado CanchaTag (2.1.0 o anterior) recibe TROPSIQ como una actualización normal: el instalador quita el programa viejo y conserva todos los análisis guardados.

**En el navegador (sin instalar):** abre `src/index.html` en Chrome o Edge.

Luego pulsa **Abrir video** y elige el archivo del partido, o **arrástralo** a la ventana. Lo más compatible es **MP4 (H.264)**.

> El video **no se copia ni se sube** a ningún lado: se reproduce desde tu computadora.
> Al volver a abrir el programa aparece **↻ Reconectar último video**, que lo carga con un clic. Si ya hay permiso, el video se carga solo.

## Flujo de trabajo
1. **Etiqueta**: reproduce el video y, cuando pase algo, pulsa un botón de **evento** (por ejemplo "Pérdida") o su tecla (`R`).
   - El clip guarda unos segundos **antes** y **después** del clic. Se configuran en *Editar panel*.
   - En modo **duración** (⏱) pulsas una vez al empezar y otra al terminar. Sirve, por ejemplo, para la posesión.
2. **Describe**: el evento recién creado queda seleccionado. Pulsa sus **descriptores**: zona, carril, resultado o jugadora.
3. **Ubica**: en la **mini-cancha** del panel (ataque siempre hacia la derecha):
   - **Clic** = el punto donde pasó la acción.
   - **Arrastrar** = origen y destino (pase, tiro, conducción).
   - Con *Autocompletar zona y carril* activado, se marcan solos los descriptores de zona (tercio) y carril, si existen en el panel.
4. **Dibuja**: pausa y elige una herramienta. Cada dibujo queda **anclado a ese instante** (marcador amarillo ▼ en la línea de tiempo) y se vincula al evento que lo contiene.
   - Al reproducir (o al ver los clips), el video se **congela** en ese instante durante los segundos indicados en ❄ (3 s por defecto), muestra el dibujo y sigue solo. *Auto-pausa: no* desactiva esto.
   - Herramientas: lápiz, flecha, **flecha curva** (arrastra, mueve para curvar, clic para fijar), línea, **línea conectada** (clic en cada punto, doble clic o Enter para terminar), círculo, **foco** (oscurece todo menos la jugadora) y zona.
   - Para editar o borrar un dibujo, haz clic en su marcador ▼ y usa ↶ o *Limpiar*.
5. **Revisa**:
   - En la **línea de tiempo**, cada fila es un tipo de evento. Haz clic para saltar a esa jugada.
   - La **lista de eventos** tiene filtros combinados: añade varias condiciones (evento, descriptores, "con ubicación", "con dibujo") y elige **Todas (Y)** o **Alguna (O)**. En modo Y, los tipos de evento elegidos se suman entre sí, porque un evento solo tiene un tipo.
   - La **matriz** cuenta eventos × descriptores. Haz clic en un número para filtrar esos clips.
   - El **mapa** muestra los eventos filtrados como puntos y flechas (por color de evento) o como **mapa de calor** del origen o del destino.
6. **Presenta**: pulsa **▶ Ver clips filtrados** para reproducir seguidos todos los clips del filtro, con sus pausas tácticas.
7. **Guarda**:
   - El análisis se guarda **automáticamente** en el navegador.
   - **Guardar proyecto** descarga un `.json` de respaldo (incluye ubicaciones y dibujos). Los `.json` de la versión anterior se abren sin problema.
   - **Exportar CSV** genera una tabla para Excel, con separador `;`, coordenadas X/Y y número de dibujos.

## Atajos de teclado
| Tecla | Acción |
|---|---|
| Espacio | Reproducir / pausa |
| J | Atrás. Repite para ir más rápido (1×, 2×, 4×). Si va rápido hacia adelante, primero frena |
| K | Pausa |
| L | Adelante. Repite para subir la velocidad (1× → 1.5× → 2× → 4×) |
| ← / → | Atrás / adelante 5 s |
| Shift + ← / → | Cuadro por cuadro |
| Q, W, E, R, T, Y, U, I, O, P | Eventos de la plantilla |
| 1 a 6, Z, X | Descriptores de zona, carril y resultado |
| Enter | Terminar la línea conectada o fijar la flecha curva |
| Supr | Borrar el evento seleccionado (o el dibujo, si estás dibujando) |
| Esc | Cancelar el trazo / salir del modo dibujo |

J, K y L están reservadas: no se pueden asignar a eventos ni descriptores.

## Personalizar el panel
En **Editar panel** puedes:
- Crear, renombrar o quitar eventos y descriptores.
- Cambiar colores, teclas y segundos antes y después.
- Usar **Exportar panel** e **Importar panel** para compartir la misma plantilla con todo el cuerpo técnico.

La plantilla inicial incluye estos elementos:
- **Eventos:** ataque posicional, contraataque, transición defensiva, pérdida, recuperación, tiro, córner, tiro libre, gol a favor y gol en contra.
- **Descriptores:** zona (defensiva, media, ofensiva), carril (izquierdo, central, derecho), resultado (exitoso, fallido) y jugadora (#1 a #11).

El autocompletado de zona y carril reconoce grupos llamados "Zona"/"Tercio" y "Carril"/"Pasillo"/"Banda", con nombres como *Defensiva / Inicio*, *Media / Creación* y *Ofensiva / Finalización*, o *Izquierdo / Central / Derecho*.

## Tracking (posiciones de todas las jugadoras)
El botón **Tracking** abre datos de posiciones y muestra una cancha 2D debajo del video, sincronizada con él. Acepta:
- **Una carpeta de [pitch-replay](https://github.com/ramosum24-crypto/pitch-replay)** con `match.json` y `frames.parquet` (y `view.parquet` si existe).
- **Los dos CSV de tracking de Metrica** (`..._RawTrackingData_Home_Team.csv` y `..._Away_Team.csv`), como los datos abiertos de muestra de Metrica Sports.

También puedes arrastrar la carpeta o los archivos a la ventana.

**Sincronizar:** pausa el video justo en el saque inicial y pulsa **⚽ El saque inicial es ahora**. Afina con −1 s, −1 fot., +1 fot. y +1 s, o escribe el desfase en segundos (el segundo del video donde empieza el tracking). Sin video, usa la barra para recorrer el tracking.

**Qué muestra:**
- **Forma**: el polígono que encierra a cada equipo (sin la arquera), con su ancho, largo y área.
- **Línea defensiva**: la jugadora más retrasada, y su altura desde la propia línea de fondo.
- **Espacios**: qué equipo llega antes a cada metro cuadrado de la cancha.
- **Estelas** de los últimos 2 s y etiquetas con dorsal o km/h (en naranja los sprints, más de 25 km/h).
- **Posesión y pases** acumulados hasta ese momento.
- **Clic en una jugadora**: su velocidad y los metros que lleva recorridos.

Elige en **Nuestro equipo** cuál es el tuyo. Si la dirección de ataque sale al revés, marca **Invertir dirección**.

**Ubicación automática:** con **Ubicar eventos con el balón** activado, cada evento que etiquetas toma la posición del balón en ese instante. Con ella se marcan la zona y el carril y, si el tracking trae dorsales (Metrica), la jugadora más cercana. El botón **⚽ Del tracking**, junto a la mini-cancha, hace lo mismo con el evento seleccionado.

Los cálculos siguen las reglas de pitch-replay: solo cuentan las posiciones observadas y los fotogramas donde la cámara ve la cancha. Posesión y pases son estimaciones por cercanía al balón (2,5 m). El proyecto guarda la sincronía y tu equipo, pero no los datos: al reabrir el partido, vuelve a abrir el tracking.

## Formato del proyecto (.json, versión 2)
- `events[].loc`: `{ x, y }` o `{ x, y, x2, y2 }`, de 0 a 100, con el ataque hacia la derecha.
- `telestrations[]`: `{ id, t, duration, eventId, shapes }`. `t` es el segundo exacto; `eventId` es `null` si es una anotación libre.
- `id`: identifica el proyecto para reconectar su video.
- `tracking`: `{ key, label, offset, team, flip }` o `null`. Solo la sincronía y los ajustes, no las posiciones.

## Límites de esta versión
- Solo un video por proyecto y una cámara a la vez.
- No exporta los clips como video. Para eso necesitas una herramienta como ffmpeg o un programa de edición, usando los tiempos del CSV.
- Retroceder con J depende de lo rápido que el navegador salte por el video: en archivos con pocos fotogramas clave puede verse a saltos.
- La reconexión del video solo funciona en Chrome y Edge. En Firefox hay que volver a abrir el archivo.
- Los datos del navegador se pierden si borras los datos de navegación. Por eso conviene usar **Guardar proyecto** después de cada partido.

## Archivos
- `src/index.html`, `src/styles.css`, `src/app.js`: la aplicación (interfaz, diseño y lógica).
- `src/tracking.js`: tracking, cancha 2D y estadísticas (adaptadas de pitch-replay, MIT).
- `src/vendor/hyparquet.js`: lector de archivos `.parquet` (hyparquet, MIT).
- `src/assets/`: logo de TROPSIQ (isotipo principal y versión reducida).
- `src-tauri/`: el programa de escritorio (Tauri): configuración, icono y actualizador.
- `src-tauri/windows/hooks.nsh`: paso del instalador que reemplaza una instalación vieja de CanchaTag.
- `scripts/release.mjs`: publica una versión nueva.

## Para desarrollar y publicar versiones
Necesitas Node.js, Rust y Visual Studio Build Tools con el Windows SDK (ya instalados en esta computadora). Usa **PowerShell**, no Git Bash: en Git Bash el comando `link` de Git tapa al enlazador de Visual Studio. Los scripts cargan solos el entorno de compilación con `scripts/msvc-env.ps1`.

```powershell
npm install
. .\scripts\msvc-env.ps1
npm run dev
```
Abre el programa en modo desarrollo; los cambios en `src/` se ven al recargar (Ctrl+R).

Para publicar una versión nueva (la versión debe ser mayor que la actual):
```powershell
npm run release -- 2.1.0 "Qué cambió"
```
El script cambia el número de versión, compila y **firma** el instalador, guarda los cambios en git y crea el Release en GitHub con el instalador y `latest.json`. Los programas instalados lo detectan al abrirse.
Con `--dry` al final solo compila, sin publicar.

**Importante:** la clave de firma está en `C:\Users\<tu usuario>\.tauri\canchatag.key` y **no** se sube a GitHub. Haz una copia de seguridad (por ejemplo, en un USB o un gestor de contraseñas): si se pierde, los programas ya instalados no podrán actualizarse y habría que reinstalarlos a mano.

Por compatibilidad, algunos nombres internos siguen siendo los de CanchaTag: el `identifier` (`com.canchatag.desktop`, que define la carpeta de datos), el repositorio de GitHub (de ahí se descargan las actualizaciones), la clave de firma y las claves de guardado del navegador. Cambiarlos haría perder los análisis guardados o cortaría las actualizaciones.
