# PORTALE INTERATTIVO FANTA CASTRONUOVO

Portale privato delle squadre FANTA CASTRONUOVO: Home organizzata per aree,
mercato svincolati, aste indipendenti, sezione Acquisti con limite massimo per società, valutatore scambi, Comparatore rosa/svincolati, Probabili per singolo giocatore e
Formazione consigliata privata. URL e repository restano invariati.
Manifestare interesse **non** significa acquistare o assegnarsi un giocatore.
Gli interessi possono essere espressi prima dell’apertura acquisti; acquisti
diretti e aste partono dal **01/01/2027**. Con un solo interesse la società
interessata può acquistare direttamente a **1 credito dopo 10 giorni** dal
01/01/2027 o da quando l’interesse è diventato unico. Con almeno due
interessi il sistema programma automaticamente l’asta martedì/giovedì alle
21:00 Europe/Rome e il portale mostra già giorno, data e ora previsti
(es. martedì 5 gennaio 2027 alle 21:00), aggiornati in base agli interessi.
Una società interessata/partecipante può proporre un’altra data: lo
spostamento è immediato, solo martedì/mercoledì/giovedì 21:00–22:50, e
tutti vedono chi l’ha proposto. Ogni società può completare al massimo **5 acquisti**:
a 5/5 non può più manifestare interessi, partecipare ad aste o acquistare.

Stack: HTML5, CSS3, JavaScript Vanilla ES6+, Supabase Auth, PostgreSQL,
Realtime, Row Level Security ed Edge Functions. Nessun framework pesante.
Pubblicabile su GitHub Pages.

## Struttura del progetto

```text
fanta-castronuovo-svincolati/
├── index.html            (login, redirect a dashboard.html?v=31 dopo accesso)
├── dashboard.html        (Home)
├── svincolati.html
├── classifica.html
├── aste.html             (aste automatiche/manuali programmate e in corso)
├── acquisti.html         (contatore max 5, riservati, diretti e completati)
├── scambi.html           (valutatore scambi tra rose)
├── comparatore.html      (confronto testa a testa rosa/svincolati)
├── probabili.html        (categorie private per giocatore, senza indice)
├── formazione.html       (miglior undici privato)
├── admin.html            (solo Super Admin)
├── style.css
├── script.js
├── supabase.js
├── config.js
├── README.md
├── .gitignore
├── assets/
│   ├── portale-interattivo.svg       (immagine completa del portale)
│   ├── portale-interattivo-icon.svg  (derivata stemma/titolo per header/favicon)
│   └── README.md
└── supabase/
    ├── schema.sql
    ├── policies.sql
    ├── seed-super-admin.sql
    ├── players-template.csv
    ├── players-import.csv
    ├── cleanup-access-logs.sql
    ├── registro-solo-super-admin.sql
    ├── aste.sql
    ├── mercato-aste-2027.sql
    ├── acquisti-limite-5.sql
    ├── aste-automatiche-previsioni.sql
    ├── probabili-categorie.sql
    ├── v30-probabili-recency-proposta-data-aste.sql
    ├── comparatore.sql
    └── functions/
        └── admin-teams/
            └── index.ts
```

## Identità grafica, CSS ufficiale, logo e font

Il portale usa il CSS ufficiale FANTA CASTRONUOVO 2026/2027 fornito dalla
lega: palette blu istituzionale `#04193a`, blu secondario `#0a2a5c`, blu
principale `#1f6fe5`, blu scuro pulsanti `#0f4fb8`, azzurro `#6aa8ff`,
sfondo `#f3f6fb`, sezioni `#e8eef8`, testo `#0e1b33` / `#3a4863` /
`#667590`, bordi `#d8e1ef`, oro `#c9a24a` / `#ecd28a`, verde italiano
`#009246`, rosso italiano `#ce2b37`; header sticky blu istituzionale alto
72px con blur, brand a sinistra, navigazione, stato sistema/squadra/esci a
destra, striscia tricolore sotto l'header, card bianche con ombre leggere,
pulsanti blu royal e dettagli dorati moderati.

L'immagine del portale fornita da ste il 2026-12-15 (uomo con occhiali
tecnologici al computer, stemma e titolo “PORTALE INTERATTIVO FANTA
CASTRONUOVO”) è ospitata localmente in `assets/portale-interattivo.svg` e
usata completa nella schermata di login e nei footer. La derivata quadrata
con stemma e titolo in `assets/portale-interattivo-icon.svg` è usata in
header e come favicon.
Gli SVG incorporano i JPEG ottimizzati corrispondenti; dettagli in
`assets/README.md`.

### Font Google rimossi / sostituiti

Su richiesta ("SOSTITUISCI I FONT DI GOOGLE") il portale **non carica
Google Fonts**: niente `@import` e niente `<link>` verso
`fonts.googleapis.com`. In `style.css` restano gli stack tipografici
ufficiali con fallback di sistema:

```css
--display: 'Barlow Condensed', 'Arial Narrow', Impact, sans-serif;
--body: 'Public Sans', 'Segoe UI', Arial, sans-serif;
```

Se Barlow Condensed e Public Sans sono installati sul dispositivo vengono
usati, altrimenti il browser usa i fallback di sistema.

Per self-hostare i font in futuro (opzionale):

1. Scarica i file `.woff2` di Barlow Condensed e Public Sans da una fonte
   con licenza adeguata.
2. Mettili in `assets/fonts/`, ad esempio
   `assets/fonts/barlow-condensed-700.woff2` e
   `assets/fonts/public-sans-400.woff2`.
