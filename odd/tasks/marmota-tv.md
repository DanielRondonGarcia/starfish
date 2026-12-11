# Marmota TV — fork of Starfish for LG webOS (OLED48C5PSA, webOS 26)
Phased fork. Phase 3 compatibility checks are closed; persistent installation and broader coexistence validation remain in later phases.
Decisions: brand and on-TV paths become Marmota TV; internal code names (tvweb.js, functions) stay for upstream merges.

## Specs

S15 (SSH scope): "osea, por ssh ya cambie pasword y agregue una llave ssh, no hay que revisar nada alli ni modifcar nada"

S1 (audit): "Documenta los resultados en `docs/AUDIT.md`." "Clasifica los hallazgos por criticidad y establece un plan de implementación."
S2 (baseline): "Ejecuta las pruebas correspondientes después de cada fase. Distingue los resultados realmente observados de las pruebas simuladas o pendientes." "Si tienes acceso SSH al televisor, limita las verificaciones iniciales a consultas de solo lectura."
S3 (read-only default): "Implementa un modo exclusivamente de lectura, habilitado por defecto." "Separa las funcionalidades de monitorización de las funcionalidades de control."
S4 (admin auth): "El dashboard no debe exponer operaciones administrativas sin autenticación."
S5 (explicit enablement): "Las operaciones de apagado, reinicio, menú de servicio y modificaciones del hardware deberán requerir habilitación explícita."
S6 (hosts): "En particular, evita que el proyecto regenere, sustituya o desmonte `/etc/hosts` sin autorización expresa."
S7 (no telnet): "No habilites Telnet ni implementes fallback automático hacia Telnet." "Prioriza el acceso mediante SSH y redes privadas como Tailscale."
S8 (web hardening): "Command injection." "Validación de entradas." "XSS." "CSRF." "Path traversal." "Exposición de credenciales." "Permisos de archivos."
S9 (TV storage, CLAUDE.md): "every app and helper sets `RLIMIT_CORE` to 0 at start. Logs keep at most the current and previous run"
S10 (tests): "Seguridad de endpoints." (from the minimum test list in section 14)

S11 (screen off): "pilas, si está encendido, solo que puse el apagado de pantalla, esos casos donde uno quiere escuchar pero no ver."
S12 (AVS): "Por tanto, no deben utilizarse como mediciones instantáneas de corriente ni para calcular el consumo eléctrico."

S13 (coexistence): "CleanYourTV debe continuar funcionando como launcher principal y gestor de las personalizaciones existentes."
S14 (defaults): "Deshabilita por defecto cualquier funcionalidad de Starfish que pueda competir con CleanYourTV."

S16 (APL): "Implementa este cálculo preferiblemente dentro del runtime existente de Starfish, sin crear procesos externos innecesarios." "Verifica matemáticamente el algoritmo mediante pruebas unitarias."
S17 (static frames): "No interpretes automáticamente un valor repetido como un sensor bloqueado: podría tratarse de contenido estático válido."

S18 (formula): "P = P_base + K_modo × APL_normalizado^gamma × brillo_normalizado". "No consideres esta fórmula físicamente validada."
S19 (explicit profiles): "Los coeficientes deben ser configurables y permitir calibración con un medidor energético externo." "El sensor de potencia estimada debe permanecer deshabilitado por defecto hasta que el usuario configure o acepte expresamente un perfil experimental."
S20 (provenance): "Nunca presentes una estimación como una medición eléctrica real."
S21 (model inputs): "APL de la señal." "Brillo OLED configurado." "Modo de imagen." "SDR, HDR o Dolby Vision." "Estado energético del televisor." "Visibilidad del panel." "Ahorro energético." "Limitación automática de brillo, cuando exista información disponible."

S22 (dashboard estimate): "por eso, quiero que lo tenga y en el dashbaord se vea tambien".

S23 (device): "Aprovecha y mejora la implementación MQTT Discovery existente." "El televisor debe aparecer como un dispositivo unificado en Home Assistant."
S24 (energy telemetry): "Home Assistant deberá poder calcular los kWh mediante la integración temporal de la potencia estimada." "No asumas que una desconexión MQTT representa consumo cero ni mantengas indefinidamente el último valor de potencia."
S25 (MQTT lifecycle): "Availability topics." "Last Will and Testament." "Reconexión automática con backoff." "Manejo de estados desconocidos y no disponibles." "Publicación de configuraciones Discovery retenidas." "Prevención de datos obsoletos." "Compatibilidad con MQTT autenticado." "TLS cuando el runtime lo permita."
S26 (broker guide): "Documenta el despliegue de Mosquitto mediante Docker Compose para instalaciones de Home Assistant Container, incluyendo autenticación, ACL y configuración de red."

