# Förstudie: bygga Substrat-appar lokalt i Dyad

Status: förstudie (research + plan, ingen implementation) · 2026-12-11

Den här planen svarar på frågorna a–d, föreslår en arkitektur för etapp 1–5 och listar
ändringarna i Dyad för etapp 1–3. Alla påståenden om Substrat bygger på ett projekt som
scaffoldades och kördes i en temp-katalog (`/tmp/substrat-fs.*/demo`). Versioner vid testet:
`create-substrat` latest, `@substrat-run/cli` 0.89.0, `kernel` 0.260.0, `wrangler` 4.173.1,
Node 24.13.1, pnpm 10.10.0 (projektets pin) och 12.11.2 (globalt). Inget i Dyads källkod har
ändrats.

---

## Sammanfattning

| Fråga | Svar | Belägg (avsnitt) |
|---|---|---|
| a) Lagring lokalt | SQLite i Durable Objects som Miniflare/workerd simulerar, under `.data/serve/` (gitignorerad). Ingen extern tjänst och ingen inloggning. Inloggningen sker mot en lokal OIDC-utgivare. | A |
| b) `plan`/`--approve` offline | Ja, båda körs offline utan `substrat login`. Kräver git-repo, `pnpm install` (CLI:t är en devDependency) och att `substrat surface` körts först. Dyad måste själv hålla en bas-ref, eftersom Dyads auto-commit annars ger ett tomt delta. | B |
| c) Install/dev | pnpm (krävs). `pnpm install` tar 4–7 s. `pnpm dev` = dev-utgivare (`ISSUER_PORT`, 8879) + `substrat serve` (`PORT`, 8891) som ligger framför workerd. Kallstart 5–9 s, inget UI (`/` ger 404). Det fungerar med Dyads portar men **inte** med Dyads standardkommando, URL-detektering, release-age-policy eller Host-omskrivning utan ändringar. | C |
| d) Återanvända planeringsläget? | Delvis. Intervjuverktyget, lägesbytet, förhandsvisningsflikar och mönstret med mänskligt godkännande går att återanvända. Plan-läget förbjuder dock filskrivning, och `exit_plan` initieras av AI:n. Därför rekommenderas en Substrat-variant av plan-läget (egen prompt, egna verktyg, `exit_plan` och `write_plan` avstängda) med en godkänn-knapp i en ny spec-vy. Inget nytt `ChatMode`. | D |

---

## A. Hur lagras data lokalt? Behövs extern tjänst eller inloggning?

**Svar:** allt är lokalt. Ingen extern tjänst och ingen inloggning behövs för att köra appen.

- `substrat serve` kör den deklarerade worker-entryn (`src/worker.generated.ts`) i **workerd**
  via projektets egen `wrangler` (devDependency). Lagringen är Durable Objects med SQLite:

  ```
  .data/serve/storage/v3/do/substrat-vertical-ScopeDO/<hash>.sqlite   # tenant-scopens data
  .data/serve/storage/v3/do/substrat-vertical-IdentityDO/…             # sub → principal
  .data/serve/storage/v3/do/substrat-vertical-SweeperDO/…              # schemalagt arbete
  .data/serve/storage/v3/r2/…                                          # bilagor (lokal R2)
  .data/serve/state.json                                               # {"owner": "<ulid>"}
  ```

  `.data/` står i scaffoldens `.gitignore`. Efter första starten tog katalogen 16 MB.
- Vid start provisionerar serve en scope och seedar en "värld" (två tenants, personas). Loggen
  visar `POST /internal/provision 201`, `/internal/seed-world 200`. Vid omstart behålls datan
  ("kept 4 persona(s)" i stället för "seated").
- **Autentisering** sköts av `@substrat-run/dev-issuer`, en riktig OIDC-utgivare på
  `localhost:$ISSUER_PORT`. Signeringsnyckeln är incheckad och publik, och personas kommer från
  `src/personas.ts`. Inga lösenord; man väljer ett namn. En token utan webbläsare:
  `curl -XPOST localhost:8879/dev/token -d '{"sub":"dev|greta"}'` ger ett `id_token`, och
  `GET /api/me` svarade `{"display":"Greta",…}`.
- Testerna (`pnpm test`, 30/30 gröna på 1 s) kör samma kärna mot `better-sqlite3` i
  temp-kataloger. `better-sqlite3` 13 har N-API-prebuilds för darwin/linux/win i paketet, så
  ingen kompilator behövs, trots att pnpm skriver "Ignored build scripts: better-sqlite3".
- **Verifierat utan inloggning och utan nät:** `HOME=<tom katalog>` (inga Substrat-credentials)
  plus `sandbox-exec` som nekar all utgående IP utom `localhost`. `curl https://substrat.net`
  i samma sandbox gav `Couldn't connect`. Under de villkoren startade issuer och serve, och
  `/api/me` svarade.
- **Undantag:** projekt med `substrat.usesModels` (Workers AI) går via användarens login
  (`substrat dev --help`). Scaffolden använder det inte.
- **Nät krävs en gång:** `npm create substrat` och `pnpm install` hämtar från npm. Corepack
  hämtade dessutom `pnpm@10.10.0` (projektets `packageManager`) vid första `pnpm dev` med tomt
  HOME.

## B. Fungerar `substrat plan` och `--approve` offline? Vad krävs för CLI:t?

