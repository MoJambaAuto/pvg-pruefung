import * as C from "./core.js";
import * as pdfjs from "./vendor/pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href;

const KEY = "pvg-pruefung";
const $ = (id) => document.getElementById(id);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
};
const TAGE = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const kw = (w) => "KW " + w.split("-")[1];

// ---------------------------------------------------------------- Speicher
let S = laden();
let woche = null;
let offenHand = null;   // LS-Nr, deren Handschrift-Formular offen ist

function laden() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.v === 1) return s;
  } catch (e) { /* leer */ }
  return { v: 1, rechnungen: [], eintraege: {}, mpp: {}, gesichert: null, geaendert: null };
}
function speichern() {
  S.geaendert = new Date().toISOString();
  localStorage.setItem(KEY, JSON.stringify(S));
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

function toast(t) {
  const el = $("toast");
  el.textContent = t; el.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("on"), 2600);
}

// ---------------------------------------------------------------- Rechnung laden
$("filePdf").addEventListener("change", async (ev) => {
  const files = [...ev.target.files];
  ev.target.value = "";
  for (const f of files) {
    try {
      const items = await C.itemsFromPdf(pdfjs, new Uint8Array(await f.arrayBuffer()));
      const r = C.parseInvoice(items);
      if (!r.woche) { toast(`${f.name}: keine PVG-Rechnung erkannt`); continue; }
      S.rechnungen = S.rechnungen.filter((x) => x.woche !== r.woche).concat(r)
        .sort((a, b) => a.woche.localeCompare(b.woche));
      woche = r.woche;
      speichern();
      toast(r.fehler.length ? `${kw(r.woche)}: Lesefehler, siehe „Rechnungen“` : `${kw(r.woche)} geladen und nachgerechnet`);
    } catch (e) {
      toast(`${f.name}: nicht lesbar`);
    }
  }
  render();
});

