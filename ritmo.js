/* Scheda Smart — il tuo ritmo: quanto ci metti davvero rispetto al modello del tempo (motore.js).
 * Funzioni pure (niente pagina): node app/prototipo/test/ritmo.js
 *
 * Perché (30/11/2026): Francesco ha misurato che le sedute stimate 50′ gli durano più di 90′ e quelle da 15′ tra 20 e
 * 30′. Il motore ora stima i tempi morti meglio (dischi, mettersi in posizione, segnare le ripetizioni), ma ognuno ha
 * il suo passo. Da v28 l'app salva l'ora di ogni serie segnata (campo «t» accanto a «done»); qui si confronta il
 * tempo vero tra la prima e l'ultima serie con quello che il motore aveva previsto per lo stesso tratto.
 *
 * Il ritmo moltiplica solo il tempo che non è recupero (i recuperi li scandisce il timer):
 *     durata vera ≈ recuperi + ritmo × resto      →      ritmo = (durata vera − recuperi) / resto
 * Il resto si conta dalla fine della prima serie (prima l'app non ha un'ora: riscaldamento, primo carico).
 */
(function (root) {
  "use strict";
  var MIN_SERIE = 4;        // servono almeno 4 serie segnate per misurare qualcosa
  var PAUSA = 15 * 60e3;    // un buco di più di 15′ tra due serie: seduta interrotta, non si usa
  var ULTIME = 6;           // il ritmo è la mediana delle ultime 6 sedute misurate
  var MIN_R = 1, MAX_R = 2.5;

  // le ore delle serie segnate di una seduta, in ordine
  function ore(s) {
    var out = [];
    Object.keys((s && s.ex) || {}).forEach(function (k) {
      var r = s.ex[k], t = (r && r.t) || [], d = (r && r.done) || [];
      t.forEach(function (x, j) { if (x && d[j]) out.push(x); });
    });
    return out.sort(function (a, b) { return a - b; });
  }
  // → secondi tra la prima e l'ultima serie, oppure null (poche serie, seduta interrotta)
  function durata(s) {
    var t = ore(s);
    if (t.length < MIN_SERIE) return null;
    for (var i = 1; i < t.length; i++) if (t[i] - t[i - 1] > PAUSA) return null;
    return (t[t.length - 1] - t[0]) / 1000;
  }
  /* Il rapporto di una seduta finita. parti = R.parti del motore per il piano di quella seduta ({ a, r, pre }, a ritmo 1).
     → numero (il ritmo di quella seduta) oppure null */
  function rapporto(s, parti) {
    var d = durata(s); if (d == null || !parti) return null;
    var resto = parti.a - parti.pre;
    if (resto < 120) return null;
    var x = (d - parti.r) / resto;
    if (!(x > 0.5 && x < 4)) return null;       // valori assurdi: timer lasciato andare, serie segnate dopo
    return x;
  }
  function mediana(v) {
    var a = v.slice().sort(function (x, y) { return x - y; }), n = a.length;
    return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
  }
  /* misure: rapporti delle sedute, dalla più recente. r0: il ritmo di partenza.
     Con meno di 3 misure conta anche quello di partenza (una seduta strana non sposta tutto).
     → { ritmo, n (sedute misurate), stima (true se non c'è ancora nessuna misura) } */
  function combina(misure, r0) {
    var m = misure.filter(function (x) { return x != null; }).slice(0, ULTIME);
    if (!m.length) return { ritmo: r0, n: 0, stima: true };
    var v = m.length < 3 ? m.concat([r0]) : m;
    var r = Math.max(MIN_R, Math.min(MAX_R, mediana(v)));
    return { ritmo: Math.round(r * 100) / 100, n: m.length, stima: false };
  }

  var API = { ore: ore, durata: durata, rapporto: rapporto, combina: combina, mediana: mediana,
    costanti: { MIN_SERIE: MIN_SERIE, PAUSA: PAUSA, ULTIME: ULTIME, MIN_R: MIN_R, MAX_R: MAX_R } };
  if (typeof module !== "undefined") module.exports = API; else root.Ritmo = API;
})(this);