3. Aggiungi in cima a `style.css` regole `@font-face` locali, ad esempio:

   ```css
   @font-face {
     font-family: 'Barlow Condensed';
     src: url('assets/fonts/barlow-condensed-700.woff2') format('woff2');
     font-weight: 700;
     font-display: swap;
   }
   @font-face {
     font-family: 'Public Sans';
     src: url('assets/fonts/public-sans-400.woff2') format('woff2');
     font-weight: 400;
     font-display: swap;
   }
   ```

## Mercato, Sezione Aste e Sezione Acquisti (massimo 5)

Gli interessi possono essere manifestati o ritirati prima del 01/01/2027,
ma nessun acquisto diretto e nessuna asta automatica parte prima delle
00:00 Europe/Rome del 01/01/2027. Il portale e gli interessi non vengono
chiusi in attesa dell’apertura acquisti.

Con **esattamente un interesse**, la sola società interessata vede data/ora
di disponibilità e countdown in Svincolati, Classifica interessi e Acquisti.
Può acquistare direttamente a **1 credito dopo 10 giorni** dal più recente
tra 01/01/2027 e il momento in cui il giocatore è diventato a interesse
singolo: gli interessi già presenti a dicembre sono quindi acquistabili
dall’11/01/2027. Se arriva un secondo interesse prima dell’acquisto, il
pulsante si blocca e il giocatore passa alla regola asta; se poi torna a un
solo interesse, i 10 giorni ripartono da quel momento. L’acquisto richiede
conferma ed è atomico/idempotente lato server. Il risultato compare in
**Acquisti completati** come **Acquisto diretto**, il giocatore esce dagli
svincolati disponibili/Classifica/Comparatore/immagine interessi e gli
interessi vengono chiusi. Non vengono scalati crediti né modificate le rose.

Il **SUPER ADMIN può revocare** un acquisto diretto dalla sezione Acquisti: il
risultato revocato sparisce dai risultati validi (resta solo audit interno),
il giocatore torna disponibile, l’interesse originario viene ripristinato,
il countdown riparte per 10 giorni dalla revoca e si libera un posto acquisti.
Gli altri interessi rimossi al raggiungimento del limite non vengono
ripristinati automaticamente.

### Limite massimo: 5 acquisti per società

La sezione separata **Acquisti** (`acquisti.html?v=31`, menu subito dopo
Aste e card Home nell’area Mercato) mostra contatore della società loggata
(es. **Acquisti 0/5**), posti completati/riservati/restanti con indicatori
visuali, opportunità di acquisto diretto della propria società, posti in
attesa/riservati, acquisti completati con filtri semplici per società/tipo e
riepilogo di tutte le società. Il SUPER ADMIN può selezionare la società e
modificare il limite globale (default **5**) da Acquisti o dal Pannello Super
Admin; ogni modifica viene registrata.

Contano come completati gli acquisti diretti validi e le aste vinte validate.
Un’asta vinta in attesa di validazione e un’asta in corso in cui la società è
in testa **riservano un posto**. Con completati+riservati uguali al limite non
sono possibili acquisto diretto, aggiunta a nuove aste/programmate non iniziate
né offerte. A **5/5 completati** sono bloccati anche i nuovi interessi e le
partecipazioni ad aste, lato UI e server-side. Dopo il quinto acquisto
completato gli interessi residui vengono rimossi, le partecipazioni ad aste non
iniziate vengono chiuse e i giocatori coinvolti vengono ricalcolati: se tornano
a un solo interesse l’asta non iniziata viene annullata/invisibile e riparte il
countdown diretto di 10 giorni; se restano almeno
due interessi l’asta resta/riprogramma coerentemente. Se un posto si libera per
revoca, non validazione, annullamento o perdita della leadership, gli interessi
rimossi non vengono ripristinati automaticamente.

Prima di occupare l’ultimo posto disponibile — acquisto diretto oppure offerta
che renderebbe la società leader — compare un **avviso grande e chiaro**:
procedendo la società completerà 5/5 acquisti, oppure occuperà l’ultimo posto
riservato, e a limite completato non potrà più manifestare interessi,
partecipare ad aste o acquistare altri giocatori. Nella stessa asta l’avviso
non viene ripetuto inutilmente dopo la prima conferma. I controlli sono atomici
lato server in acquisto diretto, join, offerta, validazione e cambio limite;
il SUPER ADMIN non può validare un sesto acquisto salvo modifica del limite.
Crediti e rose non vengono modificati automaticamente.

Con **almeno due interessi**, dal 01/01/2027 il sistema programma
automaticamente le aste **martedì e giovedì alle 21:00 Europe/Rome**, una
ogni 10 minuti, massimo **12 per sera** (21:00-22:50), con overflow alla
sessione successiva. Non vengono usati venerdì, sabato, domenica o lunedì.
L’ordine è deterministico: più interessi prima, poi data in cui il giocatore
ha raggiunto due interessi, poi nome. Le nuove programmazioni automatiche
hanno almeno due ore di preavviso. Un cron Supabase ogni 5 minuti esegue
l’automazione anche se nessuno apre il portale; prima del 01/01/2027 è no-op.
Già prima del 01/01/2027 la sezione Aste mostra **Prossime aste automatiche
previste**, distinta dalle aste già programmate: per ogni giocatore con almeno
due interessi eleggibili compaiono società interessate e **giorno, data e ora
precisi Europe/Rome**. La stessa data prevista è mostrata in Svincolati,
Classifica interessi, dettaglio giocatore, Comparatore e, per la prossima
asta, nella card Aste della Home. È una simulazione in sola lettura
(`market_auto_auction_preview`) che replica ordine, slot ogni 10 minuti,
massimo 12 per sera, due ore di preavviso, conflitti con aste
programmate/manuali e recuperi dovuti, senza creare aste prima
dell’apertura. La data è etichettata come prevista e può cambiare se cambiano
gli interessi, se una società interessata propone un’altra data
martedì/mercoledì/giovedì o se il SUPER ADMIN sposta/annulla; con automazione disattivata,
programmazione soppressa o meno di due società con posto libero non viene
mostrata una data fuorviante.
### Proposta data asta da società interessata

