// PVG-Prüfung – Rechenkern. Läuft im Browser und in Node (Tests). Keine Abhängigkeiten.
// Beträge in Cent (ganze Zahlen), Einzelpreise in 1/10000 €.

export const VERSION = "1.0.0";

// ---------------------------------------------------------------- Hilfen
const roundHalfUp = (x) => Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
export function cents(s) {            // "1.234,56 €" -> 123456
  const t = s.replace(/[€\s]/g, "").replace(/\./g, "");
  const [a, b = ""] = t.split(",");
  const neg = a.startsWith("-");
  const v = Math.abs(parseInt(a, 10)) * 100 + parseInt((b + "00").slice(0, 2), 10);
  return neg ? -v : v;
}
export function ep4(s) {              // "5,2105 €" -> 52105
  const t = s.replace(/[€\s]/g, "").replace(/\./g, "");
  const [a, b = ""] = t.split(",");
  return parseInt(a, 10) * 10000 + parseInt((b + "0000").slice(0, 4), 10);
}
export const euro = (c) => (c < 0 ? "−" : "") + (Math.abs(c) / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".") + " €";
export const lineCents = (ep, qty) => roundHalfUp((ep * qty) / 100);
export const bruttoCents = (netto, satz) => roundHalfUp((netto * (100 + satz)) / 100);
export function parseDate(s) { const [d, m, y] = s.split("."); return new Date(Date.UTC(+y, +m - 1, +d)); }
export const fmtDate = (dt) => dt.toISOString().slice(0, 10).split("-").reverse().join(".");
const dayDiff = (a, b) => Math.round((a - b) / 86400000);

// ---------------------------------------------------------------- PDF -> Textelemente
// items: [{p: Seite, x, y, s: Text, f: Schriftgröße}]
export async function itemsFromPdf(pdfjs, data) {
  const doc = await pdfjs.getDocument({ data }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    for (const it of tc.items) {
      const s = (it.str || "").trim();
      if (s) out.push({ p, x: it.transform[4], y: it.transform[5], s, f: Math.abs(it.transform[0]) });
    }
  }
  return out;
}

function rows(items, tol = 1.5) {     // gleiche Zeile = gleiche Seite und fast gleiche Höhe
  const sorted = [...items].sort((a, b) => a.p - b.p || b.y - a.y || a.x - b.x);
  const res = [];
  for (const it of sorted) {
    const r = res[res.length - 1];
    if (r && r.p === it.p && Math.abs(r.y - it.y) <= tol) r.items.push(it);
    else res.push({ p: it.p, y: it.y, items: [it] });
  }
  for (const r of res) { r.items.sort((a, b) => a.x - b.x); r.text = r.items.map((i) => i.s).join("  "); }
  return res;
}

// ---------------------------------------------------------------- Rechnung lesen
const RE_RATE = /^-?\d+,\d\d %$/;
const RE_PRICE = /^-?[\d.]+,\d{2,4} €$/;
const RE_QTY = /^-?\d+$/;
const RE_DATE = /^\d\d\.\d\d\.\d{4}$/;
const HEADER = new Set(["Objekt", "Ausgabe", "Bezeichnung", "EAN", "An-", "zahl", "Einzelpreis", "exkl. MwSt", "MwSt.",
  "MwSt. Ges.-Preis", "Ges.-Preis", "Datum", "Beleg bzw.", "Rechnung", "Paket"]);