// ---------------------------------------------------------------- Sicherung
$("btnSave").addEventListener("click", async () => {
  const name = `pvg-sicherung-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([JSON.stringify(S)], name, { type: "application/json" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: name });
    else {
      const a = h("a", { href: URL.createObjectURL(file), download: name });
      document.body.append(a); a.click(); a.remove();
    }
    S.gesichert = new Date().toISOString(); speichern(); render();
    toast("Sicherung erstellt");
  } catch (e) { if (e.name !== "AbortError") toast("Sicherung fehlgeschlagen"); }
});
$("fileJson").addEventListener("change", async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = "";
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.v !== 1 || !Array.isArray(d.rechnungen)) throw new Error();
    const byW = new Map(S.rechnungen.map((r) => [r.woche, r]));
    for (const r of d.rechnungen) byW.set(r.woche, r);
    S.rechnungen = [...byW.values()].sort((a, b) => a.woche.localeCompare(b.woche));
    S.eintraege = { ...S.eintraege, ...(d.eintraege || {}) };
    S.mpp = { ...S.mpp, ...(d.mpp || {}) };
    speichern(); render();
    toast(`Geladen: ${d.rechnungen.length} Rechnungen`);
  } catch (e) { toast("Datei ist keine Sicherung dieser App"); }
});

// ---------------------------------------------------------------- Einträge
const eintrag = (ls) => (S.eintraege[ls] ||= { zeilen: {}, ziel: {}, handschrift: [], erhalten: {} });
function setRemi(ls, z, wert) {
  const e = eintrag(ls);
  const key = z.obj + "/" + z.ausgabe;
  if (wert === null) delete e.zeilen[key]; else e.zeilen[key] = Math.max(0, wert);
  if (!z.tageszeitung && !e.ziel[key]) e.ziel[key] = z.obj + "/" + (z.aufruf || "?");
  speichern(); render();
}

function stepper(wert, onSet, max) {
  const leer = wert === null || wert === undefined;
  return h("div", { class: "stepper" },
    h("button", { "aria-label": "weniger", onclick: () => onSet(leer ? 0 : Math.max(0, wert - 1)) }, "−"),
    h("span", { class: "wert" + (leer ? " leer" : "") }, leer ? "–" : wert),
    h("button", { "aria-label": "mehr", onclick: () => onSet(leer ? 1 : max != null ? Math.min(max, wert + 1) : wert + 1) }, "+"));
}

// ---------------------------------------------------------------- Darstellung
function render() {
  const R = S.rechnungen;
  const latest = R.length ? R[R.length - 1].woche : null;
  if (!woche || !R.some((r) => r.woche === woche)) woche = latest;
  const B = latest ? C.wochenbericht(R, S.eintraege, latest) : null;
  renderStatus(B);
  renderRekl(B);
  renderRemi();
  renderMehr(B);
  $("lastSave").textContent = S.gesichert ? `Zuletzt gesichert: ${new Date(S.gesichert).toLocaleDateString("de-DE")}` : "Noch nie gesichert";
}

function ohneZahl(w) {
  const L = C.lieferscheinListe(S.rechnungen, w);
  let n = 0;
  for (const ls of L) for (const z of ls.zeilen) if ((S.eintraege[ls.ls]?.zeilen || {})[z.obj + "/" + z.ausgabe] === undefined) n++;
  return n;
}

function renderStatus(B) {
  const el = $("status"); el.replaceChildren();
  if (!B) { el.append(h("div", { class: "ampel gelb" }, h("div", { class: "klein" }, "Noch keine Rechnung geladen"))); return; }
  const r = B.rechnung;
  if (r.fehler.length) el.append(h("div", { class: "fehler" }, `${kw(r.woche)} konnte nicht sicher gelesen werden und wird nicht geprüft.`));
  const offen = B.reklamieren.filter((p) => !S.mpp[mppKey(p)]);
  const gemeldet = B.reklamieren.filter((p) => S.mpp[mppKey(p)]);
  const leer = ohneZahl(r.woche);
  if (offen.length) {
    el.append(h("div", { class: "ampel rot" },
      h("div", { class: "gross" }, C.euro(C.bruttoSumme(offen))),
      h("div", { class: "klein" }, `${C.euro(offen.reduce((s, p) => s + p.netto, 0))} netto · ${offen.length} Posten reklamieren`)));
  } else if (leer) {
    el.append(h("div", { class: "ampel gelb" }, h("div", { class: "gross" }, leer), h("div", { class: "klein" }, `Zeilen ohne Remi-Zahl in ${kw(r.woche)}`)));
  } else {
    el.append(h("div", { class: "ampel ok" }, h("div", { class: "gross" }, "Alles in Ordnung"), h("div", { class: "klein" }, `Stand ${kw(r.woche)}`)));
  }
  if (gemeldet.length) el.append(h("p", { class: "dim" }, `Im MPP reklamiert, Gutschrift steht aus: ${C.euro(C.bruttoSumme(gemeldet))}`));
}

const mppKey = (p) => `${p.art}:${p.key}:${p.ls.join(",")}`;

function renderRekl(B) {
  const el = $("rekl"); el.replaceChildren();
  if (!B || !B.reklamieren.length) return;
  el.append(h("h2", {}, "Fürs MPP"));
  const card = h("div", { class: "card" });
  for (const p of B.reklamieren) {
    const k = mppKey(p);
    const done = !!S.mpp[k];
    card.append(h("div", { class: "posten" + (done ? " erledigt" : "") },
      h("div", {},
        h("div", { class: "titel" }, (p.art === "Lieferung" ? "Ware fehlt: " : "") + p.name),
        h("div", { class: "dim" }, `Objekt ${p.obj} · Ausgabe ${p.ausgabe} · ${p.offen} Ex.`),
        h("div", { class: "dim" }, `LS #${p.ls.join(", #")}${p.pakete.length ? " · Paket " + p.pakete.join(", ") : ""}`),
        p.quelle.length ? h("div", { class: "dim" }, p.quelle.join("; ")) : null,
        h("label", {}, h("input", { type: "checkbox", checked: done, onchange: (e) => {
          if (e.target.checked) S.mpp[k] = new Date().toLocaleDateString("de-DE"); else delete S.mpp[k];
          speichern(); render();
        } }), done ? `eingetragen ${S.mpp[k]}` : "im MPP eingetragen")),
      h("div", { class: "betrag" }, h("div", { class: "b" }, C.euro(p.brutto)), h("div", { class: "n" }, C.euro(p.netto) + " netto"))));
  }
  el.append(card);
  el.append(h("div", { class: "row" }, h("button", { class: "btn", onclick: async () => {
    const txt = C.mppText({ ...B, reklamieren: B.reklamieren.filter((p) => !S.mpp[mppKey(p)]), summeNetto: 0 })
      .replace(/Summe .*$/, "");
    const offen = B.reklamieren.filter((p) => !S.mpp[mppKey(p)]);
    const full = txt + `Summe ${C.euro(offen.reduce((s, p) => s + p.netto, 0))} netto / ${C.euro(C.bruttoSumme(offen))} brutto`;
    try {
      if (navigator.share) await navigator.share({ text: full });
      else { await navigator.clipboard.writeText(full); toast("Liste kopiert"); }
    } catch (e) { if (e.name !== "AbortError") { await navigator.clipboard.writeText(full); toast("Liste kopiert"); } }
  } }, "Liste teilen")));
}

