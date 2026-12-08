# Registro voli – Aviosuperficie Massalengo (LO04)

Web app installabile per registrare i voli dai telefoni dei piloti.

- **Piloti:** aprono l'app, inseriscono una volta il codice del campo e registrano decollo e atterraggio. Funziona anche senza rete (i voli partono appena torna la connessione).
- **Direttore:** scheda «Direttore», accesso con account Google abilitato. Vede il registro, corregge o elimina voli, stampa il registro con spazio firma, scarica il CSV e cambia il codice del campo.

## Struttura
- `index.html`, `app.js` (bundle), `sw.js`, `manifest.webmanifest`, icone: il sito pubblicato su GitHub Pages.
- `src/`: sorgenti (`app.js`, `firebase-config.js`). Il bundle si rigenera con
  `npx esbuild src/app.js --bundle --format=esm --minify --target=es2020 --outfile=app.js` (serve `npm i firebase`).
- `firestore.rules`: regole di sicurezza da incollare in Firebase → Firestore → Regole.

## Backend
Progetto Firebase `registro-voli-lo04` (Firestore europe-west8 Milano, Auth anonima + Google).
La configurazione in `src/firebase-config.js` è pubblica per design: la protezione è nelle regole.

## Cambiare direttore
Aggiungere l'email Google in `ADMIN_EMAILS` (src/app.js) e in `isAdmin()` (firestore.rules), poi ripubblicare entrambi.