**Svar:** ja. `--help` märker `plan`, `entry`, `client`, `surface`, `concept sync` och
`model view` som offline, och det stämde i testet. Följande krävs:

1. **CLI:t finns i projektet** som devDependency `@substrat-run/cli` (bin
   `node_modules/.bin/substrat`). Det finns först efter `pnpm install`, så Dyad måste installera
   innan designfasen kan visa ett delta. Ingen global installation behövs.
2. **Git-checkout.** Utan git: `error: … is not inside a git checkout — the bump is a diff
   against a base commit`. Dyad initierar redan git per app
   (`gitService.initRepoWithInitialCommit` i `src/ipc/handlers/app_handlers.ts`).
3. **Färska artefakter.** `plan` diffar de *emitterade* artefakterna (`model.json`,
   `openapi.json`, `PERMISSIONS.md`) mot merge-basen, inte TS-källan. Efter en modelländring måste
   `substrat surface` köras (≈1 s, offline: `✓ wrote model.json`), annars visar `plan` gammalt
   delta.
4. **En bas-ref som Dyad äger.** `plan` jämför arbetskopian (även ocommittad) mot merge-basen
   med `--base` (förvalt: changesets-basen, annars `main`). Dyad committar varje AI-tur direkt
   på appens gren. **Efter en commit på `main` blev deltat tomt** (`_No entity is added…`).
   Med `--base substrat-approved` (en tagg på senast godkända commit) kom deltat tillbaka, med
   **samma digest** (`2cef416a1a5c` före och efter commit). Digesten beror alltså bara på
   artefakternas innehåll. Dyad behöver därför en egen ref (förslag:
   `refs/substrat/approved`) och ska alltid skicka `--base refs/substrat/approved`.
5. **`--approve` kräver `--by` och `--why`.** Det skriver en rad i *Decisions log* i
   `spec/concept.md` och synkar om de genererade regionerna:

   ```
   - 2026-12-11: Track loaner bikes. Entities: added `loaner`. Spec impact: minor. Approved by Test
     Person at the design gate (`substrat plan` 27d2a52cfc3e).
   ```

   Med en inaktuell digest (modellen ändrad efteråt) svarade CLI:t `the delta is now
   27d2a52cfc3e, not the 2cef416a1a5c that was approved …` och **exit 1**.
6. **CLI:t sparar inget godkänt-tillstånd** utöver raden i beslutsloggen. Efter godkännande
   visar `plan --base <samma ref>` samma delta och digest igen. Dyad avgör "godkänt" genom att
   flytta bas-refen till godkännande-commiten. Då blir deltat tomt, och nästa ändring syns som
   ett nytt delta.
7. `plan --json` ger `{base, digest, package, entities, lifecycles, permissions, impact,
   entry}`. Utan `--json` ger det den markdown som ska visas (Mermaid före/efter,
   behörighetstabell, påverkan på spec-versionen och ett förslag till rad i beslutsloggen).

## C. Install- och dev-kommando, portar, och Dyads förhandsvisningsproxy

### Vad scaffolden kräver

- **Pakethanterare:** pnpm. `package.json` har `"packageManager": "pnpm@10.10.0"`, och
  `dev`-skriptet anropar `pnpm run issuer` och `pnpm run server`. npm fungerar inte som det
  ser ut nu.
- **Install:** `pnpm install` tog 6,8 s kallt och 3,8 s med varm store. Varningen "Ignored build
  scripts: better-sqlite3, esbuild, workerd" är ofarlig: scaffolden har `allowBuilds: {esbuild:
  false, workerd: false}` i `pnpm-workspace.yaml`, och binärerna kommer från optional deps eller
  prebuilds.
- **Dev:** `pnpm dev` = `concurrently` med
  - `issuer`: `substrat-dev-issuer --personas src/personas.ts` på `ISSUER_PORT` (8879)
  - `server`: `substrat serve` på `PORT` (8891), som ligger framför workerd på en slumpad
    port (`Ready on http://127.0.0.1:49327`)
  - Kallstart 9 s (ink. corepack-nedladdning), varm 5 s. `substrat serve` kontrollerar
    `worker.generated.ts` mot deklarationerna vid start.
- **Egna portar fungerar:** `PORT=32111 ISSUER_PORT=32112` gav `entry on :32111` och
  `issuer http://localhost:32112`. Två Substrat-appar parallellt kräver två portar per app.
- **Inget UI:** `GET /` gav 404, och API:t ligger under `/api/*`. Playbooken (steg 7) lägger
  ett UI som en separat Vite+React-app under `app/`, med genererad klient (`substrat client`)
  och `runtimeNeeds.assets`.
- **Node:** `wrangler` kräver `>=22.19.0`, `model-emit` `>=22.5` och CLI:t `>=20`. Dyads
  managed Node är 24.18.0, men systemnoder från **20.0.0** godtas
  (`MINIMUM_SYSTEM_NODE_VERSION`). Det ger ett glapp för 20.x–22.18.
  `substrat doctor` kontrollerar Node och wrangler offline.

### Vad som går sönder med Dyads nuvarande körflöde