Da Aste (previste, programmate e sala), Svincolati/dettaglio e viste che
mostrano la data, una società con interesse/partecipazione attiva — o il
SUPER ADMIN — può scegliere una data e, facoltativamente, uno slot
21:00–22:50 ogni 10 minuti. Se l’ora è omessa viene assegnato il primo
slot libero dalle 21:00. La RPC atomica `auction_propose_date` crea subito
l’asta se era solo prevista oppure sposta quella esistente, senza
approvazione. Sono ammessi solo martedì, mercoledì e giovedì Europe/Rome
dal 01/01/2027, con preavviso minimo di 2 ore, massimo 12 aste per sera e
nessun conflitto entro 10 minuti; venerdì-lunedì, date passate, aste già
iniziate/concluse, giocatori acquistati e società non interessate vengono
rifiutati server-side. Nuova data precisa, società proponente e data della
proposta sono visibili in tempo reale in Aste, Home, Svincolati, Classifica
interessi, Comparatore e Acquisti dove pertinente; evento e attività sono
registrati. La previsione automatica tratta l’asta proposta come slot
occupato e non la duplica. Se non viene avviata entro le 23:59 del giorno
scelto, vale il recupero automatico esistente nella prima sessione utile
(martedì→mercoledì, mercoledì→giovedì, giovedì→martedì successivo). Anche
programmazione, spostamento e ripetizione SUPER ADMIN rispettano gli
stessi giorni/fascia/slot. Limite 5 e acquisto diretto non cambiano.

Il SUPER ADMIN può disattivare/riattivare la programmazione automatica da
Aste o dal Pannello Super Admin senza annullare aste già programmate/manuali,
e può sempre programmare, spostare, annullare, avviare, sospendere,
riprendere, escludere, non validare, ripetere e validare manualmente.

Dopo la programmazione altre società possono aggiungersi manifestando
interesse, anche dal pulsante “Manifestare interesse e partecipare”, fino
all’avvio effettivo; se una società rimuove l’interesse prima dell’avvio viene
rimossa dai partecipanti. Se gli interessi scendono sotto due prima
dell’avvio, l’asta automatica viene annullata e resa invisibile e il giocatore
passa alla regola singolo interesse con countdown ripartito; se tornano
almeno due interessi, viene riprogrammata nella prima sessione utile. Se il
SUPER ADMIN annulla/non valida un’asta, la riprogrammazione automatica resta
soppressa finché gli interessi non cambiano o l’automazione non viene
riattivata. Nell’istante dell’avvio l’elenco partecipanti si blocca.

Se un’asta programmata non viene avviata entro le **23:59 Europe/Rome** del
giorno previsto, il sistema la sposta in **Recupero**: martedì→mercoledì
21:00, giovedì→martedì successivo 21:00, mercoledì→giovedì 21:00, sempre
slot ogni 10 minuti senza conflitti e mai venerdì-lunedì. Una data spostata
manualmente dal SUPER ADMIN viene rispettata e passa in recupero solo se
anche quella data scade senza avvio. All’orario programmato, se sono presenti
tutte le società coinvolte una di loro può attivare l’asta; se manca qualcuno
resta in attesa fino al recupero o all’intervento del SUPER ADMIN.

Prima offerta 1 credito, rilanci +1/+10 o importo totale personalizzato,
timer server-side di 25 secondi riavviato a ogni offerta valida. Il pulsante
rosso “Lascia giocatore” è definitivo per quell’asta; chi è in testa non può
lasciare né rilanciare contro se stesso. Se una società entrata si
disconnette, dopo una breve tolleranza l’asta si sospende e il timer resta
fermo finché rientra oppure interviene il SUPER ADMIN.

Se il SUPER ADMIN annulla un’asta, oppure non ne valida il risultato, l’asta
sparisce subito dalla sezione per squadre e SUPER ADMIN: non resta in
calendario, sala, risultati da validare, Acquisti, card o conteggi e non
esiste uno storico visibile delle annullate. A conclusione il risultato resta
in attesa di validazione e riserva un posto; solo dopo la validazione compare
tra gli **Acquisti completati**. Se l’asta validata è venduta, il giocatore risulta
acquistato e gli interessi vengono chiusi; se è invenduta resta disponibile.
Non viene controllato il saldo crediti e la validazione non modifica crediti,
rose, scambi o formazioni.

## Credenziali squadre

- **Username = nome esatto della squadra, maiuscole incluse**
- **Password = codice numerico personale di 6 cifre**, diverso per ogni
  squadra e generato in modo casuale dal sistema alla creazione/reset.

Esempio di formato: username `MESSI MALEN FC`, password numerica personale
comunicata dal Super Admin. Le password reali non vanno mai scritte in questo
README, nel repository o in altri file: il pannello le mostra una sola volta
alla creazione/reset e in seguito possono solo essere reimpostate. La rinomina
di una squadra cambia lo username ma non la password numerica.

