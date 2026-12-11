// Controlli del ritmo personale (ritmo.js) e del motore col ritmo. Uso: node app/prototipo/test/ritmo.js
const D = require("../dati.js"), M = require("../motore.js"), X = require("../dischi.js"), T = require("../ritmo.js"), S = require("../sequenza.js");
let problemi = 0, casi = 0;
const P = (msg) => { problemi++; if (problemi <= 40) console.log("  ✗ " + msg); };
const vicino = (a, b, tol, msg) => { if (!(Math.abs(a - b) <= tol)) P(`${msg}: atteso ${b}, avuto ${a}`); };
const R0 = M.costanti.RITMO0;

/* ---------- 1. durata di una seduta dalle ore delle serie ---------- */
const t0 = Date.parse("2026-12-01T18:00:00Z");
function sed(ore, extra) {
  const ex = {};
  ore.forEach((o, i) => { const k = "casa:A:es" + (i % 3); ex[k] = ex[k] || { done: [], t: [] }; ex[k].done.push(true); ex[k].t.push(t0 + o * 1000); });
  return Object.assign({ ex }, extra || {});
}
vicino(T.durata(sed([0, 100, 200, 300])), 300, 0, "4 serie in 5 minuti");
if (T.durata(sed([0, 100, 200])) !== null) P("3 serie: troppo poche, deve dare null");
if (T.durata(sed([0, 100, 200, 200 + 16 * 60])) !== null) P("buco di 16′: seduta interrotta, deve dare null");
if (T.durata(sed([0, 100, 200, 200 + 14 * 60])) === null) P("buco di 14′: è ancora una seduta");
// serie tolte (done false) non contano, ore vecchie senza «t» nemmeno
const s1 = sed([0, 100, 200, 300, 5000]); s1.ex["casa:A:es1"].done[1] = false;
vicino(T.durata(s1), 300, 0, "una serie tolta (l'ora resta ma non conta)");
if (T.durata({ ex: { a: { done: [true, true, true, true] } } }) !== null) P("sedute vecchie senza ore: niente misura");

/* ---------- 2. combinare le misure ---------- */
let c = T.combina([], R0);
if (c.ritmo !== R0 || !c.stima || c.n) P("nessuna misura: deve restare quello di partenza");
c = T.combina([1.2], R0); vicino(c.ritmo, (1.2 + R0) / 2, 0.01, "una misura: media con quello di partenza");
c = T.combina([1.2, 1.3, 1.25, 1.21], R0); vicino(c.ritmo, 1.23, 0.011, "quattro misure: la mediana, senza quello di partenza");
c = T.combina([3.5, 3.6, 3.7], R0); vicino(c.ritmo, T.costanti.MAX_R, 0, "tetto");
c = T.combina([0.6, 0.7, 0.8], R0); vicino(c.ritmo, T.costanti.MIN_R, 0, "pavimento: mai più veloce del modello");
c = T.combina([1.1, 1.1, 1.1, 1.1, 1.1, 1.1, 2.4, 2.4], R0); vicino(c.ritmo, 1.1, 0, "contano solo le ultime 6");
c = T.combina([null, 1.4, null, 1.4, 1.4], R0); if (c.n !== 3) P("i null non contano come misure");

