# Chat de videos

Página estática tipo WhatsApp para GitHub Pages, conectada a Supabase.

## Orden de configuración

1. Crea un proyecto Supabase nuevo.
2. Ejecuta `01-base-de-datos-supabase.sql` completo en SQL Editor.
3. Guarda el `owner_claim_code` que muestra la última consulta.
4. Coloca en `config.js` solo la URL del proyecto y la publishable/anon key.
5. Publica `index.html`, `config.js`, `styles.css`, `app.js`, `manifest.webmanifest`, `icon.svg` y `.nojekyll` en GitHub Pages.
6. Crea la cuenta de Jason en la página y reclama la propiedad con el código.
7. Configura en Supabase Authentication la URL de GitHub Pages como Site URL y Redirect URL.
8. Conecta a jeygit por la ruta segura de Muse y crea el vigilante cada 5 segundos siguiendo `02-prompt-configuracion-completa.txt`.

## Seguridad

- La publishable/anon key puede estar en la página; RLS y Supabase Auth protegen los datos.
- Nunca publiques la `service_role` key, un token personal, contraseñas ni el `owner_claim_code`.
- jeygit no puede escribir en `instrucciones-diarias`; la base de datos lo bloquea.
- Total: **2001 chats** = 1 grupal de instrucciones + `chat1` privado con jeygit + `chat2` a `chat2000` para amigos con códigos de invitación separados.
- El vigilante solo está pendiente del chat grupal y de `chat1`; ningún chat de amigos lo despierta.
- Tocar la tarjeta diaria abre el **Historial**: tarjetas programadas futuras opacas arriba, hoy y días pasados, cada una con horas, duración, correo de YouTube, complicaciones, likes/comentarios y videos vistos.
- Arriba del historial: botón **Abrir chat** (lleva a `chat1`) y botón **Descargar lista TXT** (título y canal de todos los videos vistos, desde la tabla `watched_videos`).

## Móvil

- Diseño móvil primero, tipo WhatsApp: lista, conversación y estado ocupan una pantalla completa cada uno, con botón para volver.
- Respeta las áreas seguras (notch y barra inferior), usa la altura real visible para que el teclado no tape el cuadro de escritura y los campos usan 16px para evitar el zoom automático de iOS.
- Botones y filas de chat con objetivos táctiles grandes; el cuadro de mensaje crece con el texto y el botón de enviar es circular.
- Se puede agregar a la pantalla de inicio como app (manifest + icono).
- Para ahorrar datos y batería, al entrar solo se cargan los 2 chats principales y los primeros 48 chats privados; buscar `chat123` consulta directamente ese chat en Supabase en vez de descargar los 1999 de amigos.