| # | Problem | Belägg | Åtgärd |
|---|---|---|---|
| C1 | Standardkommandot lägger till `--port N` (`pnpm … run dev --port N`), vilket `concurrently` inte förstår. | `getDefaultCommand` / `buildPnpmInstallAndRunCommand`, `src/ipc/services/app_runtime_service.ts:170–260` | Substrat-gren: env `PORT=getAppPort(id)` och `ISSUER_PORT=<ny port>` sätts i spawn-env (plattformsoberoende), kommando `pnpm run dev`. |
| C2 | Dyad proxar **första** `http://localhost:N` i stdout. Hos Substrat är det utgivarens banner (`issuer http://localhost:8879`). API:t skriver `entry on :8891` utan URL, och workerd skriver `127.0.0.1`. | regex `/(https?:\/\/localhost:\d+\/?)/`, `app_runtime_service.ts:1217` | Substrat-specifik matchare för `entry on :(\d+)` (byggfas utan UI), eller Vite-URL:en när `app/` finns. |
| C3 | Dyad skriver `minimumReleaseAge: 1440` i appens `pnpm-workspace.yaml`. Substrat släpper flera versioner per dygn (`kernel` 0.258→0.260 samma dag), och 0.x-caret (`^0.260.0`) betyder bara 0.260.x. Med pnpm 12 **misslyckades installen** (`… published at 2026-12-11T13:16Z, within the minimumReleaseAge cutoff`). Med projektets pin pnpm 10.10.0 ignoreras inställningen tyst, eftersom den kom i 10.16. Det fungerar alltså av en slump. | `socket_firewall.ts:539`, reproducerat i `/tmp/…/mra` | `minimumReleaseAgeExclude: ['@substrat-run/*', 'create-substrat']` för Substrat-appar, efter användarens beslut (öppen fråga 4). |
| C4 | Proxyn skriver om `Host` till upstream (`localhost:PORT`). Substrat bygger OIDC-`redirect_uri` **enbart från `Host`**: `X-Forwarded-Host` och `Forwarded` ignoreras (testat). Callbacken går då förbi proxyn till upstream, så iframen hamnar utanför proxyn och Dyads cookie-omskrivning (`SameSite=None; Secure`) gäller inte flödescookien `sb_oidc_flow` (`SameSite=Lax`). | `worker/proxy_server.js` (`headers = { …, host: target.host }`), curl mot `/api/auth/login` | Nytt proxyläge `preserveHost` för Substrat-appar, så att `Host` blir förhandsvisningens host. |
| C5 | Med bevarad `Host` och per-app-domäner (`app-N.localhost`) vägrar dev-utgivaren: `refusing to redirect to http://app-7.localhost:40000/… — the dev issuer accepts loopback URIs only (pass allowedRedirectPrefixes to widen it)`. `allowedRedirectPrefixes` finns bara i bibliotekets API, inte som CLI-flagga. `localhost:<valfri port>` och `127.0.0.1:<port>` godtas. | curl mot `/authorize` | Kortsiktigt: tvinga förhandsvisningsvärden `localhost` för Substrat-appar (`previewHostnameFor`). Långsiktigt: be Substrat om en `--allow-redirect-prefix`/env i dev-issuer och stöd för `X-Forwarded-Host` i serve. |

Inbäddning i iframe: utgivarens `/authorize` skickar varken `X-Frame-Options` eller CSP, och
Dyads proxy sätter `frame-ancestors` själv. Det blockerar inte.

**Slutsats för c:** kommandot fungerar bakom proxyn när C1–C5 är åtgärdade. C1–C3 är rena
Dyad-ändringar. C4/C5 är en Dyad-ändring (`preserveHost` + `localhost`) med en
rekommenderad uppströmsändring i Substrat. Inloggning genom proxyn verifierades inte hela vägen
i en riktig Dyad-iframe. Det ska täckas av e2e-testet i etapp 1.

## D. Kan Dyads planeringsläge återanvändas för designfasen?

**Svar: delvis.** En Substrat-variant av plan-läget fungerar, men inte plan-läget som det är.

**Det som kan återanvändas:**

- `ChatMode "plan"` och dess körning genom local-agent-strömmen
  (`src/ipc/handlers/chat_stream_handlers.ts:2255`, `isPlanMode`).
- `planning_questionnaire`
  (`src/pro/main/ipc/handlers/local_agent/tools/planning_questionnaire.ts`) passar för
  playbookens steg 1 (3–5 frågor i ett meddelande).
- Förhandsvisningsflikarna: `PreviewMode` i `src/atoms/appAtoms.ts` och växeln i
  `src/components/preview_panel/PreviewPanel.tsx:387` (`"plan"` → `PlanPanel`). En flik
  `"spec"` läggs till på samma sätt.
- Mönstret för mänskligt godkännande: `exit_plan` litar inte på AI:ns boolean. Den väntar på
  användaren (`userInputRegistry.park`) och kontrollerar planens serialiserade version igen före
  överlämning (`tools/exit_plan.ts:76–110`). `PlanPanel` har dessutom en egen accept-knapp
  (`usePlanHandoff().acceptPlan`). Samma idé, med Substrats digest som version, är just det
  designgrinden behöver.
- Överlämning till implementation: `startPlanHandoffFromMain`
  (`src/ipc/services/plan_handoff_service.ts`, `src/plan_handoff/definition.ts`) byter till
  agentläge med planen som kontext, valfritt i en ny chatt.

**Det som inte passar:**