/* ---------- 3. il motore col ritmo ---------- */
for (const l of Object.keys(D.SCHEDA.luoghi)) for (const g of D.SCHEDA.luoghi[l].giorni) {
  const bl = g.blocchi.map(b => b.ex.map(e => ({ e, load: e.load }))), C = l === "casa" ? X.matrice(bl) : null;
  const n = `${l} ${g.id}`;
  const a1 = M.calcola(g, 999, D.PRIORITA, { cambio: C }), b1 = M.calcola(g, 999, D.PRIORITA, { cambio: C, ritmo: 1 });
  if (a1.secondi !== b1.secondi) P(`${n}: ritmo 1 diverso da nessun ritmo`);
  for (const rt of [1, 1.3, R0, 2.5]) {
    const pieno = M.calcola(g, 999, D.PRIORITA, { cambio: C, ritmo: rt });
    vicino(pieno.secondi, pieno.parti.r + rt * pieno.parti.a, 1, `${n} ×${rt}: secondi = recuperi + ritmo × resto`);
    const somma = pieno.riscaldamento + pieno.blocchi.reduce((s, b) => s + b.tempo, 0);
    vicino(somma, pieno.secondi, 1, `${n} ×${rt}: riscaldamento + blocchi`);
    let prev = -1;
    for (let min = 15; min <= pieno.pieno; min += 1) {
      casi++;
      const R = M.calcola(g, min, D.PRIORITA, { cambio: C, ritmo: rt, misura: D.PRIORITA });
      if (R.secondi > min * 60 + 1) P(`${n} ×${rt} ${min}′: dura ${(R.secondi / 60).toFixed(1)}′`);
      // a BASE_MIN entrano per forza gli esercizi principali: lì lo stimolo può scendere, ma al massimo di BASE_COSTO
      const tol = min === M.costanti.BASE_MIN ? M.costanti.BASE_COSTO + 0.01 : 0.005;
      if (R.stimolo < prev - tol) P(`${n} ×${rt} ${min}′: lo stimolo scende dando più tempo`);
      // da BASE_MIN in su, al ritmo di partenza, gli esercizi principali ci sono sempre (almeno 2 serie)
      // (base 2, «se ci sta»: sempre almeno col ritmo misurato di Francesco, ~1,4 a dicembre 2026)
      if (l === "casa" && (rt === R0 || rt === 1.3) && min >= M.costanti.BASE_MIN) R.blocchi.forEach(b => b.ex.forEach(x => {
        if ((x.e.base === true || (x.e.base === 2 && rt <= 1.4)) && !x.myo && x.n < Math.min(2, x.e.n)) P(`${n} ×${rt} ${min}′: ${x.e.name} tolto (${x.n} serie)`);
      }));
      prev = R.stimolo;
      if (rt > 1) {
        const piano = M.calcola(g, min, D.PRIORITA, { cambio: C, ritmo: 1, misura: D.PRIORITA });
        if (R.stimolo > piano.stimolo + 0.005) P(`${n} ${min}′: più lento ma più stimolo (${R.stimolo} > ${piano.stimolo})`);
      }
      // ogni esercizio: almeno 2 serie, myo, o niente (anche col ritmo)
      R.blocchi.forEach(b => b.ex.forEach(x => { if (!x.myo && x.n === 1 && x.e.n >= 2) P(`${n} ×${rt} ${min}′: ${x.e.name} a 1 serie`); }));
    }
  }
}

/* ---------- 4. dalla seduta vera al ritmo: si ritrova il ritmo con cui è stata fatta ---------- */
// Si simula una seduta seguendo l'ordine vero delle serie (sequenza.js): ogni serie dura quanto dice il modello
// moltiplicato per il ritmo «vero», i recuperi quanto il timer. Il ritmo misurato deve tornare quello vero.
for (const g of D.SCHEDA.luoghi.casa.giorni) {
  const bl = g.blocchi.map(b => b.ex.map(e => ({ e, load: e.load }))), C = X.matrice(bl);
  for (const min of [15, 30, 45, 999]) for (const vero of [1.1, 1.7, 2.3]) {
    casi++;
    const R = M.calcola(g, min, D.PRIORITA, { cambio: C, ritmo: R0, misura: D.PRIORITA });
    const q = S.coda(R), p = R.parti;
    // distribuisco il tempo «non recupero» dopo la prima serie in parti uguali tra le serie, più i recuperi
    const resto = (p.a - p.pre) * vero, passo = resto / Math.max(1, q.length - 1);
    const ex = {}; let t = t0;
    const pausa = (i) => { const r = S.riposo(R, q, i, v => q.indexOf(v) <= i); return r ? r.sec : 0; };
    q.forEach((v, i) => {
      if (i > 0) t += passo * 1000 + pausa(i - 1) * 1000;
      const k = `k${v.bi}_${v.ei}`; ex[k] = ex[k] || { done: [], t: [] };
      ex[k].done[v.j] = true; ex[k].t[v.j] = t;
    });
    const s = { ex };
    const recSim = q.reduce((sum, v, i) => sum + (i < q.length - 1 ? pausa(i) : 0), 0);
    if (Math.abs(recSim - p.r) > 1) P(`casa ${g.id} ${min}′: i recuperi della sequenza (${recSim} s) non sono quelli del motore (${p.r} s)`);
    const x = T.rapporto(s, p);
    if (x == null) { if (q.length >= 4 && p.a - p.pre >= 120) P(`casa ${g.id} ${min}′: nessuna misura`); continue; }
    vicino(x, vero, 0.02, `casa ${g.id} ${min}′ ritmo vero ${vero}`);
  }
}

console.log(problemi ? `\n${problemi} problemi (${casi} casi)` : `Nessun problema (${casi} casi)`);