S27 (energy dashboard): "Agrega una sección Energy Monitoring que permita visualizar:" "Potencia estimada." "APL actual." "Histograma de luminancia de 32 niveles." "Estado energético." "Perfil de estimación activo." "Estado de calibración."
S28 (historical storage): "Evita duplicar innecesariamente el histórico almacenado por Home Assistant."

S29 (energy profile editor): "Permite configurar desde el dashboard los parámetros del modelo energético, los intervalos de actualización y las funcionalidades habilitadas."
S30 (settings access): "El dashboard no debe exponer operaciones administrativas sin autenticación." "Implementa un modo exclusivamente de lectura, habilitado por defecto."

S31 (tests): "Incorpora pruebas automatizadas utilizando fixtures reales anonimizados del televisor."
S32 (evidence): "Distingue los resultados realmente observados de las pruebas simuladas o pendientes."
S33 (documentation): "Adapta los archivos existentes en lugar de duplicarlos."

S34 (lifecycle): "Instalación mediante SSH." "Actualización." "Inicio." "Detención." "Reinicio." "Estado." "Diagnóstico." "Desinstalación." "Rollback."
S35 (backup): "Antes de cualquier migración o actualización, genera un respaldo de los archivos afectados."
S36 (release): "Configura GitHub Actions para validación, pruebas y generación de releases reproducibles."

S37 (no manual JSON): "no deberia de poner eso del json, sino que sea automatizado, el mismo"

## Tasks

T1 S1,S2 inline — read-only TV probe, baseline, docs/AUDIT.md — commit: 8cfeb6c (done)
T2 S2,S10 inline — black-box HTTP test harness (node, no deps) + CI-free runner — commit: 213cde0 (done)
T3 S3,S4,S5,S6,S8,S10 inline — control gates: read-only default, token required for control, allowAdmin for service menu/panel/hosts, timing-safe token, header token, MQTT under same gates — commit: 213cde0 (done)
T4 S8 inline — dashboard XSS escaping — commit: 04ee997 (done)
T5 S7 inline — remove telnet paths (deploy fallback, tvstats.sh, tvmon.py) — commit: a3e5fab (done)
T6 S9 inline — tvwebctl: RLIMIT_CORE 0, keep current+previous log, cap restarts file — commit: 83c0f30 (done)
T7 docs access levels — commit: 50a2b68 (done)
T8 phase 3 — distinguish audio-only screen-off from standby and unknown telemetry — commit: b0fd30b.
T9 phase 3 — retire AVS as a live current measurement — commit: b0fd30b.
T10 phase 3 — record target evidence and outstanding compatibility checks in `docs/COMPATIBILITY.md` — commit: b0fd30b (done)
T11 phase 3 — picture settings fallback to com.webos.settingsservice — commit: 8f3d7f8 (done)
T12 phase 3 — own install namespace: /var/lib/marmota-tv, hook 55-marmota-tv, pidfiles, port 8090; never stops a /var/lib/tvweb install — commit: cb85759.
T13 phase 3 — report the raw panel counter and verify its unit separately — commit: b3da5b4. Two timed intervals support ten-minute units on the target; see `docs/COMPATIBILITY.md`.
T14 phase 3 — temporary read-only SSH run passed, including ten `/api/stats` requests; CPU and RSS recorded in `docs/COMPATIBILITY.md`. No persistent installation.
T15 S6,S13,S14 phase 4 — remove automatic host, saver and service mutations; refuse manual hosts changes if ownership is uncertain — commits: 018d41b, 6d96a1b (local verification complete, 19/19; live coexistence untested).
T16 S13,S15 phase 4 — detect an occupied dashboard port before copying; preserve existing config — commits: 1c27d2e, 5473cda (9 mock scenarios plus independent recheck; read-only target inventory, no installation).
T17 S16,S17 phase 5 — expose raw 32-bin `y0` signal APL on a known active screen — commits: d10c3ef, f44a2cf (isolated verification passed; read-only C5 fixture, no install).
T18 S18-S21 phase 6 — opt-in HTTP power estimate with matching profiles, freshness and provenance — commit: 1979d68. Independent local verdict passed; OLED and MQTT differential unchanged (4/4). No TV deployment or meter calibration.
T19 S19,S20,S22 — show the experimental estimate in Metrics → System — commits: 53c3bcb, e20436d. Verified rendering and failure/overlap behavior locally; no browser visual check or TV deployment.
T20 S23,S24 phase 7 — add APL and opt-in power sensors on the existing device — ebd3389.
T21 S25 phase 7 — MQTT session lifecycle, backoff, and stale state safeguards — 9881cf0.
T22 S26 phase 7 — Mosquitto Docker Compose, restricted ACL and private access — 8ce9ffe.
T23 S23,S25 phase 7 — add read-only CPU frequency, indexed load, power, panel visibility and storage usage — a4c030d. Reconnect sends energy and diagnostics before online — 01c0e2f. Independent local verdict passed (16 MQTT and 2 supplementary scenarios); live Home Assistant/TLS untested.
T24 S27,S28 phase 8 — energy monitoring section with the existing theme and poll — df78cc2, 604c57f. Independent freshness/ordering recheck passed; no persistent history, visual check or deployment.
T25 S19,S29,S30 phase 8 — authenticated Energy Monitoring editor for model profiles only; explicit save, validated configuration, read-only default, no automatic restart. Intervals and other features are separate settings.
T26 S31,S32 phase 9 — offline regression command and hardware acceptance checklist — fc07dda; `bash scripts/test-local.sh` passed.
T27 S33 phase 9 — architecture index and unreleased change log — 1362b14; local Markdown file links checked. Installation and reproducible releases remain phase 10.
T28 S34,S35 phase 10 — backup before update, rollback, diagnose and uninstall — 7fbfe45; 6 lifecycle and 14 mock installer scenarios.
T29 S36 phase 10 — reproducible archive with checksums; CI runs the offline suite; tag-triggered release workflow. Two local builds matched byte for byte; GitHub Actions itself and any release are untested and no tag was created.
T30 S34 phase 10 — `docs/INSTALLATION.md` with install, update, rollback and uninstall commands.
T31 S29,S37 — dashboard builds energy profiles from form fields and the TV's current picture settings; no hand-written JSON; API unchanged.
Later phases remain in `docs/AUDIT.md`.