> **Avviso di sicurezza:** un codice di sole 6 cifre è pratico per la lega ma
> resta una password debole: va comunicato solo alla squadra interessata e
> non riutilizzato per altri servizi.

Supabase Auth richiede un'email: il portale converte il nome squadra in
un'email sintetica deterministica, senza esporre segreti nel frontend:

```text
slug = nome squadra in minuscolo, accenti rimossi,
       sequenze non alfanumeriche sostituite da un punto,
       punti iniziali/finali rimossi
email = slug@teams.fantacastronuovo.it
```

Esempio: `MESSI MALEN FC` → `messi.malen.fc@teams.fantacastronuovo.it`.
Il dominio è configurabile in `config.js` (`TEAM_EMAIL_DOMAIN`) e deve
restare identico nella variabile `TEAM_EMAIL_DOMAIN` dell'Edge Function.
Le password sono gestite da Supabase Auth e non sono salvate in chiaro nel
database.

## Prerequisiti

- Account Supabase (piano gratuito sufficiente per iniziare).
- Account GitHub, se pubblichi su GitHub Pages.
- Supabase CLI, per deployare l'Edge Function:
  <https://supabase.com/docs/guides/cli>
- Un browser moderno. Per lo sviluppo locale basta un server statico,
  ad esempio `python3 -m http.server 8000` nella cartella del progetto.

## Setup Supabase passo-passo

### 1. Crea il progetto Supabase

1. Vai su <https://supabase.com/dashboard> e crea un nuovo progetto.
2. Annota **Project URL** e chiave **anon / publishable** da
   Project Settings → API. La chiave `service_role` non va mai nel frontend
   né nel repository GitHub.

### 2. Crea tabelle, trigger e Realtime

In Supabase → SQL Editor:

1. Esegui tutto `supabase/schema.sql`.
2. Esegui tutto `supabase/policies.sql`.
3. Esegui tutto `supabase/rose-scambi.sql` (tabelle `roster_players` e
   `team_credits` per il Valutatore scambi, con RLS: lettura per le
   squadre attive, scrittura solo Super Admin, e RPC atomica
   `import_rosters`).
4. Esegui `supabase/probabili.sql` e poi `supabase/probabili-categorie.sql` (categorie private senza indice numerico; correzioni manuali con motivo/scadenza).
5. Esegui tutto `supabase/crediti-scambi.sql` (crediti attuali +
   bonus gennaio; lettura pubblica per gli account autenticati attivi,
   scrittura solo Super Admin, nessuna lettura anonima).
6. Esegui tutto `supabase/aste.sql` (sezione indipendente Aste:
   tabelle `auctions`, `auction_participants`, `auction_presence`,
   `auction_bids`, `auction_events`, RLS e RPC transazionali; collegata
   agli interessi per sincronizzare i partecipanti fino all'avvio e bloccarli all'avvio).
7. Esegui tutto `supabase/scambi-v2.sql` (fattori rest-of-season:
   `roster_player_factors`, `player_availability`, `data_sync_log`;
   storage leggero, solo ultimo stato dei 200 giocatori) e deploya
   l'Edge Function `trade-factors-sync`. Lo snapshot iniziale è in
   `data/trade-factors.json`; il pulsante Super Admin "Aggiorna fattori"
   scarica in streaming il solo file light del dataset pubblico Kaggle
   (mai zip/CSV intero in memoria: conserva solo aggregati Serie A e i
   200 giocatori in rosa) e aggiorna statistiche e calendario
   (openfootball, CC0) in place a blocchi. Disponibilità, rischio
   infortuni e correzioni manuali Probabili non vengono sovrascritte e si
   correggono dagli editor Super Admin.
8. Esegui tutto `supabase/mercato-aste-2027.sql` (apertura acquisti
   01/01/2027 Europe/Rome, stato interessi/acquisti diretti con RLS e
   Realtime, acquisto diretto a 1 credito dopo 10 giorni, revoca SUPER
   ADMIN, aste automatiche martedì/giovedì 21:00 con massimo 12 per sera,
   recuperi, toggle automazione e cron Supabase ogni 5 minuti).
9. Esegui tutto `supabase/acquisti-limite-5.sql` (limite massimo default 5
   acquisti completati per società, posti riservati da aste in testa/in attesa
   validazione, blocco interessi/partecipazioni a 5/5, cleanup interessi
   residui, controlli atomici in diretto/join/offerta/validazione, cambio
   limite SUPER ADMIN con audit e riepilogo pubblico alle società autenticate).
10. Esegui tutto `supabase/aste-automatiche-previsioni.sql` (RPC in sola
   lettura `market_auto_auction_preview`: date previste precise delle aste
   automatiche prima ancora che vengano create, con stessa priorità/slot/
   conflitti dell’automazione; anonimo bloccato).
11. Esegui tutto `supabase/v30-probabili-recency-proposta-data-aste.sql`
   (recency/gerarchie Probabili, fonte automatica Sky-first dichiarata,
   proposta data asta mar/mer/gio e seed verificato Corvi Panchina).
12. Esegui tutto `supabase/comparatore.sql` (tabella leggera
   `free_agent_stats`, ultimo stato per svincolato, RLS lettura account
   attivi/scrittura solo Super Admin, Realtime e RPC atomica
   `import_assisted_stats` per aggiornare insieme rose e svincolati).