- **Plan-läget förbjuder alla filändringar:** prompten (`plan_mode_prompt.ts`, "NEVER write
  code or make file changes") och verktygsfiltret (`planModeOnly` och `toolModifiesState` i
  `tool_definitions.ts:753`). Designfasen *ska* skriva `spec/concept.md` och modellfilerna och
  köra `surface`/`plan`.
- **`exit_plan` initieras av AI:n**, och accepten gäller en Dyad-plan (`.dyad/plans`), inte
  en Substrat-digest. Substrats regel är att agenten aldrig kör `--approve`.
- **`write_plan`** skriver ett eget plandokument. Här är `spec/concept.md` plandokumentet.

**Rekommendation:** inget nytt `ChatMode`, eftersom enumet i `src/lib/schemas.ts` används på
många ställen. Gör en Substrat-variant av plan-läget som väljs när
`app.appType === "substrat" && app.substratPhase === "design"`:

- prompt: `constructSubstratDesignPrompt` (ny), som väljs i `constructSystemPrompt`
  (`src/prompts/system_prompt.ts:841`);
- verktyg: läsverktyg + `planning_questionnaire` + nya `write_substrat_spec` (skrivning bara
  mot en allowlist av sökvägar) och `substrat_plan` (Dyad kör `surface` → `concept sync` →
  `plan --base refs/substrat/approved`, returnerar deltat och öppnar spec-vyn). `exit_plan`
  och `write_plan` filtreras bort;
- godkännande: **bara** via knappen i spec-vyn (IPC från renderern), aldrig som AI-verktyg.

---

## Föreslagen arkitektur per etapp

### Etapp 1: Substrat som apptyp

- **Skapande:** ny mall `substrat` i `src/shared/templates.ts` (experimentell, ingen
  `githubUrl`, `kind: "substrat"`). `createFromTemplate` får en gren som kör
  `npm create substrat@<version> .` i den tomma appkatalogen, med Dyads Node-miljö. Det tog 1,1 s,
  var icke-interaktivt och initierade inte git, så Dyads egen `initRepoWithInitialCommit` kan
  ta över. `ensureDyadGitignored` lägger till `.dyad/` i scaffoldens `.gitignore`.
- **Data i Dyad:** `apps.appType` (`"substrat" | null`) och `apps.substratPhase`
  (`"design" | "build"`). Bas-refen är en konstant (`refs/substrat/approved`), ingen kolumn.
  Den sätts till initial-commiten vid skapandet.
- **Ingen databasleverantör:** för Substrat-appar läggs varken `SUPABASE_NOT_AVAILABLE_SYSTEM_PROMPT`
  till eller några integrationsförslag. Databas-/Neon-korten i Configure döljs. Modellen är
  manifestet.
- **Regler:** `readAiRules` läser `AGENTS.md` för Substrat-appar. Idag faller den tillbaka på
  `DEFAULT_AI_RULES`, som är React/shadcn-regler, eftersom scaffolden saknar `AI_RULES.md`.
  Playbooken läggs till fasvis: steg 1–5 i designfasen, steg 5–8 i byggfasen.
  Storlek: `AGENTS.md` 28,5 kB + playbook 39 kB ≈ 17k tokens om allt skickas, därför
  fasvis. Läs alltid från projektet (versionspinnat), aldrig från en kopia i Dyad.
- **Körning:** Substrat-gren i `getDefaultCommand` (C1), egen ready-matchare (C2),
  release-age-undantag (C3), `preserveHost` + `localhost` (C4/C5), en ny port per app för
  utgivaren (`getAppIssuerPort` i `shared/ports.ts`, ett eget portband), och Node ≥ 22.19
  (tvinga managed Node för Substrat-appar om systemnoden är äldre).
- **Startsida i förhandsvisningen:** scaffolden har inget UI (`/` ger 404) förrän `app/`
  finns (etapp 4). För att man ska se att appen lever redan efter etapp 1 serverar Dyads
  proxy en egen startsida, **bara** för Substrat-appar och **bara** när upstream svarar 404 på
  `GET /` för en HTML-förfrågan. När appen får ett eget UI svarar upstream 200 på `/`, och
  startsidan försvinner av sig själv. Inga filer skrivs i appen, så Substrats regel att skärmar
  tillhör appen gäller. Sidan är statisk HTML med lite JavaScript mot appens eget ursprung:
  - **API-status:** `GET /api/me`. Svarar den med en principal visas namn och e-post,
    `{"status":"needs-setup"}` betyder att ingen är inloggad, och fel visas som fel.
  - **Logga in / Logga ut:** länkar till `/api/auth/login` och `/api/auth/logout`. Utgivaren
    visar sin persona-väljare, och efter callbacken (genom proxyn, se C4/C5) landar man på
    startsidan igen som inloggad.
  - **Hänvisningar:** till `spec/concept.md` och appens MCP-endpoint `/api/mcp`, plus en rad
    om att UI byggs i en senare fas. En lista över operationer kräver `model.json` via IPC och
    kommer med spec-vyn i etapp 3.
  - Sidan markeras `x-dyad-substrat-landing: 1` så att tester och felsökning kan se att den
    kom från Dyad och inte från appen.