function renderRemi() {
  const el = $("remi"); el.replaceChildren();
  if (!woche) return;
  el.append(h("h2", {}, "Remi eintragen"));
  const ws = S.rechnungen.filter((r) => !r.fehler.length).map((r) => r.woche).slice(-6);
  el.append(h("div", { class: "wochen" }, ws.map((w) => {
    const n = ohneZahl(w);
    return h("button", { class: "btn small" + (w === woche ? " aktiv" : ""), onclick: () => { woche = w; render(); } }, kw(w) + (n ? ` (${n})` : " ✓"));
  })));
  const K = C.konten(S.rechnungen);
  for (const ls of C.lieferscheinListe(S.rechnungen, woche)) {
    const e = S.eintraege[ls.ls] || {};
    const dt = C.parseDate(ls.datum);
    const card = h("div", { class: "card ls" }, h("h3", {}, `${TAGE[dt.getUTCDay()]} ${ls.datum.slice(0, 6)} · LS #${ls.ls}`));
    const tz = ls.zeilen.filter((z) => z.tageszeitung);
    if (tz.length > 1) card.append(h("button", { class: "btn small", onclick: () => {
      const en = eintrag(ls.ls);
      for (const z of tz) en.zeilen[z.obj + "/" + z.ausgabe] = z.menge;
      speichern(); render();
    } }, "Zeitungen: alles zurück"));
    for (const z of ls.zeilen) {
      const key = z.obj + "/" + z.ausgabe;
      const wert = (e.zeilen || {})[key];
      let info;
      if (z.tageszeitung) info = h("div", { class: "s" }, `geliefert ${z.menge}`);
      else {
        const frueher = [...K.values()].filter((k) => k.obj === z.obj && k.ausgabe < z.ausgabe && k.geliefert > 0)
          .sort((a, b) => b.ausgabe.localeCompare(a.ausgabe)).slice(0, 4);
        const ziel = (e.ziel || {})[key] || z.obj + "/" + (z.aufruf || "?");
        const sel = h("select", { "aria-label": "zurück von Ausgabe", onchange: (ev) => { eintrag(ls.ls).ziel[key] = ev.target.value; speichern(); render(); } },
          frueher.map((k) => h("option", { value: k.key, selected: k.key === ziel }, `Ausg. ${k.ausgabe}`)),
          h("option", { value: z.obj + "/?", selected: ziel.endsWith("/?") }, "ältere Ausgabe"));
        info = h("div", { class: "s" }, `neu ${z.ausgabe} (${z.menge}) · zurück von `, sel);
      }
      card.append(h("div", { class: "zeile" }, h("div", {}, h("div", { class: "t" }, z.name), info),
        stepper(wert, (v) => setRemi(ls.ls, z, v), z.tageszeitung ? z.menge : null)));
    }
    // handschriftliche Zeilen
    for (const [i, hs] of (e.handschrift || []).entries()) {
      const k = K.get(hs.key);
      card.append(h("div", { class: "zeile" },
        h("div", {}, h("div", { class: "t" }, `✍ ${k ? k.name : hs.key}`), h("div", { class: "s" }, `„${hs.text}“ · Ausg. ${hs.key.split("/")[1]}`)),
        h("div", { class: "row" }, h("span", { class: "num" }, hs.remi),
          h("button", { class: "btn small", onclick: () => { eintrag(ls.ls).handschrift.splice(i, 1); speichern(); render(); } }, "Entfernen"))));
    }
    if (offenHand === ls.ls) card.append(handForm(ls, K));
    else card.append(h("button", { class: "btn small", onclick: () => { offenHand = ls.ls; render(); } }, "+ Titel von Hand"));
    // Ware fehlte
    const fehlt = h("details", {}, h("summary", {}, "Ware fehlte?"));
    for (const z of ls.zeilen) {
      const key = z.obj + "/" + z.ausgabe;
      const v = (e.erhalten || {})[key] ?? z.menge;
      fehlt.append(h("div", { class: "zeile" }, h("div", {}, h("div", { class: "t" }, z.name), h("div", { class: "s" }, `berechnet ${z.menge}, erhalten:`)),
        stepper(v, (n) => { const en = eintrag(ls.ls); if (n >= z.menge) delete en.erhalten[key]; else en.erhalten[key] = n; speichern(); render(); }, z.menge)));
    }
    if (Object.keys(e.erhalten || {}).length) fehlt.open = true;
    card.append(fehlt);
    el.append(card);
  }
}