`schema.sql` crea `profiles`, `players`, `interests` (con vincolo
`UNIQUE(player_id, admin_id)`), `market_settings` (riga singola, mercato
chiuso di default), `activity_logs`, trigger di aggiornamento e registro
attività, la RPC `log_login()` e aggiunge le tabelle alla pubblicazione
Realtime `supabase_realtime`.

Verifica Realtime anche da interfaccia: Database → Replication (o
Realtime → Publications) e controlla che `interests`, `players`,
`market_settings`, `activity_logs` e `profiles` siano nella pubblicazione
`supabase_realtime`. Se una tabella manca, aggiungila da lì.

`policies.sql` abilita Row Level Security su tutte le tabelle e crea le
funzioni helper `is_super_admin()`, `is_active_user()` e
`market_is_open()`:

- utenti autenticati attivi leggono giocatori, profili, interessi e stato
  mercato; il registro accessi/azioni è leggibile solo dal Super Admin;
- ogni Admin crea/elimina solo i propri interessi, solo a mercato aperto;
- solo il Super Admin modifica giocatori, mercato e profili, e può
  resettare tutti gli interessi;
- `activity_logs` non è scrivibile direttamente dal client: scrivono solo
  trigger e funzioni `security definer`.

### 3. Deploya l'Edge Function admin-teams

L'Edge Function gestisce creazione, rinomina, reset password,
disattivazione e riattivazione degli account squadra tramite Auth Admin API.
Verifica prima che il chiamante sia un Super Admin attivo; la chiave
`service_role` è letta solo dalle variabili d'ambiente della funzione.

Con Supabase CLI, dalla cartella del progetto:

```bash
supabase login
supabase link --project-ref <PROJECT_REF>
supabase functions deploy admin-teams
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` sono
fornite automaticamente alle Edge Functions da Supabase: non devi impostarle
a mano e non devi copiarle nel codice. Se cambi `TEAM_EMAIL_DOMAIN` in
`config.js`, impostalo uguale anche come secret della funzione:

```bash
supabase secrets set TEAM_EMAIL_DOMAIN=teams.fantacastronuovo.it
```

### 4. Crea il Super Admin

1. In Supabase → Authentication → Users → Add user, crea un utente:
   - Email: slug del nome Super Admin + `@teams.fantacastronuovo.it`
     (es. nome `SUPER ADMIN FC` → `super.admin.fc@teams.fantacastronuovo.it`)
   - Password: password personale scelta dal Super Admin e conservata in
     modo sicuro (non scriverla nel repository)
   - Auto Confirm User: attivo.
2. Copia l'UUID dell'utente creato.
3. Apri `supabase/seed-super-admin.sql`, sostituisci UUID e nome, ed
   eseguilo in SQL Editor. Crea il profilo con ruolo `super_admin`.

### 5. Configura il frontend

Modifica `config.js` con i valori pubblici del tuo progetto:

```js
window.FANTA_CONFIG = {
  SUPABASE_URL: "https://<PROJECT_REF>.supabase.co",
  SUPABASE_ANON_KEY: "<ANON_O_PUBLISHABLE_KEY>",
  TEAM_EMAIL_DOMAIN: "teams.fantacastronuovo.it"
};
```

Solo URL e chiave anon/publishable: **mai** la chiave `service_role`.

### 6. Primo accesso e dati reali

1. Apri il portale e accedi come Super Admin con username scelto e la sua
   password personale.
2. Nel Pannello Super Admin crea gli account delle squadre: lo username sarà
   il nome esatto della squadra e il sistema genererà una password numerica
   personale di 6 cifre, mostrata una sola volta da comunicare alla squadra.
3. Inserisci gli svincolati dal modulo oppure importa un CSV con intestazione
   `Nome,Ruolo,Squadra,Quotazione` (ruolo `P`, `D`, `C` o `A`).
   Template con solo intestazione: `supabase/players-template.csv`.
   Nel progetto non ci sono dati fittizi.
4. Apri il mercato quando le squadre possono manifestare interesse.

## Pubblicazione su GitHub Pages

Il frontend è statico e compatibile con GitHub Pages; backend, Auth,
Realtime ed Edge Function restano su Supabase.

1. Crea un repository GitHub (ad esempio `fanta-castronuovo-svincolati`).
2. Carica i file del progetto nella root del repository. Controlla che
   `config.js` contenga solo URL e chiave anon/publishable.
3. Nel repository: Settings → Pages → Build and deployment →
   Deploy from a branch → branch `main`, cartella `/ (root)`.
4. Attendi la pubblicazione e apri l'URL GitHub Pages indicato.
5. In Supabase → Authentication → URL Configuration, aggiungi l'URL
   GitHub Pages a Site URL / Redirect URLs se richiesto dalla tua
   configurazione Auth.

Nota: al momento della consegna GitHub non risultava collegato a Muse,
quindi il progetto è stato costruito e verificato localmente, pronto da
caricare. Nessun repository è stato pubblicato automaticamente.

## Funzionalità

- `activity_logs` è leggibile solo dal Super Admin
  (`supabase/registro-solo-super-admin.sql`): le squadre generano log tramite
  trigger/`log_login()` security definer ma ricevono 0 righe in SELECT;
  anonimo nessun accesso. Il frontend interroga e sottoscrive il registro
  solo per il Super Admin.
- Login privato per squadra, logout, sessione persistente. Redirect post-login,
  redirect da Admin non autorizzato e link Home usano `dashboard.html?v=31`
  (coerente con `script.js?v=31`) per evitare che la cache del browser mostri
  una Home precedente senza refresh manuale; URL base e file restano invariati.