- **Skydd mot självgodkännande:** deterministisk vägran i `run_shell` före säkerhetsgranskningen
  när kommandot innehåller `substrat … plan --approve` eller `--ack-*`. Port av pluginets
  `substratCalls`/`approvalFlags`/`refusalFor` (`hooks/approvals-parse.ts`). Som i pluginet är
  det en snubbeltråd och ingen säkerhetsgräns. Den egentliga garantin är att knappen är det enda
  stället i Dyad som skickar `--approve`, plus Substrats digest och kontrollplanens review-token
  vid deploy.

### Etapp 2: Designfas först

- En ny Substrat-app öppnar sin första chatt i `plan` (via `getInitialChatModeForNewChat` och
  appens fas) med Substrat-designprompten. Promptens innehåll är playbookens steg 1–5 i Dyads
  verktygsvokabulär: intervju (`planning_questionnaire`), täckningskarta (`npm search
  @substrat-run` kräver nät; utan nät används `node_modules/@substrat-run/*/dist/index.d.ts`),
  sedan `spec/concept.md`, modellen och `substrat_plan`, och stopp där.
- `write_substrat_spec` tillåter som standard `spec/concept.md` (utom genererade regioner),
  `src/entities.ts`, `src/operations.ts`, `src/manifest.ts` och `src/provision.ts`. Se öppen
  fråga 2: `PERMISSIONS.md` emitteras från `src/provision.ts`, som importerar `src/module.ts`
  (handlers), så behörighetsändringar i designfasen kräver att handler-modulen fortfarande går
  att ladda.
- Inget körande appläge i designfasen. Förhandsvisningen ersätts av spec-vyn och dev-servern
  startas inte. `pnpm install` körs ändå direkt efter skapandet, eftersom CLI:t behövs.

**Så blev det (grenen `ao/dyad-2/substrat-stage2`):**

- Designfasen körs i de skrivbara agentlägena (Agent och Build), inte som en variant av
  planläget. Planläget hoppar över commit och mutationsspårning, och designen ska committas
  varje tur så att `substrat plan --base refs/substrat/approved` ser den. Plan- och Ask-läget
  är oförändrade, och det initiala chattläget är Dyads vanliga.
- Fasen lagras i `apps.substrat_phase` (`design`/`build`). Nya Substrat-appar börjar i
  `design`; appar utan fas räknas som förbi designen.
- I designfasen filtrerar `shouldIncludeTool` bort allt som ändrar appen utom
  `planning_questionnaire`, `update_todos`, `write_substrat_spec` och `substrat_plan`.
- Allowlistan är `spec/concept.md`, `src/entities.ts`, `src/operations.ts`, `src/model.ts`,
  `src/manifest.ts` och `src/provision.ts` (rollerna ligger i `provision.ts`).
- `substrat_plan` installerar beroendena vid behov, kör `surface` → `concept sync` →
  `plan --base refs/substrat/approved` och tar bort `--approve`-raden ur det agenten ser.
- Fasbytet till `build`, spec-vyn och att dev-servern inte startar i designfasen kommer med
  etapp 3.

### Etapp 3: Spec-vy och godkänn-knapp

- Ny förhandsvisningsflik `"spec"`. Den är standard i designfasen och finns kvar i byggfasen.
  Underflikar:
  1. **Koncept:** `spec/concept.md` renderad. Dyad saknar Mermaid-rendering idag, så ett
     beroende behövs eller en förrenderad bild.
  2. **Modell:** `substrat model view --out .dyad/substrat/model.html` (offline,
     självständig HTML) i en sandlådad iframe.
  3. **Behörigheter:** `PERMISSIONS.md`.
  4. **API:** operationer med `http`-bindning från `model.json`. Scaffolden emitterar ingen
     `openapi.json` idag, så den visas bara när den finns.
  5. **Delta:** utdata från `substrat plan --base refs/substrat/approved` som markdown, med
     digest, påverkan (patch/minor/major) och förslaget till beslutsloggrad.
- **Godkänn:** formulär med namn (förifyllt, se öppen fråga 8) och motivering (obligatorisk),
  bundet till den digest som visas. IPC `substrat:approve {appId, digest, by, why}` → main:
  `surface` → `plan --json` (avbryt om digesten avviker) → `plan --approve` → commit
  "Design approved (<digest>)" → `git update-ref refs/substrat/approved HEAD` →
  `substratPhase = "build"` → överlämning till agentläge med `spec/concept.md` som plan.
- **Ändrad modell betyder ogiltig digest:** efter varje AI-tur, och när modellfiler ändras,
  kör Dyad `surface` + `plan` igen. Ny digest uppdaterar vyn och knappen binds om. CLI:t vägrar
  ändå en inaktuell digest med exit 1, och då visar vyn deltat igen i stället för att försöka
  på nytt.
- Tomt delta ("_Nothing to approve_"): knappen är inaktiv.

### Etapp 4: Byggfas

- Kod plus förhandsvisning med dev-servern (etapp 1-körningen). Dyad bygger UI, så byggfasen
  lägger ett Vite+React-UI under `app/` enligt playbookens steg 7: genererad klient,
  `runtimeNeeds.assets` deklarerat i samma ändring. Dev-kommandot får då tre processer:
  utgivare, API och Vite. Vite på Dyads port med proxy `/api` → API-porten, och ready-matcharen
  läser Vites URL. Vites proxy bevarar `Host` som standard, så C4 gäller båda leden.
