/* Motore "Tempo Smart" — ricalcola un allenamento per farlo stare in un tempo dato,
 * perdendo il meno stimolo possibile. Spiegazione completa: docs/APP_SMART.md
 *
 * Idea in tre righe:
 *  1. ogni scelta (togliere una serie, accorciare un recupero, passare ai myo-reps...) fa
 *     risparmiare secondi e costa un po' di stimolo;
 *  2. lo stimolo per muscolo ha rendimenti decrescenti (le prime serie valgono di piu'), pesato
 *     per la priorita' del muscolo;
 *  3. si applicano i tagli piu' "convenienti" finche' non si sta nel tempo, poi si rimette
 *     dentro quello che ci sta ancora.
 */
(function (root) {
  "use strict";

  /* ---------- modello del tempo (secondi) ---------- */
  var RT = { bil: 4, man: 3.5, iso: 3, corpo: 3, core: 2.5 };     // durata di una ripetizione
  /* Dal 30/11/2026 (v28) i tempi «morti» sono più realistici: Francesco ha misurato che le sedute stimate 50′ gli
     durano 90′ e quelle da 15′ 20–30′. I dischi da montare e smontare tra un blocco e l'altro li conta dischi.js
     (opz.cambio, secondi per ogni coppia di blocchi), qui resta solo prendere l'attrezzo e mettersi in posizione. */
  var SETUP = { bil: 30, man: 15, iso: 10, corpo: 10, core: 10 };  // prendere l'attrezzo, sistemare il posto
  var TRANS = 20;      // passaggio da un esercizio all'altro della superserie
  // per ogni serie: mettersi in posizione (Zercher e Floor Press partono da terra, niente rack), segnare le
  // ripetizioni nell'app, bere, respirare
  var FRIZIONE = { bil: 30, man: 25, iso: 15, corpo: 15, core: 10 };
  var CAMBIO = 30;     // spostarsi al blocco successivo
  /* Ritmo personale (opz.ritmo, dal 30/11/2026): moltiplica tutto il tempo che NON è recupero (lavoro, dischi,
     mettersi in posizione, riscaldamento). I recuperi no: li scandisce il timer dell'app. L'app lo misura dalle
     sedute vere (ora di ogni serie segnata) e, finché non ne ha, parte da RITMO0, tarato sui tempi che Francesco
     ha riferito il 30/11/2026. */
  var RITMO0 = 1.7;
  var RISC_PIENO = 180, RISC_BREVE = 90;
  var MYO_MINI = 3;    // mini-serie dopo quella di attivazione
  var MYO_PAUSA = 15;  // respiri tra le mini-serie
  /* Minimo 2 serie per esercizio (dal 23/11/2026): un esercizio o si fa con almeno 2 serie (o in myo-reps) o si toglie.
     Secondo il modello, 1 serie di tanti esercizi e 2 serie di meno esercizi valgono quasi uguale (0–4 punti di stimolo;
     Krieger 2010: 1 serie ≈ 70% di 2–3). Le cose che il modello non conta stanno tutte dalla parte delle 2 serie:
     ogni esercizio nuovo chiede riscaldamento specifico e di trovare carico ed equilibrio (Iversen 2021), una
     «superserie» da un giro solo diventa un circuito senza recuperi, e la doppia progressione si legge su più serie.
     Nessun programma di riferimento (skill hypertrophy-training: 92 prescrizioni) scende sotto 2 serie.
     Nella seconda parte, se di un esercizio resta una serie sola, quella si può fare. */
  var MIN_SERIE = 2;
  /* Esercizi principali (campo «base» in dati.js, dal 30/11/2026): Floor Press, Zercher, RDL, OHP, Bulgarian. Sono
     quelli dove si progredisce col carico: se spariscono ogni volta che la seduta è tagliata, il carico non sale più
     (a 45′ il Giorno A toglieva il Floor Press e teneva i push-up). Da BASE_MIN minuti in su non scendono sotto il
     minimo di serie; si taglia prima tutto il resto. Se non ci sta nemmeno così, vale il calcolo normale. */
  var BASE_MIN = 30;
  var BASE_COSTO = 0.05;   // ...purché tenerli non costi più di 5 punti di stimolo rispetto al calcolo libero

  /* ---------- modello dello stimolo ---------- */
  // Rendimenti decrescenti: g(x) = ln(1 + x/0.3), tarata su Krieger 2010
  // (1 serie ≈ 70% di 2–3 serie) e fermata a 11 serie per seduta (Remmert/Pelland 2025).
  var TETTO = 11;
  function g(x) { return Math.log(1 + Math.min(x, TETTO) / 0.3); }
  var MYO_EQ = 2.5;             // un myo-reps vale ~2,5 serie normali (studio Myo-Reps vs Straight-Sets, Univ. of Tampa: ≈ 3×12; stima prudente)
  var PENALITA_RECUPERO = 0.03; // −3% di efficacia per ogni −15 s di recupero (Singer 2024: effetto piccolo)
  var PENALITA_RISC = 0.004;    // piccola: il riscaldamento breve non toglie stimolo ma protegge meno

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function lavoro(e) {
    var t = e.hold ? e.hold : e.r * RT[e.k];
    return e.side ? t * 2 + 5 : t;
  }
  function mini(e) {
    var t = 5 * RT[e.k];
    return e.side ? t * 2 + 5 : t;
  }
  function tempoMyo(e) { return lavoro(e) * 1.1 + MYO_MINI * (mini(e) + MYO_PAUSA); }

  function recupero(b, sb) { return b.rest - 15 * sb.cut; }
  function recuperoMin(b, sb) {
    var pesante = b.ex.some(function (e, i) { return sb.ex[i].n > 0 && (e.k === "bil" || e.k === "man"); });
    return pesante ? 60 : 30;
  }

  // → { a: secondi che non sono recupero (a ritmo 1), r: secondi di recupero e pause myo }
  function partiBlocco(b, sb) {
    var att = [];
    b.ex.forEach(function (e, i) { if (sb.ex[i].n > 0) att.push({ e: e, s: sb.ex[i] }); });
    if (!att.length) return { a: 0, r: 0 };
    var t = CAMBIO + Math.max.apply(null, att.map(function (a) { return SETUP[a.e.k]; })), rp = 0;
    var dritti = att.filter(function (a) { return !a.s.myo; });
    var myo = att.filter(function (a) { return a.s.myo; });
    var giri = Math.max(myo.length ? 1 : 0, Math.max.apply(null, dritti.map(function (a) { return a.s.n; }).concat([0])));

    for (var r = 0; r < giri; r++) {
      var qui = dritti.filter(function (a) { return a.s.n > r; });
      if (r === 0) qui = qui.concat(myo);
      if (r === 0 && !dritti.length) {
        // tutto il blocco in myo: attivazioni in fila, poi mini-serie alternate
        t += qui.reduce(function (s, a) { return s + lavoro(a.e) * 1.1; }, 0) + TRANS * (qui.length - 1);
        t += MYO_MINI * qui.reduce(function (s, a) { return s + mini(a.e); }, 0); rp += MYO_MINI * MYO_PAUSA;
      } else {
        qui.forEach(function (a) {
          if (a.s.myo) { t += lavoro(a.e) * 1.1 + MYO_MINI * mini(a.e); rp += MYO_MINI * MYO_PAUSA; }
          else t += lavoro(a.e);
        });
        t += TRANS * (qui.length - 1);
      }
      t += qui.reduce(function (s, a) { return s + FRIZIONE[a.e.k]; }, 0);
      if (r < giri - 1) rp += recupero(b, sb);
    }
    return { a: t, r: rp };
  }
  function ritmo(g0) { return g0._ritmo || 1; }
  function tempoBlocco(b, sb, st, g0) { var p = partiBlocco(b, sb); return p.a * ritmo(g0 || {}) + p.r; }

  /* Il ramp-up va prima del PRIMO bilanciere rimasto nella seduta, qualunque blocco sia:
     se il blocco che lo aveva sparisce, il ramp-up passa al bilanciere successivo. */
  function bloccoRamp(g0, st) {
    for (var i = 0; i < g0.blocchi.length; i++) {
      var b = g0.blocchi[i], sb = st.blocchi[i];
      if (b.ex.some(function (e, j) { return e.k === "bil" && sb.ex[j].n > 0; })) return i;
    }
    return -1;
  }
  function tempoRamp(g0, st) {
    var i = bloccoRamp(g0, st);
    if (i < 0) return 0;
    var pieno = g0.blocchi[i].ramp || 120;
    return st.rampPieno ? pieno : pieno / 2;
  }

  /* Cambio dischi: g0._cambio[i][j] = secondi in più se il blocco j viene subito dopo il blocco i (tra quelli che
     restano nella seduta), perché i dischi del blocco i servono al blocco j e vanno smontati prima (dischi.js). */
  function attivo(sb) { return sb.ex.some(function (s) { return s.n > 0; }); }
  function cambiDischi(g0, st) {
    var out = g0.blocchi.map(function () { return 0; });
    if (!g0._cambio) return out;
    var prev = -1;
    st.blocchi.forEach(function (sb, i) {
      if (!attivo(sb)) return;
      if (prev >= 0) out[i] = (g0._cambio[prev] && g0._cambio[prev][i]) || 0;
      prev = i;
    });
    return out;
  }

  // → { a: non recupero (a ritmo 1), r: recuperi, pre: non recupero prima della fine della prima serie (a ritmo 1) }
  function parti(g0, st) {
    var a = (st.riscPieno ? RISC_PIENO : RISC_BREVE) + tempoRamp(g0, st) + cambiDischi(g0, st).reduce(function (s, x) { return s + x; }, 0);
    var r = 0, pre = (st.riscPieno ? RISC_PIENO : RISC_BREVE) + tempoRamp(g0, st), primo = true;
    g0.blocchi.forEach(function (b, i) {
      var p = partiBlocco(b, st.blocchi[i]); a += p.a; r += p.r;
      if (primo && p.a) {
        primo = false;
        var e = b.ex.filter(function (x, j) { return st.blocchi[i].ex[j].n > 0; })[0];
        pre += CAMBIO + SETUP[e.k] + lavoro(e) + FRIZIONE[e.k];
      }
    });
    return { a: a, r: r, pre: pre };
  }
  function tempoTotale(g0, st) { var p = parti(g0, st); return p.a * ritmo(g0) + p.r; }

  /* serie efficaci per muscolo (base = quelle gia' fatte nelle parti precedenti della seduta) */
  function volumi(g0, st, base) {
    var x = {};
    if (base) Object.keys(base).forEach(function (m) { x[m] = base[m]; });
    g0.blocchi.forEach(function (b, bi) {
      var sb = st.blocchi[bi], f = 1 - PENALITA_RECUPERO * sb.cut;
      b.ex.forEach(function (e, i) {
        var s = sb.ex[i];
        var eq = s.myo ? Math.min(MYO_EQ, e.n) : s.n;
        Object.keys(e.m).forEach(function (m) { x[m] = (x[m] || 0) + eq * e.m[m] * f; });
      });
    });
    return x;
  }

  function punteggio(g0, st, pieni, pri, base) {
    var x = volumi(g0, st, base), num = 0, den = 0;
    Object.keys(pieni).forEach(function (m) {
      var w = pri[m] || 0;
      num += w * g(x[m] || 0); den += w * g(pieni[m]);
    });
    var p = den ? num / den : 1;
    if (!st.riscPieno) p -= PENALITA_RISC;
    if (!st.rampPieno) p -= PENALITA_RISC;
    return p;
  }

  function zero(g0) {
    return { riscPieno: true, rampPieno: true, blocchi: g0.blocchi.map(function (b) { return { cut: 0, ex: b.ex.map(function () { return { n: 0, myo: false }; }) }; }) };
  }
  function statoPieno(g0) {
    return {
      riscPieno: true, rampPieno: true,
      blocchi: g0.blocchi.map(function (b) {
        return { cut: 0, ex: b.ex.map(function (e) { return { n: e.n, myo: false }; }) };
      })
    };
  }

  /* ---------- mosse possibili ---------- */
  // g0._base = 1: protetti gli esercizi con base 1 (true); 2: anche quelli con base 2 («se ci sta»)
  function protetto(g0, e) { return !!g0._base && !!e.base && (e.base === true ? 1 : e.base) <= g0._base; }
  function minimo(g0, e) { return g0._min2 === false ? 1 : Math.min(MIN_SERIE, e.n); }
  function mosseTaglio(g0, st) {
    var out = [];
    if (st.riscPieno) out.push(function (s) { s.riscPieno = false; });
    if (st.rampPieno && bloccoRamp(g0, st) >= 0) out.push(function (s) { s.rampPieno = false; });
    g0.blocchi.forEach(function (b, bi) {
      var sb = st.blocchi[bi];
      if (sb.cut < 3 && recupero(b, sb) - 15 >= recuperoMin(b, sb))
        out.push(function (s) { s.blocchi[bi].cut++; });
      var candMyo = b.ex.map(function (e, i) { return e.myo && sb.ex[i].n >= 2 && !sb.ex[i].myo ? i : -1; })
        .filter(function (i) { return i >= 0; });
      if (candMyo.length) out.push(function (s) { candMyo.forEach(function (i) { s.blocchi[bi].ex[i].myo = true; }); });
      b.ex.forEach(function (e, i) {
        var s0 = sb.ex[i];
        if (s0.myo) { if (!protetto(g0, e)) out.push(function (s) { s.blocchi[bi].ex[i] = { n: 0, myo: false }; }); }
        else if (s0.n > minimo(g0, e)) out.push(function (s) { s.blocchi[bi].ex[i].n--; });
        else if (s0.n > 0 && !protetto(g0, e)) out.push(function (s) { s.blocchi[bi].ex[i].n = 0; });       // sotto il minimo: via tutto
      });
    });
    return out;
  }

  function mosseAggiunta(g0, st) {
    var out = [];
    if (!st.riscPieno) out.push(function (s) { s.riscPieno = true; });
    if (!st.rampPieno) out.push(function (s) { s.rampPieno = true; });
    g0.blocchi.forEach(function (b, bi) {
      var sb = st.blocchi[bi];
      if (sb.cut > 0) out.push(function (s) { s.blocchi[bi].cut--; });
      b.ex.forEach(function (e, i) {
        var s0 = sb.ex[i];
        if (s0.myo) out.push(function (s) { s.blocchi[bi].ex[i] = { n: e.n, myo: false }; });
        else if (s0.n < e.n) out.push(function (s) { var x = s.blocchi[bi].ex[i]; x.n = x.n === 0 ? minimo(g0, e) : x.n + 1; });
      });
    });
    return out;
  }

  /* ---------- ottimizzazione ---------- */
  function ottimizza(g0, budget, pri, pieni, base, st0) {
    var st = st0 || statoPieno(g0);
    var T = tempoTotale(g0, st), P = punteggio(g0, st, pieni, pri, base);

    // 1) taglia: la mossa con piu' secondi risparmiati per punto di stimolo perso
    while (T > budget) {
      var best = null;
      mosseTaglio(g0, st).forEach(function (mv) {
        var s2 = clone(st); mv(s2);
        var t2 = tempoTotale(g0, s2), p2 = punteggio(g0, s2, pieni, pri, base);
        var risp = T - t2; if (risp <= 0) return;
        var r = risp / (Math.max(P - p2, 0) + 1e-4);
        if (!best || r > best.r) best = { r: r, s: s2, t: t2, p: p2 };
      });
      if (!best) break;
      st = best.s; T = best.t; P = best.p;
    }
    // 2) riempi: rimetti quello che ci sta ancora, il piu' utile per secondo
    for (;;) {
      var bestA = null;
      mosseAggiunta(g0, st).forEach(function (mv) {
        var s2 = clone(st); mv(s2);
        var t2 = tempoTotale(g0, s2), p2 = punteggio(g0, s2, pieni, pri, base);
        if (t2 > budget || p2 <= P) return;
        var r = (p2 - P) / (Math.max(t2 - T, 0) + 1);
        if (!bestA || r > bestA.r) bestA = { r: r, s: s2, t: t2, p: p2 };
      });
      if (!bestA) break;
      st = bestA.s; T = bestA.t; P = bestA.p;
    }
    return { st: st, T: T, P: P, pieni: pieni };
  }

  /* Ritocco dopo il calcolo «goloso»: prova a togliere una cosa e a riempire di nuovo il tempo; se lo stimolo sale,
     tiene il cambio. Serve coi principali bloccati, dove il taglio da solo a volte sceglie una strada peggiore
     (più minuti, meno stimolo). Al massimo 3 giri. */
  function migliora(g0, budget, pri, pieni, base, o) {
    for (var giro = 0; giro < 3; giro++) {
      var meglio = null;
      mosseTaglio(g0, o.st).forEach(function (mv) {
        var s2 = clone(o.st); mv(s2);
        var o2 = ottimizza(g0, budget, pri, pieni, base, s2);
        if (o2.T <= budget && o2.P > (meglio || o).P + 1e-6) meglio = o2;
      });
      if (!meglio) break;
      o = meglio;
    }
    return o;
  }

  /* Esercizi principali protetti (BASE_MIN). sceltaBase(m): il piano per m minuti coi principali (tre partenze e un
     ritocco: il taglio «goloso», coi principali bloccati, a volte sbaglia strada), oppure il calcolo libero se tenerli
     costa più di BASE_COSTO. pianoBase(m): il migliore tra sceltaBase(m) e pianoBase(m − 1), che ci sta comunque:
     così da BASE_MIN in su un minuto in più non toglie mai stimolo. I risultati restano in memoria per giorno e opzioni
     (lo slider ricalcola spesso). */
  var CACHE = typeof WeakMap !== "undefined" ? new WeakMap() : null;
  function sceltaBase(g0, m, pri, pieni, base) {
    var libero = ottimizza(g0, m * 60, pri, pieni, base);
    // prima con tutti i protetti; se non ci stanno (o costano troppo), solo i principali col carico (base 1)
    var livelli = g0.blocchi.some(function (b) { return b.ex.some(function (e) { return e.base === 2; }); }) ? [2, 1] : [1];
    for (var li = 0; li < livelli.length; li++) {
      var gb = Object.assign({}, g0); gb._base = livelli[li];
      var conBase = function (st) {
        var s2 = clone(st);
        gb.blocchi.forEach(function (b, bi) { b.ex.forEach(function (e, ei) { var x = s2.blocchi[bi].ex[ei]; if (protetto(gb, e) && e.n > 0 && !x.myo && x.n < minimo(gb, e)) x.n = minimo(gb, e); }); });
        return s2;
      };
      var c = [ottimizza(gb, m * 60, pri, pieni, base), ottimizza(gb, m * 60, pri, pieni, base, conBase(zero(gb))),
        ottimizza(gb, m * 60, pri, pieni, base, conBase(libero.st))]
        .filter(function (x) { return x.T <= m * 60; })
        .sort(function (a, b) { return b.P - a.P; });
      var o = c[0] ? migliora(gb, m * 60, pri, pieni, base, c[0]) : null;
      if (o && o.P >= libero.P - BASE_COSTO) return o;     // se no: seduta troppo corta per il tuo ritmo
    }
    return libero;
  }
  function pianoBase(gKey, g0, m, pri, pieni, base, opz) {
    var k = JSON.stringify([m, pri, opz && opz.cambio, opz && opz.ritmo, opz && opz.min2, opz && opz.fatto]);
    var mem = null;
    if (CACHE) { mem = CACHE.get(gKey); if (!mem) { mem = {}; CACHE.set(gKey, mem); } if (mem[k]) return clone(mem[k]); }
    var o = sceltaBase(g0, m, pri, pieni, base);
    if (m > BASE_MIN) { var prima = pianoBase(gKey, g0, m - 1, pri, pieni, base, opz); if (prima.P > o.P + 1e-9) o = prima; }
    if (mem) mem[k] = clone(o);
    return o;
  }

  /* ---------- risultato leggibile ---------- */
  // Per eccesso, sempre: cosi' la durata piena arrotondata (es. 56,2 → 57) contiene davvero tutta
  // la seduta, e lo slider al massimo non taglia nulla.
  function fmtMin(sec) { return Math.ceil(sec / 60 - 1e-9); }

  /* Seconda parte: opz.fatto[bi][ei] = serie efficaci gia' fatte (myo: S 1 + 0,5 per mini). Si toglie dal giorno
     * quello che e' fatto e si ottimizza solo il resto; lo stimolo e le percentuali per muscolo sono della seduta
     * intera (parti precedenti + questa), misurate sul giorno completo. */
  function resto(e, f) {
    if (!f) return e.n;
    // un myo completo (2,5) chiude un esercizio da 3 serie; mezza serie avanzata non vale un'altra serie
    return Math.max(0, Math.floor(e.n - f + 0.4 + 1e-9));
  }
  function togliFatto(g0, fatto) {
    var g1 = clone(g0), base = {};
    g1.blocchi.forEach(function (b, bi) {
      b.ex.forEach(function (e, ei) {
        var f = (fatto[bi] && fatto[bi][ei]) || 0;
        if (f > 0) {
          var eq = Math.min(f, e.n);
          Object.keys(e.m).forEach(function (m) { base[m] = (base[m] || 0) + eq * e.m[m]; });
        }
        e.nPiano = e.n; e.n = resto(e, f); e.fatto = f;
      });
    });
    return { g: g1, base: base };
  }

  function calcola(g0, budgetMin, pri, opz) {
    var g00 = g0, pieni = volumi(g0, statoPieno(g0)), base = null;
    if (opz && (opz.cambio || opz.min2 === false || opz.ritmo)) {
      g0 = Object.assign({}, g0); g0._cambio = opz.cambio; if (opz.min2 === false) g0._min2 = false;
      if (opz.ritmo) g0._ritmo = opz.ritmo;
    }
    if (opz && opz.fatto) { var tf = togliFatto(g0, opz.fatto); g0 = tf.g; base = tf.base; }
    var pieno = statoPieno(g0);
    var tPieno = tempoTotale(g0, pieno);
    var o = budgetMin >= BASE_MIN && !(opz && opz.base === false) && budgetMin * 60 < tPieno ?
      pianoBase(g00, g0, Math.floor(budgetMin), pri, pieni, base, opz) : ottimizza(g0, budgetMin * 60, pri, pieni, base);
    o.pieni = pieni;
    var mis = (opz && opz.misura) || pri;
    var st = o.st, x = volumi(g0, st, base);
    // un recupero accorciato su un blocco eliminato non conta nulla: non va mostrato
    st.blocchi.forEach(function (sb) { if (!sb.ex.some(function (s) { return s.n > 0; })) sb.cut = 0; });

    var muscoli = Object.keys(o.pieni).filter(function (m) { return (pri[m] || 0) > 0; })
      .sort(function (a, b) { return (mis[b] || 0) - (mis[a] || 0); })
      .map(function (m) {
        return { id: m, peso: mis[m] || 0, pesoOggi: pri[m], pieno: o.pieni[m], ora: x[m] || 0, pct: g(x[m] || 0) / g(o.pieni[m]) };
      });

    var modifiche = [];
    if (!st.riscPieno) modifiche.push({ t: "Riscaldamento lampo", d: "1:30 invece di 3:00 — solo mobilità specifica." });
    if (!st.rampPieno && bloccoRamp(g0, st) >= 0) modifiche.push({ t: "Ramp-up ridotto", d: "una sola serie leggera prima del bilanciere." });
    var iRamp = bloccoRamp(g0, st), cd = cambiDischi(g0, st), prec = -1;
    var blocchi = g0.blocchi.map(function (b, bi) {
      var sb = st.blocchi[bi];
      if (sb.cut) {
        var nomi = b.ex.filter(function (e, i) { return sb.ex[i].n > 0; }).map(function (e) { return e.name; }).join(" + ");
        modifiche.push({ t: "Recupero più corto: " + b.rest + " → " + recupero(b, sb) + " s", d: nomi });
      }
      var ex = b.ex.map(function (e, i) {
        var s = sb.ex[i], stato = "uguale";
        if (base && e.n === 0) stato = "fatto";
        else if (s.myo) { stato = "myo"; modifiche.push({ t: e.name + ": myo-reps", d: "1 serie di attivazione + " + MYO_MINI + " mini-serie da 3–5." }); }
        else if (s.n === 0) { stato = "via"; modifiche.push({ t: e.name + ": saltato", d: "" }); }
        else if (s.n < e.n) { stato = "meno"; modifiche.push({ t: e.name + ": " + e.n + " → " + s.n + " serie", d: "" }); }
        return { e: e, n: s.n, myo: s.myo, stato: stato };
      });
      var ramp = bi === iRamp ? tempoRamp(g0, st) : 0;
      var tb = tempoBlocco(b, sb, st, g0), rt = ritmo(g0);
      // scarico: secondi per i dischi prima del blocco (smontare + ricaricare); prec: il blocco fatto subito prima
      var out = { rest: recupero(b, sb), restPieno: b.rest, ex: ex, tempo: tb ? tb + (ramp + cd[bi]) * rt : 0, ramp: ramp,
        scarico: tb ? cd[bi] * rt : 0, prec: tb ? prec : -1 };
      if (tb) prec = bi;
      return out;
    });

    return {
      minuti: fmtMin(o.T), secondi: o.T, pieno: fmtMin(tPieno),
      // lo stimolo mostrato si misura sempre con le priorità normali (opz.misura), anche quando il calcolo ha alzato
      // quelle dei muscoli in ritardo: così i numeri restano confrontabili da una seduta all'altra
      stimolo: Math.max(0, Math.min(1, punteggio(g0, st, pieni, mis, base))),
      prima: base ? Math.max(0, Math.min(1, punteggio(g0, zero(g0), pieni, mis, base))) : null,
      muscoli: muscoli, modifiche: modifiche, blocchi: blocchi,
      riscaldamento: (st.riscPieno ? RISC_PIENO : RISC_BREVE) * ritmo(g0),
      // per tarare il ritmo sulle sedute vere (ritmo.js): i pezzi del tempo a ritmo 1
      ritmo: ritmo(g0), parti: parti(g0, st)
    };
  }

  // i pezzi del tempo di un piano già deciso (stato come in ottimizza), coi dischi di opz.cambio: per i controlli
  function tempoPiano(g0, st, opz) {
    if (opz && opz.cambio) { g0 = Object.assign({}, g0); g0._cambio = opz.cambio; }
    return parti(g0, st);
  }
  var API = { calcola: calcola, g: g, tempoPiano: tempoPiano, costanti: { BASE_MIN: BASE_MIN, BASE_COSTO: BASE_COSTO, MYO_EQ: MYO_EQ, MYO_MINI: MYO_MINI, TETTO: TETTO, MIN_SERIE: MIN_SERIE, RITMO0: RITMO0 } };
  if (typeof module !== "undefined") module.exports = API; else root.TempoSmart = API;
})(this);