- Home (`dashboard.html`) organizzata per aree: stato sistema
  “Sistema operativo funzionante” in verde con pallino quando i dati sono
  caricati correttamente (rosso “Sistema non disponibile” in caso di errore),
  stato reale mercato, svincolati disponibili, miei/totale interessi e data
  aggiornamento fattori; card Mercato (Svincolati, Classifica interessi,
  Scarica immagine interessi) e Strumenti squadra (Valutatore scambi,
  Comparatore, Probabili, Formazione consigliata). Registro accessi/azioni e attività
  recenti sono visibili solo al Super Admin.
- Elenco svincolati con ricerca, filtri Tutti/P/D/C/A, ordinamento per
  nome, quotazione o numero di interessi.
- Pulsante MANIFESTA INTERESSE / RIMUOVI INTERESSE, un solo interesse per
  squadra e giocatore, disabilitato a mercato chiuso. Svincolati, Classifica
  e dettaglio mostrano stato acquisto diretto/asta automatica, giorno/data/ora
  previsti precisi e countdown; il pulsante “Acquista ora — 1 credito” compare solo alla
  società con l’unico interesse quando è eleggibile.
- Dettaglio giocatore con squadre interessate.
- Classifica degli interessi aggiornata in tempo reale.
- Pulsante "Scarica immagine interessi" in Home e Classifica: genera
  un PNG verticale da 1080 px con sezione "ASTE PROGRAMMATE E PREVISTE"
  (giorno/data/ora Europe/Rome, giocatore, ruolo colorato, club/quotazione,
  società interessate/partecipanti, stato e proponente), riepilogo interessi
  per ruolo e per squadra, statistiche, data di generazione e note.
- Pulsante "↓ Scarica immagine aste" in Aste: genera un PNG verticale
  dedicato da 1080 px (`fanta-castronuovo-aste-YYYY-MM-DD.png`) con
  riepilogo e calendario cronologico delle aste previste/programmate/in
  corso o in attesa; dati ricaricati al click, cancellate/non validate
  escluse, nota su possibili cambi data mar/mer/gio e acquisti completati
  nella sezione Acquisti.
- Valutatore scambi (`scambi.html`, modello in `trade-model.js`, test in
  `tests/trade-model.test.js`): vista semplice mobile-first. La squadra
  loggata è bloccata (Super Admin sceglie entrambe), sceglie avversaria,
  giocatori che dà/riceve solo dalle rose reali e crediti con etichette
  "Crediti che dai / Crediti che ricevi" (1 a 1). Risultato immediato:
  verdetto semplice (Equilibrato / Conviene a te / Conviene all'altra
  squadra / Sbilanciato), valori stimati, percentuali, conguaglio e
  massimo 3 motivi brevi. Scomposizione tecnica, statistiche, fonti,
  date, fascia prudente e metodo stanno nella sezione chiusa
  "Perché? Dettagli". Azzera ripristina avversaria predefinita,
  selezioni e crediti.
  Modello dietro le quinte invariato e orientato a fine stagione:
  valore stagionale = 45% costo acquisto + 55% rendimento stagionale
  stimato (minuti/titolarità attesi residui, gol/assist o clean
  sheet/parate, cartellini, shrinkage per pochi minuti); disponibilità
  penalizzata in proporzione alle giornate residue perse; rischio
  infortuni testuale Basso/Moderato/Alto/Dati insufficienti con
  motivazione e fonte (alto −6%, moderato −3%); calendario residuo
  ±5%, prossime 5 partite ±3,5%. Verdetto 5/15 punti percentuali.
  Sezione privata "Chi potresti scambiare": solo rosa della squadra
  loggata (Super Admin seleziona la squadra), massimo 5 giocatori che
  finora non hanno reso rispetto al costo, con frase semplice, pochi
  numeri e pulsante "Valuta scambio" che precompila il lato "dai".
  Etichette prudenti "Valuta uno scambio", "Da monitorare" e
  "Non svendere" per stop brevi, pochi dati o valore residuo buono.
  Guardrail top player: titolari solidi/performanti (minuti, titolarità
  stimata, rendimento e valore residuo alti, disponibili) sono esclusi
  dai consigli anche se il costo d'acquisto era altissimo; i titolari
  solidi appena sotto soglia possono solo essere "Non svendere / solo
  offerta enorme". Regressione McTominay nei test: Scott McTominay,
  Napoli C, costo 94, 12 presenze/11 titolarità/985 minuti/4 gol,
  disponibile rischio basso, stimato 51, escluso dai consigli.
  Crediti: disponibili effettivi = attuali dichiarati da ste il
  15/12/2026 + 100 gennaio (ACD 132, AL-NASK 120, BORGO 155,
  BULFARO 202, CAZZ 159, FC MANCA 132, LUKANIA 182, MESSI MALEN 115).
  Il conguaglio consigliato è cappato alla disponibilità di chi paga
  (schema `supabase/crediti-scambi.sql`): se il pareggio teorico la
  supera, mostra massimo pagabile e sbilancio residuo. I crediti sono
  pubblici nel portale per gli account autenticati attivi: nel
  Valutatore si vedono attuali, +100 gennaio e disponibili della
  propria squadra e dell'avversaria, più l'elenco compatto di tutte le
  8 squadre in sezione chiusa; scrittura solo Super Admin e nessuna
  esposizione anonima. Restano invece privati Probabili/categorie e
  consigli "Chi potresti scambiare".
  Provenienza: dati osservati (presenze, titolarità, minuti,
  gol/assist o clean sheet/parate, cartellini) da dataset pubblico
  Kaggle; calendario openfootball CC0; disponibilità/rischio da
  snapshot fattuali SoccerNews/TuttoFantacalcio + editor Super Admin.
  Minuti attesi, titolarità futura, rendimento, valore e categorie
  Probabili sono categorie derivate nel portale e da fonte automatica
  dichiarata. Sky Sport è la fonte primaria quando pubblica le probabili;
  il job programmato Muse le legge rispettando termini/robots/copyright,
  senza scraping nel portale e senza copia integrale di testi, salvando
  solo categoria, motivo breve, fonte/data e recency minima. Se Sky non ha
  ancora pubblicato o non è utilizzabile direttamente, viene usato un
  fallback pubblico affidabile e la fonte reale viene mostrata. Nessun
  dato Fantacalcio.it viene importato automaticamente. Per
  fantamedia/media voto/partite a voto/quotazione attuale/FVM è
  disponibile solo import Excel/CSV assistito Super Admin
  (`supabase/statistiche-assistite.sql`, colonne nullable ultimo stato
  sui 200 fattori, fonte/data dichiarate, matching verificato sulle
  rose, errori = nulla importato); se caricate lecitamente, incidono
  su rendimento stimato Scambi e consigli; nella formazione la
  fantamedia già presente è solo un fattore con data mostrata e peso
  ridotto se non recente. Senza import resta assente
  e il modello usa i dati osservati già presenti.
  Aggiornamento con pulsante Super Admin via Edge Function
  `trade-factors-sync` in streaming sul solo file Kaggle light;
  cron automatico non attivo perché richiederebbe una credenziale
  di servizio per la chiamata schedulata.