- Senare modelländringar går genom samma grind. Efter varje tur visar ett icke-tomt delta mot
  `refs/substrat/approved` en banderoll ("Designändring väntar på godkännande") och öppnar
  Delta-fliken. Hård eller mjuk spärr: öppen fråga 9.
- Playbookens två kod-kontrollpunkter (migrationsdiff i `src/migrations.ts`, behörighetsdiff i
  `PERMISSIONS.md`) visas i spec-vyn som diff mot den godkända refen.

### Etapp 5 (senare): Deploy via `substrat push`

- `substrat login` (webbläsare, per människa) från Dyad. `substrat push --promote prod`. När en
  promote nekas tolkas utskriften (som pluginets `PromoteApproval`: `slug`, `versionId`,
  `acks`, `review`-token). Migrations- och behörighetsdiffarna visas i UI, och knappen kör
  `--ack-permissions/--ack-migrations --review <token>`. Kontrollplanens review-token gör att en
  diff som ändrats sedan den visades vägras.
- `substrat status --json` och `changes --json` kan senare fylla en "Deploys"-flik, motsvarande
  pluginets panel.

---

## Ändringar i Dyad för etapp 1–3 (filnivå)

### Etapp 1

| Fil | Ändring |
|---|---|
| `src/db/schema.ts` + ny `drizzle/0058_*.sql` (`npm run db:generate`) | `apps.app_type`, `apps.substrat_phase`. |
| `src/shared/templates.ts` | Mall `substrat` (`kind: "substrat"`, experimentell). |
| `src/ipc/handlers/createFromTemplate.ts` | Gren som kör `npm create substrat@<pin> .` med Dyads Node-env. Fel ger `DyadError` (External). |
| `src/ipc/handlers/app_handlers.ts` (create, ca rad 982) | Sätt `appType`/`substratPhase`. Skapa `refs/substrat/approved` på initial-commiten. |
| `src/substrat/cli.ts` (ny) | Kör projektets `node_modules/.bin/substrat` (`surface`, `concept sync`, `plan [--json]`, `plan --approve`, `model view`) med timeout, managed Node, `--base refs/substrat/approved`. |
| `src/substrat/approval_guard.ts` (ny) | Port av `segments`/`substratCalls`/`approvalFlags`/`refusalFor`. |
| `src/pro/main/ipc/handlers/local_agent/tools/run_shell.ts` | Anropa `refusalFor` före `reviewShellCommand`; vid träff `blocked(...)`. |
| `src/ipc/services/app_runtime_service.ts` | Substrat-gren i `getDefaultCommand`/`getCommand` (env `PORT`, `ISSUER_PORT`), ready-matcher, `preserveHost`/`localhost` i `ensureProxyForRunningApp`/`previewHostnameFor`. |
| `shared/ports.ts` | `getAppIssuerPort(appId)` i ett eget band. |
| `worker/proxy_server.js`, `src/ipc/utils/start_proxy_server.ts` | `workerData.preserveHost`: skicka klientens `Host` i stället för `target.host`. `workerData.substratLanding`: servera startsidan när upstream ger 404 på `GET /` med `Accept: text/html`. |
| `worker/substrat-landing.html` (ny) | Startsidan (statisk HTML + inline-skript mot `/api/me`, `/api/auth/login`, `/api/auth/logout`). |
| `src/ipc/utils/socket_firewall.ts` (ca rad 539) | `minimumReleaseAgeExclude` för `@substrat-run/*` när appen är Substrat (efter beslut). |
| `src/ipc/handlers/node_handlers.ts` / managed Node | Kräv ≥ 22.19 för Substrat-appar, annars managed Node. |
| `src/prompts/system_prompt.ts` (`readAiRules`) | Substrat: läs `AGENTS.md` (+ playbook-urval), ingen React-fallback. |
| `src/ipc/handlers/chat_stream_handlers.ts` (ca rad 2692–2743), `src/ipc/handlers/token_count_handlers.ts:161` | Hoppa över databas- och integrationsprompter för Substrat-appar. |
| `src/components/preview_panel/ConfigurePanel.tsx`, `DatabaseSection.tsx`, `NeonConfigure.tsx` | Dölj databasleverantörer för Substrat-appar. |
| `src/pro/main/ipc/handlers/local_agent/tool_definitions.ts` | Dölj `add_integration`, `execute_sql` och liknande för Substrat-appar. |

### Etapp 2

| Fil | Ändring |
|---|---|
| `src/prompts/substrat_design_prompt.ts` (ny) | Designprompten (playbook steg 1–5, verktygsregler, aldrig `--approve`). |
| `src/prompts/system_prompt.ts` (`constructSystemPrompt`, rad ca 841) | Välj Substrat-designprompten när `chatMode === "plan"` och appen är i designfas. |
| `src/pro/main/ipc/handlers/local_agent/tools/write_substrat_spec.ts` (ny) | Skrivning med allowlist. Vägrar ändringar mellan `<!-- substrat:… -->`-markörer. |
| `src/pro/main/ipc/handlers/local_agent/tools/substrat_plan.ts` (ny) | Kör `surface` → `concept sync` → `plan`, returnerar markdown + digest, skickar event så att spec-vyn öppnas. |
| `src/pro/main/ipc/handlers/local_agent/tool_definitions.ts` | Registrera de nya verktygen. I Substrat-designläget: tillåt dem trots `planModeOnly`, filtrera bort `exit_plan`/`write_plan`. |
| `src/pro/main/ipc/handlers/local_agent/local_agent_handler.ts` | Skicka appens `appType`/`substratPhase` till verktygskontext och prompt. |
| Initialt chattläge (`getInitialChatModeForNewChat`, `src/first_prompt/*`) | Substrat-app → `plan`. |