export function parseInvoice(items) {
  const r = { rnr: "", datum: "", zeitraum: "", woche: "", kopf: { L: 0, R: 0, G: 0 }, netto: 0, mwst: 0, betrag: 0,
    betragArt: "", positionen: [], fehler: [], lieferscheine: {} };
  const head = rows(items.filter((i) => i.p === 1));
  const ht = head.map((r) => r.text);
  const find = (re) => { for (const t of ht) { const m = t.match(re); if (m) return m; } return null; };
  // Kopf: Werte stehen rechts neben den Beschriftungen, teils in eigener Zeile auf gleicher Höhe
  const label = (lab) => {
    const row = head.find((h) => h.items.some((i) => i.s === lab));
    if (!row) return "";
    const li = row.items.find((i) => i.s === lab);
    const right = row.items.filter((i) => i.x > li.x && !i.s.endsWith(":"));
    return right.length ? right[right.length - 1].s : "";
  };
  r.rnr = label("Rechnungsnummer:");
  r.datum = label("Rechnungsdatum:");
  r.zeitraum = label("Leistungszeitraum:");
  const wm = find(/Woche\s+(\d+)\/(\d{4})/);
  if (wm) r.woche = `${wm[2]}-${wm[1].padStart(2, "0")}`;
  for (const [k, lab] of [["L", "Lieferungen"], ["R", "Remissionen"], ["G", "Gutschriften/Belastungen"]]) {
    for (const h of head) {
      if (h.items[0].s !== lab) continue;
      const pr = h.items.filter((i) => RE_PRICE.test(i.s));
      if (pr.length >= 2) r.kopf[k] += cents(pr[pr.length - 1].s);
    }
  }
  const m1 = find(/^Gesamtsumme netto\s+(-?[\d.,]+ €)/);
  if (m1) r.netto = cents(m1[1]);
  for (const h of head) {
    if (/^MwSt\. \d+,\d\d %$/.test(h.items[0].s)) {
      const pr = h.items.filter((i) => RE_PRICE.test(i.s));
      if (pr.length) r.mwst += cents(pr[pr.length - 1].s);
    }
  }
  const m2 = find(/(Zahlbetrag|Gutschriftsbetrag)\s+(-?[\d.,]+ €)/);
  if (m2) { r.betrag = cents(m2[2]); r.betragArt = m2[1]; }
  if (!r.rnr || !m2 || !r.woche) r.fehler.push("Kopf der Rechnung nicht vollständig gelesen");

  // Anlage: Abschnitte und Datensätze
  const body = items.filter((i) => i.p >= 2).sort((a, b) => a.p - b.p || b.y - a.y || a.x - b.x);
  // 1) Abschnittsmarken und Lieferscheinköpfe in Lesereihenfolge
  const marks = [];
  for (const it of body) {
    if (["Lieferungen", "Remissionen", "Gutschriften/Belastungen"].includes(it.s) && it.f >= 9.5)
      marks.push({ ...it, sec: it.s[0] });
    else if (/^(Tagessummen|Paketsummen)$/.test(it.s)) marks.push({ ...it, sec: null });
    const m = it.s.match(/^(?:Lieferschein|Nachlieferung\w*) #(\d+) vom (\d\d\.\d\d\.\d{4})/);
    if (m) { marks.push({ ...it, sec: "L", ls: m[1], lsDatum: m[2] }); r.lieferscheine[m[1]] = m[2]; }
  }
  const before = (a, b) => a.p < b.p || (a.p === b.p && a.y > b.y + 0.3);
  const stateAt = (it) => {
    let sec = null, ls = null, lsDatum = null;
    for (const m of marks) {
      if (!before(m, it)) break;
      sec = m.sec;
      if (m.ls) { ls = m.ls; lsDatum = m.lsDatum; }
      if (m.sec !== "L") { ls = null; lsDatum = null; }
    }
    return { sec, ls, lsDatum };
  };
  // 2) Betragszeilen (Zeile mit MwSt-Satz, nicht Summenzeile)
  const bodyRows = rows(body, 0.6);
  const amountRows = bodyRows.filter((row) => row.items.some((i) => RE_RATE.test(i.s)) &&
    !row.items.some((i) => /Summen je MwSt|Gesamtsumme|^\d\d\.\d\d\.\d{4}$/.test(i.s) && i.x < 60 && !row.items.some((j) => RE_QTY.test(j.s) && j.x > 380)) &&
    !row.text.includes("Summen je MwSt") && !row.text.startsWith("Gesamtsumme"));
  // 3) Jedes Textelement der nächstgelegenen Betragszeile zuordnen (±11 pt)
  const bands = new Map(amountRows.map((a) => [a, []]));
  for (const it of body) {
    let best = null, bd = 11.01;
    for (const a of amountRows) {
      if (a.p !== it.p) continue;
      const dd = Math.abs(a.y - it.y);
      if (dd < bd) { bd = dd; best = a; }
    }
    if (best && !HEADER.has(it.s)) bands.get(best).push(it);
  }
  for (const a of amountRows) {
    const st = stateAt(a.items[0]);
    if (!st.sec) continue;
    const band = bands.get(a);
    const on = band.filter((i) => Math.abs(i.y - a.y) <= 0.6).sort((x, y) => x.x - y.x);
    const rateI = on.findIndex((i) => RE_RATE.test(i.s));
    const prices = on.filter((i) => RE_PRICE.test(i.s));
    const qtyIt = [...on.slice(0, rateI)].reverse().find((i) => RE_QTY.test(i.s) && i.x > 330);
    if (prices.length < 2 || !qtyIt) { r.fehler.push(`Zeile auf Seite ${a.p} nicht lesbar: ${a.text}`); continue; }
    const objIt = band.find((i) => /^\d{5}$/.test(i.s) && i.y >= a.y - 0.6);
    const issIt = objIt && band.find((i) => /^\d{4}$/.test(i.s) && i.y < a.y - 0.6 && Math.abs(i.x - objIt.x) < 2);
    const texts = band.filter((i) => objIt && i.x > objIt.x + 20 && i.x < 330 && !RE_DATE.test(i.s) && !/^\d+( \d+)?$/.test(i.s))
      .sort((x, y) => y.y - x.y);
    const pos = {
      art: st.sec, obj: objIt ? objIt.s : "", ausgabe: issIt ? issIt.s : "", name: "", menge: parseInt(qtyIt.s, 10),
      ep: ep4(prices[0].s), summe: cents(prices[prices.length - 1].s), satz: parseInt(on[rateI].s, 10),
      datum: "", beleg: "", typ: "",
    };
    if (st.sec === "L") {
      pos.name = texts.length ? texts[0].s : "";
      pos.datum = st.lsDatum || ""; pos.beleg = st.ls || "";
    } else if (st.sec === "R") {
      pos.name = texts.length ? texts[0].s : "";
      const d = on.find((i) => RE_DATE.test(i.s)); pos.datum = d ? d.s : "";
      const pk = on.find((i) => /^\d{3,6}$/.test(i.s) && i.x > 250 && i.x < (d ? d.x : 999)); pos.beleg = pk ? pk.s : "";
    } else {
      const d = on.find((i) => RE_DATE.test(i.s) && i.x < 90); pos.datum = d ? d.s : "";
      const bl = on.find((i) => /^\d{4}$|^\d{10}$/.test(i.s) && i.x > 80 && i.x < (objIt ? objIt.x - 5 : 140)); pos.beleg = bl ? bl.s : "";
      pos.name = texts.length ? texts[0].s : "";
      pos.typ = texts.slice(1).map((i) => i.s).join(" ");
    }
    if (!pos.obj || !pos.ausgabe) r.fehler.push(`Objekt/Ausgabe fehlt: ${a.text}`);
    if (!pos.datum) r.fehler.push(`Datum fehlt: ${pos.obj} ${pos.name}`);
    r.positionen.push(pos);
  }
  pruefen(r);
  return r;
}

function pruefen(r) {
  const sum = (art) => r.positionen.filter((p) => p.art === art).reduce((s, p) => s + p.summe, 0);
  for (const a of "LRG") if (sum(a) !== r.kopf[a]) r.fehler.push(`Summe ${a}: Positionen ${euro(sum(a))} ≠ Kopf ${euro(r.kopf[a])}`);
  if (r.kopf.L + r.kopf.R + r.kopf.G !== r.netto) r.fehler.push("Netto ≠ Lieferungen + Remissionen + Gutschriften");
  if (r.netto + r.mwst !== r.betrag) r.fehler.push("Netto + MwSt ≠ Zahl-/Gutschriftsbetrag");
  const bySatz = {};
  for (const p of r.positionen) bySatz[p.satz] = (bySatz[p.satz] || 0) + p.summe;
  const soll = Object.entries(bySatz).reduce((s, [satz, b]) => s + roundHalfUp((b * +satz) / 100), 0);
  if (Math.abs(soll - r.mwst) > 1) r.fehler.push(`MwSt laut Rechnung ${euro(r.mwst)}, nachgerechnet ${euro(soll)}`);
  for (const p of r.positionen)
    if (Math.abs(lineCents(p.ep, p.menge) - p.summe) > 1) r.fehler.push(`Zeile ${p.obj}/${p.ausgabe}: Menge × Preis ≠ Gesamt`);
  if (!r.positionen.length && (r.kopf.L || r.kopf.R || r.kopf.G)) r.fehler.push("Keine Positionen gelesen");
}

// ---------------------------------------------------------------- Konten
const DAILY = /BILD|GA\.Sieg|EXPRESS|Express am|BamS/i;
export const istTageszeitung = (obj, name) => /^47\d{3}$/.test(obj) || DAILY.test(name || "");

export function konten(rechnungen) {
  const K = new Map();
  for (const r of rechnungen) {
    if (r.fehler && r.fehler.length) continue;
    for (const p of r.positionen) {
      const key = p.obj + "/" + p.ausgabe;
      if (!K.has(key)) K.set(key, { key, obj: p.obj, ausgabe: p.ausgabe, name: "", ep: 0, satz: 7, geliefert: 0, lieferungen: [], gutschriften: [], unklar: [] });
      const k = K.get(key);
      if (p.name && (!k.name || p.art === "L")) k.name = p.name;
      if (p.art === "L") {
        k.geliefert += p.menge; k.ep = p.ep; k.satz = p.satz;
        k.lieferungen.push({ datum: p.datum, menge: p.menge, beleg: p.beleg });
      } else if (p.art === "R") {
        k.gutschriften.push({ datum: p.datum, menge: -p.menge, beleg: p.beleg, art: "Remission" });
        if (!k.ep) k.ep = p.ep;
      } else {
        const t = (p.typ || "").toLowerCase();
        if (t.includes("remission")) k.gutschriften.push({ datum: p.datum, menge: -p.menge, beleg: `${p.beleg} ${p.typ}`.trim(), art: "Korrektur" });
        else if (t.includes("liefer")) { k.geliefert += p.menge; k.lieferungen.push({ datum: p.datum, menge: p.menge, beleg: `${p.beleg} ${p.typ}`.trim() }); }
        else k.unklar.push(p);
        if (!k.ep) k.ep = p.ep;
      }
    }
  }
  for (const k of K.values()) {
    k.gutgeschrieben = k.gutschriften.reduce((s, g) => s + g.menge, 0);
    const ds = k.lieferungen.map((l) => parseDate(l.datum));
    k.ersteLieferung = ds.length ? new Date(Math.min(...ds)) : null;
  }
  return K;
}
const gutVor = (k, dt) => k.gutschriften.filter((g) => parseDate(g.datum) < dt).reduce((s, g) => s + g.menge, 0);

export function pakete(rechnungen) {
  const P = new Map();
  for (const r of rechnungen) if (!r.fehler.length) for (const p of r.positionen) if (p.art === "R") P.set(p.beleg, p.datum);
  return P;
}

// ---------------------------------------------------------------- Lieferscheine aus der Rechnung vorbelegen
// Je Lieferschein die Zeilen; bei Zeitschriften die aufgerufene Vorausgabe (letzte frühere Ausgabe desselben Objekts).
export function lieferscheinListe(rechnungen, woche) {
  const K = konten(rechnungen);
  const r = rechnungen.find((x) => x.woche === woche);
  if (!r) return [];
  const byLs = new Map();
  for (const p of r.positionen) {
    if (p.art !== "L") continue;
    if (!byLs.has(p.beleg)) byLs.set(p.beleg, { ls: p.beleg, datum: p.datum, zeilen: [] });
    let aufruf = null;
    if (!istTageszeitung(p.obj, p.name)) {
      const frueher = [...K.values()].filter((k) => k.obj === p.obj && k.ausgabe < p.ausgabe && k.geliefert > 0)
        .sort((a, b) => (a.ausgabe < b.ausgabe ? 1 : -1));
      aufruf = frueher.length ? frueher[0].ausgabe : null;
    }
    byLs.get(p.beleg).zeilen.push({ obj: p.obj, name: p.name, ausgabe: p.ausgabe, menge: p.menge, aufruf,
      tageszeitung: istTageszeitung(p.obj, p.name) });
  }
  return [...byLs.values()].sort((a, b) => parseDate(a.datum) - parseDate(b.datum) || (+a.ls - +b.ls));
}

// ---------------------------------------------------------------- Handschrift zuordnen
function norm(s) {
  const t = (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ");
  const stop = new Set(["nr", "magazin", "magaz", "heft", "die", "der", "das", "und"]);
  return t.split(/\s+/).filter((w) => w && !stop.has(w) && !/^\d+$/.test(w));
}
export function aehnlich(text, name) {
  const a = norm(text), b = norm(name);
  if (!a.length || !b.length) return 0;
  let hits = 0;
  for (const t of a) if (t.length >= 3 && b.some((u) => u.length >= 3 && (u.startsWith(t.slice(0, 4)) || t.startsWith(u.slice(0, 4))))) hits++;
  return hits / a.length;
}
// Kandidaten: Ausgabe vor dem LS-Datum geliefert, noch nicht voll gutgeschrieben, keine Tageszeitung.
export function kandidaten(K, text, ausgabe, lsDatum) {
  const dt = parseDate(lsDatum);
  const out = [];
  for (const k of K.values()) {
    if (istTageszeitung(k.obj, k.name)) continue;
    if (ausgabe && k.ausgabe !== ausgabe.padStart(4, "0")) continue;
    if (!k.ersteLieferung || k.ersteLieferung >= dt) continue;
    if (k.gutgeschrieben >= k.geliefert) continue;
    out.push({ k, score: aehnlich(text, k.name) });
  }
  out.sort((a, b) => b.score - a.score || a.k.name.localeCompare(b.k.name));
  const best = out[0];
  const eindeutig = best && best.score >= 0.5 && (out.length === 1 || best.score - out[1].score >= 0.25);
  return { liste: out.filter((c) => c.score > 0 || !text), eindeutig: !!eindeutig };
}

// ---------------------------------------------------------------- Abgleich
// eintraege: { [lsNr]: { datum, zeilen: { "obj/ausgabe": remi|null }, handschrift: [{text, key, remi}] } }
export function abgleichen(rechnungen, eintraege, opts = {}) {
  const ok = rechnungen.filter((r) => !r.fehler.length);
  const K = konten(ok), P = pakete(ok);
  const lsInRechnung = new Map();
  for (const r of ok) for (const p of r.positionen) if (p.art === "L") {
    if (!lsInRechnung.has(p.beleg)) lsInRechnung.set(p.beleg, []);
    lsInRechnung.get(p.beleg).push(p);
  }
  const E = [], fragen = [];
  for (const [ls, e] of Object.entries(eintraege || {})) {
    const pos = lsInRechnung.get(ls) || [];
    const datum = e.datum || (pos[0] && pos[0].datum);
    if (!datum) { fragen.push(`LS #${ls}: in keiner Rechnung gefunden`); continue; }
    for (const [lineKey, remi] of Object.entries(e.zeilen || {})) {
      if (remi === null || remi === undefined || remi === "") continue;
      // lineKey = gelieferte Ausgabe; Remi gilt der aufgerufenen Ausgabe, falls angegeben
      const ziel = (e.ziel && e.ziel[lineKey]) || lineKey;
      E.push({ key: ziel, menge: +remi, ls, datum, quelle: "Spalte" });
    }
    for (const h of e.handschrift || []) {
      if (!h.key) { fragen.push(`LS #${ls}: „${h.text}“ noch keinem Titel zugeordnet`); continue; }
      E.push({ key: h.key, menge: +h.remi, ls, datum, quelle: `Handschrift „${h.text}“` });
    }
  }
  // Lieferung weicht vom Lieferschein ab (weniger erhalten als berechnet)
  const lieferRekl = [];
  for (const [ls, e] of Object.entries(eintraege || {})) {
    for (const [key, n] of Object.entries(e.erhalten || {})) {
      const p = (lsInRechnung.get(ls) || []).find((x) => x.obj + "/" + x.ausgabe === key);
      if (!p || n === null || n === "" || +n >= p.menge) continue;
      const netto = lineCents(p.ep, p.menge - +n);
      lieferRekl.push({ key, obj: p.obj, name: p.name, ausgabe: p.ausgabe, geliefert: p.menge, erhalten: +n, offen: p.menge - +n,
        ep: p.ep, satz: p.satz, netto, brutto: bruttoCents(netto, p.satz), ls: [ls], pakete: [], quelle: ["Lieferung fehlt"],
        status: "reklamieren", art: "Lieferung" });
    }
  }
  const byKey = new Map();
  for (const e of E) { if (!byKey.has(e.key)) byKey.set(e.key, []); byKey.get(e.key).push(e); }
  const posten = [];
  for (const [key, es] of [...byKey.entries()].sort()) {
    const k = K.get(key);
    if (!k) {
      fragen.push(key.endsWith("/?") ? `${key.slice(0, 5)}: Vorausgabe liegt vor den geladenen Rechnungen (LS #${es[0].ls}), nicht prüfbar`
        : `${key}: Eintrag auf LS #${es[0].ls}, aber laut Rechnungen nie geliefert`);
      continue;
    }
    const dts = es.map((e) => parseDate(e.datum));
    const erster = new Date(Math.min(...dts)), letzter = new Date(Math.max(...dts));
    const vorher = gutVor(k, erster);
    const mo = es.reduce((s, e) => s + e.menge, 0);
    let soll = vorher + mo;
    if (soll > k.geliefert) { fragen.push(`${k.name} ${k.ausgabe}: eingetragen ${mo} + vorher gutgeschrieben ${vorher} > geliefert ${k.geliefert}. Tippfehler?`); soll = k.geliefert; }
    const offen = soll - k.gutgeschrieben;
    const paketeDanach = [...P.entries()].filter(([, d]) => parseDate(d) >= letzter).map(([n]) => n).sort();
    let status;
    if (offen > 0 && !paketeDanach.length) status = "wartet";
    else if (offen > 0) status = "reklamieren";
    else if (offen < 0) status = "mehr";
    else status = "ok";
    const remiPakete = [...new Set(k.gutschriften.filter((g) => g.art === "Remission" && parseDate(g.datum) >= letzter).map((g) => g.beleg))];
    const netto = lineCents(k.ep, Math.max(offen, 0));
    posten.push({ key, obj: k.obj, name: k.name, ausgabe: k.ausgabe, geliefert: k.geliefert, mo, vorher,
      gutgeschrieben: k.gutgeschrieben, offen: Math.max(offen, 0), ep: k.ep, satz: k.satz, netto, brutto: bruttoCents(netto, k.satz),
      ls: [...new Set(es.map((e) => e.ls))].sort(), pakete: remiPakete.length ? remiPakete : paketeDanach,
      quelle: es.filter((e) => e.quelle !== "Spalte").map((e) => e.quelle), status, art: "Remission" });
  }
  return { konten: K, pakete: P, posten: [...posten, ...lieferRekl], fragen };
}

// Zeitschriften abgelöst, aber gar nichts gutgeschrieben und ohne Eintrag; dazu Einzelhefte ohne Folgeausgabe (> 8 Wochen).
export function aufgerufenOffen(K, belegt, stichtag, wochen = 6) {
  const byObj = new Map();
  for (const k of K.values()) if (!istTageszeitung(k.obj, k.name) && k.ersteLieferung) {
    if (!byObj.has(k.obj)) byObj.set(k.obj, []);
    byObj.get(k.obj).push(k);
  }
  const out = [];
  for (const ks of byObj.values()) {
    ks.sort((a, b) => a.ersteLieferung - b.ersteLieferung);
    ks.forEach((k, i) => {
      if (belegt.has(k.key)) return;
      const rest = k.geliefert - k.gutgeschrieben;
      if (rest <= 0 || k.gutgeschrieben > 0) return;
      if (i + 1 < ks.length) {
        const ab = ks[i + 1].ersteLieferung;
        if (dayDiff(stichtag, ab) <= wochen * 7) out.push({ key: k.key, obj: k.obj, name: k.name, ausgabe: k.ausgabe, rest, seit: fmtDate(ab), art: "abgelöst" });
      } else if (ks.length === 1 && dayDiff(stichtag, k.ersteLieferung) > 56) {
        out.push({ key: k.key, obj: k.obj, name: k.name, ausgabe: k.ausgabe, rest, seit: fmtDate(k.ersteLieferung), art: "ohne Folgeheft" });
      }
    });
  }
  return out.sort((a, b) => a.art.localeCompare(b.art) || a.name.localeCompare(b.name));
}

// Tageszeitungen ohne Eintrag, deren Paket in dieser Woche abgerechnet wurde und bei denen Gutschrift < Lieferung.
export function tageszeitungLuecken(K, belegt, paketeWoche) {
  const out = [];
  for (const k of K.values()) {
    if (!istTageszeitung(k.obj, k.name) || belegt.has(k.key)) continue;
    if (!k.gutschriften.some((g) => g.art === "Remission" && paketeWoche.has(g.beleg))) continue;
    if (k.gutgeschrieben < k.geliefert)
      out.push({ key: k.key, obj: k.obj, name: k.name, ausgabe: k.ausgabe, geliefert: k.geliefert, gutgeschrieben: k.gutgeschrieben, ep: k.ep, satz: k.satz });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.ausgabe.localeCompare(b.ausgabe));
}

// Wochenbericht als Daten (für Oberfläche und Text-Export)
export function wochenbericht(rechnungen, eintraege, woche) {
  const r = rechnungen.find((x) => x.woche === woche);
  const res = abgleichen(rechnungen, eintraege);
  const belegt = new Set(res.posten.filter((p) => p.art === "Remission").map((p) => p.key));
  const stichtag = r ? parseDate(r.datum) : new Date();
  const paketeWoche = new Set(r ? r.positionen.filter((p) => p.art === "R").map((p) => p.beleg) : []);
  const rekl = res.posten.filter((p) => p.status === "reklamieren");
  const hinweise = [];
  if (r && !r.positionen.some((p) => p.art === "R")) hinweise.push("Keine Remi-Abholung in dieser Woche abgerechnet.");
  const pk = [...paketeWoche];
  for (const n of pk) {
    const wochenIn = new Set(r.positionen.filter((p) => p.art === "R" && p.beleg === n && istTageszeitung(p.obj, p.name)).map((p) => p.ausgabe));
    if (wochenIn.size > 1) hinweise.push(`Paket ${n} enthält Tageszeitungen aus ${wochenIn.size} Wochen (Abholung verpasst?).`);
  }
  for (const k of res.konten.values()) for (const u of k.unklar) hinweise.push(`Unbekannte Buchung: ${u.obj} ${u.name} ${u.ausgabe} „${u.typ}“ ${euro(u.summe)}`);
  return {
    woche, rechnung: r, posten: res.posten, reklamieren: rekl,
    summeNetto: rekl.reduce((s, p) => s + p.netto, 0), summeBrutto: bruttoSumme(rekl),
    wartet: res.posten.filter((p) => p.status === "wartet"), fragen: res.fragen,
    aufgerufen: aufgerufenOffen(res.konten, belegt, stichtag),
    tageszeitung: tageszeitungLuecken(res.konten, belegt, paketeWoche), hinweise,
  };
}

// MwSt wie auf der Rechnung: je Steuersatz auf die Nettosumme
export function bruttoSumme(posten) {
  const by = {};
  for (const p of posten) by[p.satz] = (by[p.satz] || 0) + p.netto;
  return Object.entries(by).reduce((s, [satz, n]) => s + bruttoCents(n, +satz), 0);
}

export function mppText(bericht) {
  const z = bericht.reklamieren.map((p) => `${p.art === "Lieferung" ? "LIEFERUNG FEHLT: " : ""}${p.obj}  ${p.name}  Ausgabe ${p.ausgabe}  ${p.offen} Ex.  ${euro(p.netto)} netto  (LS #${p.ls.join(", #")}${p.pakete.length ? "; Paket " + p.pakete.join(", ") : ""})`);
  return `PVG-Reklamation ${bericht.woche}\n` + z.join("\n") + `\nSumme ${euro(bericht.summeNetto)} netto / ${euro(bericht.summeBrutto)} brutto`;
}