- Comparatore nativo (`comparatore.html`, menu dopo Valutatore scambi):
  confronto testa a testa tra tutti i 200 giocatori in rosa e i 343
  svincolati, con ricerca per lato e filtri Tutti/In rosa/Svincolati e
  P/D/C/A. Mostra società proprietaria o “Svincolato”, club, ruolo,
  Pv/media voto/fantamedia, bonus/malus per Pv e dettagli disponibili
  (per le rose presenze/titolarità/minuti, clean sheet/parate, disponibilità,
  rischio, calendario e valore stimato resto stagione; per gli svincolati
  quotazione listone, società interessate, gol subiti, rigori, cartellini e
  autogol). Tabella mobile affiancata con barre relative e vincitore per
  metrica; avviso se i ruoli differiscono; pulsanti Inverti, Azzera e Copia
  confronto. Verdetto prudente: fantamedia 40%, continuità Pv 25%,
  bonus/malus per Pv 20%, disponibilità nota 10% e valore resto stagione
  5% solo tra due giocatori in rosa; criteri mancanti esclusi e pesi
  riproporzionati. Costo acquisto, quotazione e interessi sono contesto,
  non qualità. Categoria Probabili solo per la propria rosa o SUPER ADMIN,
  mai per le rose altrui e mai nel verdetto. Nessun iframe/scraping:
  il Comparatore originale Fantacalcio.it è solo linkato.
- Probabili PRIVATO (`probabili.html`): ogni squadra vede solo la
  propria rosa, senza indici numerici 0–100, percentuali o semafori.
  Ogni giocatore ha una categoria semplice — **Titolare probabile**,
  **Ballottaggio**, **Panchina**, **Indisponibile** o **Dati
  insufficienti** — con motivo, fattori (ultime partite, panchine recenti,
  ultima presenza/titolarità, gerarchia di ruolo/club,
  presenze/titolarità/minuti stagionali, disponibilità/infortunio/
  squalifica, difficoltà partita facile/fattibile/ostica e prossima
  avversaria), fonte/data e affidabilità/freschezza. Recency e gerarchia
  recente prevalgono sui totali stagionali: Corvi, secondo portiere dietro
  Daffara con ultima presenza 24 ottobre, è Panchina e non viene consigliato
  se esiste un’alternativa migliore; se fosse l’unico portiere disponibile,
  la formazione lo mostrerebbe solo con rischio esplicito. Aggiornamento
  automatico martedì/venerdì mattina più controllo leggero giovedì sera:
  Sky Sport primario quando pubblicato, fallback affidabile dichiarato se
  non ancora pubblicato/non utilizzabile direttamente, nessuno scraping nel
  portale, nessuna copia integrale, nessuna percentuale e nessun file
  richiesto a ste. Indisponibili e
  squalificati sono sempre Indisponibile; pochi dati producono Dati
  insufficienti. Correzioni manuali SUPER ADMIN con motivo e scadenza
  (default 7 giorni) hanno precedenza fino a scadenza, salvo
  indisponibilità fattuale; alla scadenza torna la categoria automatica.
  Il "Miglior undici consigliato" è nella pagina separata Formazione
  consigliata (`formazione.html`): moduli reali, scelta per categoria,
  continuità, rendimento/fantamedia esistente e calendario, rischi e
  prime alternative spiegati a parole, pulsante Copia formazione senza
  indici. Se la fantamedia non è recente ne viene mostrata la data e il
  peso nella scelta è ridotto; la funzione non si blocca in attesa di un
  nuovo file. Tabella `lineup_status` con RLS: lettura solo per la rosa
  propria, SUPER ADMIN vista gestione/editor sincronizzato con la
  squadra selezionata; storage leggero, solo ultimo stato.