### Etapp 3

| Fil | Ändring |
|---|---|
| `src/atoms/appAtoms.ts` | `PreviewMode` + `"spec"`. |
| `src/components/preview_panel/SpecPanel.tsx` (ny) + underkomponenter | Underflikarna Koncept/Modell/Behörigheter/API/Delta, godkännandeformulär. |
| `src/components/preview_panel/PreviewPanel.tsx`, `PreviewToolbar.tsx` | Fliken och standardval i designfas. |
| `src/ipc/types/substrat.ts` (ny) + `src/ipc/types/index.ts`, `src/ipc/preload/channels.ts` | Kontrakt: `getSpecState`, `refreshPlan`, `approve`; event `substrat:plan-updated`. |
| `src/ipc/handlers/substrat_handlers.ts` (ny) + `src/ipc/ipc_host.ts` | Handlers. `approve` kör flödet i etapp 3 under appens operationskoordinator (`appOperationCoordinator`), så att den inte krockar med en pågående AI-tur. |
| Mermaid-rendering (nytt beroende) eller förrenderad SVG | För Koncept- och Delta-flikarna. |
| `src/plan_handoff/*` / `plan_handoff_service.ts` | Överlämning med `spec/concept.md` som planinnehåll efter godkännande. |

## Teststrategi

**Unit (vitest)**

- `approval_guard`: portera pluginets fall (`npx substrat plan --approve x`,
  `pnpm exec substrat promote --ack-migrations`, `cd v && substrat …`, `echo "--approve"` ska
  *inte* träffa, citat och `&&`).
- Kommandobygge för Substrat-körning (env-portar, ingen `--port`-flagga) och ready-matcharen
  mot de faktiska loggraderna ovan.
- `socket_firewall`: undantaget skrivs bara för Substrat-appar och behåller befintliga nycklar.
- `readAiRules`: Substrat → `AGENTS.md`; övriga oförändrade.
- `substrat/cli.ts`: tolkning av `plan --json`, tomt delta, stale-vägran (exit 1 + text).
  Verifiera mot inspelad CLI-utdata som fixtures.
- `substrat_handlers.approve` mot ett riktigt temp-git-repo med en fejkad `substrat`-binär
  (skript som skriver fixture-utdata): digest-mismatch avbryter, lyckat godkännande committar
  och flyttar refen, och fasen byts.
- `write_substrat_spec`: allowlist och skydd för genererade regioner.
- Proxy: `preserveHost` skickar klientens Host, och standardläget är oförändrat (utöka
  `src/__tests__/proxy_server_hostname.test.ts`).
- Proxy-startsidan: serveras vid upstream-404 på `/` med HTML-accept, inte vid 200, inte för
  `/api/*`, inte för JSON-förfrågningar och aldrig för appar utan `substratLanding`.

**Integration (nattlig / opt-in, kräver nät)**

- Scaffolda med riktiga `npm create substrat`, `pnpm install`, `surface`, `plan`,
  `plan --approve` och starta dev-servern med Dyads env. Fångar uppströmsändringar i Substrat
  (0.x, flera releaser per dag) tidigt. Kör det inte i den vanliga PR-CI:n.

**E2E (Playwright, `e2e-tests/`)**

- `substrat_create.spec.ts`: skapa Substrat-app via mallen. Scaffold-kommandot pekas om till en
  lokal fixture (env-override, t.ex. `DYAD_SUBSTRAT_CREATE_COMMAND`) med förinstallerade
  `node_modules`, så att testet klarar sig utan nät. Kontrollera att chatten öppnar i plan-läget
  och att spec-fliken är vald.
- `substrat_design_gate.spec.ts`: fejkad LLM (befintliga fixtures i `e2e-tests/fixtures/`)
  skriver en modelländring och anropar `substrat_plan` → Delta-fliken visar digest → knappen →
  beslutsloggen i `spec/concept.md` innehåller raden → fasen `build`. Variant: ändra modellen
  mellan visning och klick → vägran och nytt delta.
- `substrat_shell_guard.spec.ts`: agenten försöker `substrat plan --approve …` → blockerad.
- `substrat_preview_login.spec.ts`: dev-server bakom proxyn, startsidan visas i iframen,
  klicka "Logga in" → utgivare → tillbaka på startsidan genom proxyn, som nu visar personans
  namn från `/api/me`. Verifierar C4/C5 i en riktig
  Electron-iframe, vilket förstudien inte hann göra.

## Risker

- **Uppströmsförändring:** Substrat är 0.x med flera releaser per dag, och dokumentationen och
  scaffolden har redan glidit isär: playbooken och docs säger `spec/model.ts`, scaffolden har
  `src/model.ts`/`src/entities.ts`/`src/operations.ts`, och QUICK_FILES nämner `openapi.json`
  och `MIGRATIONS.md` som scaffolden inte skapar. Dyad bör läsa sökvägar ur projektet
  (`package.json` `substrat`-blocket) och inte hårdkoda dem. Pinning av `create-substrat`
  ger stabilitet men åldras snabbt.
