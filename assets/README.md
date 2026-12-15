# Immagine del Portale Interattivo

Immagine fornita da ste il 2026-12-15: uomo con occhiali tecnologici al
computer in uno stadio, con stemma e titolo “PORTALE INTERATTIVO FANTA
CASTRONUOVO”. È l'immagine del portale interattivo e sostituisce nel
portale l'immagine/logo del sito ufficiale.

File sorgente ricevuto:
`workspace/user/files/CDAD042F-1CCB-4CD4-ABDD-D33EF2CCB21F-photo-3FA147F1-D491-40A3-85C1-CEEED7584C41.jpg`
(JPEG 1179x1475). L'originale caricato resta conservato fuori dal repo.

File creati in questa cartella:

- `portale-interattivo.svg` — contenitore SVG testuale che incorpora
  l'immagine completa ridimensionata a 900x1126 px senza deformarla e
  ottimizzata per il web (JPEG progressivo, qualità 84); usato nella
  schermata di login e nei footer.
- `portale-interattivo-icon.svg` — contenitore SVG testuale che incorpora
  una derivata quadrata 512x512 px ritagliata dalla stessa immagine sulle
  coordinate originali x=140..1039, y=0..899 (stemma e titolo completi,
  con volto e computer nella parte inferiore; JPEG progressivo qualità
  86); usato in header e come favicon, dove l'immagine completa verticale
  sarebbe illeggibile.

Le copie JPEG ottimizzate `portale-interattivo.jpg` e
`portale-interattivo-icon.jpg` sono conservate nella copia locale e nello
zip del progetto; nel repository gli stessi JPEG sono incorporati negli
SVG pubblicati.

Alt text completo: “Portale Interattivo Fanta Castronuovo: uomo con
occhiali tecnologici al computer”. Alt text header: “Stemma e titolo del
Portale Interattivo Fanta Castronuovo”.

## Sostituire l'immagine

Rigenera gli SVG incorporando i nuovi JPEG ottimizzati, mantieni gli stessi
nomi file e incrementa il parametro `?v=` nei riferimenti HTML per evitare
la cache del browser.