- Importazione rose dal Pannello Super Admin con CSV
  `Squadra,Giocatore,Ruolo,Club,Quotazione` e colonna facoltativa
  `CreditiResidui`: sostituzione integrale e atomica tramite RPC
  `import_rosters` (solo Super Admin); con errori nel file non viene
  importato nulla. Se la colonna crediti manca, i crediti residui già
  salvati restano invariati.
- Pannello Super Admin: CRUD giocatori, import/export CSV con report di
  errori e duplicati, gestione squadre via Edge Function, apertura/chiusura
  mercato, reset interessi con conferma, registro attività.
- Aggiornamenti Realtime su interessi, giocatori, mercato, attività e
  profili, con indicatore di connessione.
- Layout responsive per computer, tablet e smartphone.

## Test consigliati prima dell'uso in lega

1. Login Super Admin con username scelto e password personale.
2. Creazione di due squadre di prova dal pannello e login con entrambe.
3. Verifica che un Admin non veda il Pannello Super Admin.
4. Inserimento giocatori manualmente e tramite CSV, inclusi duplicati ed
   errori di ruolo/quotazione.
5. Apertura mercato, manifestazione interesse da due squadre sullo stesso
   giocatore, verifica aggiornamento immediato sull'altra sessione.
6. Rimozione interesse e impossibilità di duplicarlo.
7. Ricerca, filtri P/D/C/A e ordinamenti.
8. Classifica interessi e dettaglio giocatore.
9. Chiusura mercato: consultazione possibile, interessi non modificabili.
10. Reset interessi con conferma, solo da Super Admin.
11. Rinomina squadra, reset password, disattivazione e riattivazione.
12. Prova su smartphone e tablet.
13. Controllo che nel repository non ci siano chiavi `service_role` o
    segreti: cercare `service_role` deve dare solo avvisi e il riferimento
    alla variabile d'ambiente nell'Edge Function, mai un valore reale.

## Troubleshooting

- **"Configurazione da completare"**: `config.js` contiene ancora i
  segnaposto. Inserisci URL e chiave anon/publishable reali.
- **Credenziali non valide**: lo username deve essere il nome esatto della
  squadra, maiuscole e spazi inclusi; la password è il codice numerico
  personale di 6 cifre comunicato dal Super Admin. Controlla anche che
  l'utente Auth esista e sia confermato.
- **Account disattivato**: il profilo ha `active = false`; il Super Admin
  deve riattivarlo dal pannello.
- **Profilo non trovato dopo il login**: l'utente Auth esiste ma manca la
  riga in `profiles`. Per il Super Admin esegui `seed-super-admin.sql`;
  per le squadre ricreale dal pannello.
- **Gestione squadre non funziona**: verifica di aver deployato l'Edge
  Function `admin-teams` e che il chiamante sia Super Admin attivo.
  Controlla i log in Supabase → Edge Functions → admin-teams.
- **Realtime non aggiorna**: verifica che le tabelle siano nella
  pubblicazione `supabase_realtime` e che le policy SELECT consentano la
  lettura agli utenti attivi.
- **Interesse rifiutato**: mercato chiuso, account disattivato, interesse
  duplicato o tentativo di modificare interessi di un'altra squadra (RLS).
- **CSV rifiutato**: intestazione esatta `Nome,Ruolo,Squadra,Quotazione`,
  ruolo P/D/C/A, quotazione numerica non negativa, niente duplicati
  nome+squadra.

## Sicurezza in breve

- RLS attiva su tutte le tabelle; permessi verificati lato backend.
- Nessuna chiave `service_role` nel frontend o nel repository.
- Operazioni privilegiate solo nell'Edge Function, dopo verifica JWT e
  ruolo Super Admin.
- Password gestite da Supabase Auth, mai salvate in chiaro nel database.
- Password squadre numeriche personali di 6 cifre: vedi l'avviso sopra.

## Pulizia automatica accessi

Ogni lunedì alle 03:00 UTC, `pg_cron` elimina da `activity_logs` solo gli eventi `login` più vecchi di 30 giorni. Interessi manifestati, giocatori, squadre e altri eventi del registro non vengono toccati. Vedi `supabase/cleanup-access-logs.sql`.


### Aggiornamento fantamedia da file fornito da ste

Il 15/12/2026 ste ha fornito `Statistiche_Fantacalcio_Stagione_2026_27.xlsx` (607 giocatori Serie A). Per le rose: Pv 200/200, Mv/Fm 195/200 (5 con Pv=0 restano senza medie inventate), quotazione/FVM assenti nel file e quindi null. Per il Comparatore, lo stesso file è stato abbinato in modo rigoroso nome+ruolo+club a **343/343 svincolati** (280 con Pv>0 e Mv/Fm, 63 con Pv=0 e medie null), importando solo ultimo stato leggero in `free_agent_stats`: Pv, Mv, Fm, Gf, Gs, Rp, Rc, R+, R-, Ass, Amm, Esp, Au e id sorgente. Per gli aggiornamenti successivi il Super Admin usa in Admin **“Importa Excel/CSV statistiche”**: l’Excel foglio `Tutti` aggiorna atomicamente rose (copertura 200/200 obbligatoria; errori/duplicati/incompletezza annullano tutto) e svincolati abbinati in modo univoco nome+ruolo+club, segnalando eventuali non abbinati senza inventare dati; il CSV assistito resta per le sole rose. Nessuno scraping automatico da Fantacalcio.it; il sync fattori preserva fantamedia/media/partite a voto e non tocca `free_agent_stats`.

- Login: credenziali errate o account Auth senza profilo portale mostrano solo “Nome società o password non corretti”; la sessione non valida viene chiusa e l’errore sparisce appena si corregge username o password.