function handForm(ls, K) {
  const st = handForm.st && handForm.st.ls === ls.ls ? handForm.st : (handForm.st = { ls: ls.ls, text: "", ausgabe: "", remi: 1, treffer: null });
  const box = h("div", { class: "card" });
  const txt = h("input", { type: "text", placeholder: "Titel wie notiert", value: st.text, oninput: (e) => (st.text = e.target.value) });
  const aus = h("input", { type: "number", inputmode: "numeric", placeholder: "Ausgabe", value: st.ausgabe, oninput: (e) => (st.ausgabe = e.target.value), style: "width:8rem" });
  box.append(txt, h("div", { class: "row", style: "margin-top:.5rem" }, aus, stepper(st.remi, (v) => { st.remi = Math.max(1, v); render(); })),
    h("div", { class: "row", style: "margin-top:.5rem" },
      h("button", { class: "btn small", onclick: () => { st.treffer = C.kandidaten(K, st.text, st.ausgabe || null, ls.datum); render(); } }, "Titel suchen"),
      h("button", { class: "btn small", onclick: () => { offenHand = null; handForm.st = null; render(); } }, "Abbrechen")));
  if (st.treffer) {
    const L = st.treffer.liste.slice(0, 6);
    if (!L.length) box.append(h("p", { class: "dim" }, "Kein offener Titel mit dieser Ausgabe gefunden."));
    box.append(h("div", { class: "kand" }, L.map((c) => h("button", { class: "btn small", onclick: () => {
      eintrag(ls.ls).handschrift.push({ text: st.text, key: c.k.key, remi: st.remi });
      offenHand = null; handForm.st = null; speichern(); render(); toast("Zeile übernommen");
    } }, `${c.k.name} · Ausg. ${c.k.ausgabe} · ${c.k.geliefert - c.k.gutgeschrieben} offen`))));
  }
  return box;
}

function renderMehr(B) {
  const el = $("mehr"); el.replaceChildren();
  if (!B) return;
  const block = (titel, items) => items.length ? h("details", {}, h("summary", {}, `${titel} (${items.length})`), h("ul", {}, items.map((t) => h("li", {}, t)))) : null;
  el.append(...[
    block("Wartet auf Remi-Abrechnung", B.wartet.map((p) => `${p.name} Ausg. ${p.ausgabe}: ${p.offen} Ex. (LS #${p.ls.join(", #")})`)),
    block("Rückfragen", B.fragen),
    block("Aufgerufen, noch nicht zurück", B.aufgerufen.map((a) => `${a.name} (${a.obj}) Ausg. ${a.ausgabe}: ${a.rest} Ex. · ${a.art === "abgelöst" ? "abgelöst seit" : "geliefert"} ${a.seit}`)),
    block("Zeitungen nicht voll gutgeschrieben", B.tageszeitung.map((t) => `${t.name} Ausg. ${t.ausgabe}: ${t.geliefert} geliefert, ${t.gutgeschrieben} gutgeschrieben (ohne Eintrag)`)),
    block("Hinweise", B.hinweise),
    h("details", {}, h("summary", {}, `Rechnungen (${S.rechnungen.length})`), h("ul", {}, [...S.rechnungen].reverse().map((r) =>
      h("li", {}, `${kw(r.woche)} · Nr. ${r.rnr} · ${r.betragArt} ${C.euro(r.betrag)} · `,
        r.fehler.length ? h("strong", {}, "Fehler: " + r.fehler.slice(0, 3).join("; ")) : "rechnerisch korrekt"))))].filter(Boolean));
}

render();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