- **Tokenkostnad:** `AGENTS.md` + playbook är ≈ 17k tokens per tur om allt skickas.
- **Git:** genererade filer (`model.json`, `PERMISSIONS.md`, `src/worker.generated.ts`, de
  genererade regionerna i `spec/concept.md`) är incheckade och ändras av `surface`/`approve`.
  De committas med Dyads auto-commit. `.data/` (lokal databas) är gitignorerad. Dyad skriver
  också till `pnpm-workspace.yaml` (release-age) och `.gitignore` (`.dyad/`), vilket ger diff
  mot scaffolden men är ofarligt. Dyads återställning/"undo" till en äldre commit kan hamna före
  `refs/substrat/approved`. Då ska spec-vyn visa deltat mot refen, eventuellt negativt.
- **Lokal data vid modelländring:** migrationer är append-only efter första leverans, och
  `.data/serve` kan behöva återställas vid destruktiva ändringar. Dyad behöver ett
  "återställ lokal data"-kommando (radera `.data/serve`).
- **Snubbeltråd, ingen säkerhetsgräns:** agenten kan i princip köra CLI:t på andra sätt (t.ex.
  `execute_sandbox_script` eller via ett npm-skript). Lokalt är det digesten plus regeln, och vid
  deploy kontrollplanens review-token, som faktiskt håller.
- **Portar:** tre portar per Substrat-app i byggfasen (utgivare, API, Vite), plus workerds
  slumpade interna port.
- **Plan-läget och Dyad Pro:** plan-läget körs via local-agent-strömmen. Det verifierades inte om
  gratisanvändare har tillgång (se öppen fråga 7).

## Öppna frågor till användaren

1. **Var bor modellen?** Följa den installerade scaffolden (`src/entities.ts` +
   `src/operations.ts` → `src/model.ts`) eller `spec/model.ts` som docs/playbook säger? Förslag:
   läs från projektet och be Substrat-teamet rätta glappet.
2. **Skrivomfång i designfasen:** räcker `spec/concept.md` + entiteter/operationer, eller får
   designfasen även röra `src/provision.ts`/`src/manifest.ts` (krävs för att `PERMISSIONS.md`
   ska spegla nya roller, och `provision.ts` importerar handler-modulen)?
3. **Första designgrinden:** ska första godkännandet vara hela deltat mot scaffolden (cykelverkstaden
   bort, användarens domän in)? Det blir stort men ärligt.
4. **Release-age:** är det OK att undanta `@substrat-run/*` från Dyads 24-timmarsregel för
   Substrat-appar, eller ska Dyad pinna en ≥ 24 h gammal Substrat-version vid scaffold?
5. **Auth bakom proxyn:** godtas `preserveHost` + tvingad `localhost` för Substrat-appar
   kortsiktigt? Ska vi be Substrat om `X-Forwarded-Host` i `serve` och en flagga för
   redirect-prefix i `dev-issuer`?
6. **UI i byggfasen:** ska Dyad alltid skapa `app/` (Vite+React)? Playbooken säger "fråga
   först, det dubblar ungefär arbetet".
7. **Pro-gräns:** ska designfasen (plan-läge med nya verktyg) vara tillgänglig utan Dyad Pro?
8. **Godkännarens namn:** från Dyad-inställningar, `git config user.name` eller
   `substrat whoami` (kräver login)?
9. **Modelländring i byggfasen:** hård spärr (agenten stoppas tills deltat är godkänt) eller
   mjuk (banderoll och spec-vy, men bygget fortsätter)?
10. **Node:** tvinga Dyads managed Node 24 för Substrat-appar när systemnoden är < 22.19?

---

### Bilaga: kommandon som kördes (urval)

```sh
npm create substrat@latest demo            # 1,1 s, icke-interaktivt, inget git
pnpm install                               # 6,8 s (pnpm 10.10.0 via packageManager)
pnpm test                                  # 30/30 på 1,05 s
HOME=<tom> substrat plan                   # utan git: "not inside a git checkout"
git init && commit; HOME=<tom> substrat plan   # tomt delta, digest 4786558a2398
# + entitet `loaner` i src/entities.ts
HOME=<tom> sandbox-exec <neka nät> substrat surface   # ✓ wrote model.json
HOME=<tom> sandbox-exec <neka nät> substrat plan      # delta, digest 2cef416a1a5c
git commit; substrat plan                              # tomt (bas = main = HEAD)
substrat plan --base substrat-approved                 # 2cef416a1a5c igen
substrat plan --base … --approve 2cef416a1a5c …        # stale → exit 1
substrat plan --base … --approve 27d2a52cfc3e --by … --why …   # ✓ beslutslogg
HOME=<tom> pnpm dev                                    # :8879 + :8891, / → 404
curl -XPOST :8879/dev/token; curl :8891/api/me         # Greta
PORT=32111 ISSUER_PORT=32112 sandbox-exec <neka nät utom localhost> …  # fungerar
curl -i :32111/api/auth/login [-H Host / X-Forwarded-Host / Forwarded] # bara Host följs
curl :32112/authorize?redirect_uri=http://app-7.localhost:40000/…      # 400, loopback only
pnpm 12 + minimumReleaseAge: 1440 (Dyads flaggor)      # install misslyckas
substrat doctor                                        # ✓ Node, ✓ wrangler
```