## Log

L1 (original request, condensed pointer): the full request is the "Proyecto Marmota TV — Fork de Starfish para LG webOS" prompt of 16 sections (objective, target TV OLED48C5PSA webOS 26 firmware/SDK 11.2.0 aarch64, audit, CleanYourTV coexistence, experimental energy monitoring from /proc/lg/pe/histo0 APL with the given awk algorithm and observed table 56.31/7.81/36.93/91.96, model P = P_base + K_modo × APL_normalizado^gamma × brillo_normalizado disabled by default, confirmed /proc/lg paths, AVS currents constant and not to be used as current, confirmed Luna APIs, Home Assistant MQTT metrics table, OLED dashboard with Energy Monitoring, security, TV protection rules, Node 0.12/ES5 performance rules, install/persistence at /var/lib/marmota-tv with init.d, tests and docs list, 10 phases, final summary). Mirrored verbatim in Engram topic odd/marmota-tv/tasks.
L2 (owner decisions 1st session): "Fases 1-2 y parar a revisar"; "Marca y rutas, código interno igual"; "Sí, solo lectura" for SSH probes.
L3 (observed on TV, read-only): node is v20.12.2 at /usr/bin/node (not 0.12); release "Rockhopper release 11.2.0-3713"; 4 CPUs online 0-3 (cpu_num: 4); ulimit -c 0 in the SSH shell; /etc/hosts is a tmpfs mount (CleanYourTV); CleanYourTV helper is node /media/developer/cleanyourtv/helper.js; init.d holds 10-cleanyourtv-home, 15-cleanyourtv-debloat, 20-disable-pointer, 30-disney-adblock (appends to /etc/hosts), 90-root-password; port 8080 free; getPowerState "Screen Off" while isOledScreenVisible {"status":true}; getPanelUsageTime 9293 -> 9296 between probes; histo0 window 640x720 pxl_cnt 460800 with h0/s0 populated.
L4 (installed on the TV, owner authorization): v0.37.0-rc.1 installed in read-only mode, then with the boot hook. First reboot did not start Marmota: the hook reached the TV with CRLF endings from a Windows working tree and the TV shell rejected it. Fixed by streaming shell scripts through tr in the installer and forcing LF in .gitattributes; second reboot started Marmota by itself and CleanYourTV, its watchdog, Tailscale and Entware stayed in place. Dashboard title still reads Starfish; branding is pending.
