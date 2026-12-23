// One symbol per action; names and callback data remain unchanged.
const groups = {
  '🏠': ['Übersicht öffnen','Übersicht'],
  '▶️': ['Jetzt starten','Spiel starten','Fortsetzen','Spiel fortsetzen','Spielbetrieb','Laufend','Dialog fortsetzen'],
  '⏸️': ['Pausieren','Spiel pausieren','Jetzt schließen und Spiel pausieren'],
  '🏆': ['Jahresrangliste','Jahreswertung','Rangliste','Gewinner melden','K.-o.-Phase','K.-o.-Phase vorbereiten','Turnier','Turnier verwalten'],
  '📊': ['Statistik','Turbo-Statistik','Wertung & Metriken','Wertung einstellen','Standard','Tiebreaker Jahreswertung','Mindestspiele Jahreswertung'],
  '📅': ['Spieltage','Alle Spieltage','Letzte Spieltage','Spielplan','Spielplan & Rangliste','Spielplan & Tabellen','Sitzungen','Meine Spiele','Meine','Gruppen & Spielplan','Gruppenspiele erzeugen'],
  '👥': ['Spieler & Team','Teilnehmer & Teams','Personen','Teams','Personen & Rollen','Team beitreten','Gäste für dieses Spiel','Betreuung auswählen'],
  '👤': ['Website-Benutzer','Helfer wechseln','Rundenzähler festlegen'],
  '➕': ['Spieler hinzufügen','Weitere Spieler hinzufügen','Person hinzufügen','Team hinzufügen','Feld hinzufügen','Sponsor hinzufügen','Sitzung anlegen'],
  '⚙️': ['Einstellungen','Zugänge & Einstellungen','Instanz & Website-Zugang','Modus wählen','Ersteinrichtung','Finalmodus','Weitere Aktionen','Zeitzone'],
  '✅': ['Speichern','Spieler speichern','Ergebnis speichern','Auswahl übernehmen','Regelwerk übernehmen','Vorbelegung übernehmen','Ergebnis freigeben','Zuweisung bestätigen','Schließung bestätigen','Geprüfte Einträge übernehmen','MCP-Zugriff bestätigen','Meine Browser-Anmeldung bestätigen','Abgeschlossen'],
  '↩️': ['Zurück','Zurückgeben','Letzte eigene Eingabe zurücknehmen'],
  '⏭️': ['Überspringen'],
  '❌': ['Abbrechen','Ablehnen','Verwerfen','Verwerfen und Übersicht öffnen','Spiel abbrechen','Abbruch bestätigen','Spiel absagen','Abgebrochen','Ungespielten Plan verwerfen'],
  '🔐': ['Als Helfer anmelden','Beitrittsanfragen','Anmeldearten kombinieren','Seitenpasswort ändern','Veranstaltungspasswort','Passwortkonto anlegen / ändern','Telegram-ID freigeben','Fortsetzung sperren','Zugang entziehen','Alle Website-Sitzungen widerrufen','Öffentliche Bereiche'],
  '🔗': ['Teammitglied einladen','Gruppe verbinden','Mit Teilnehmerprofil verknüpfen','Link widerrufen'],
  '🔄': ['Revanche','Weitere Runde','Runde weiter','Runde zurück','Spiel wiederherstellen','Wiederherstellen bestätigen','Automatisch einteilen','Feld wechseln','Gruppe ändern','Nächstes Spiel vorschlagen','Besetzung als Vorlage'],
  '📝': ['Korrigieren','Gewinner korrigieren','Sieger korrigieren','Ergebnis reparieren','Daten bearbeiten','Name ändern','Feld umbenennen','Titel','Beschreibung','Spiel nachtragen'],
  '📥': ['Importentwürfe','Mehrere importieren','Personen gesammelt importieren','Teams mit Spielernamen importieren'],
  '📄': ['PDF','Turnier-PDF','Regelwerk-PDF','Regelwerk','Einfach'],
  '📤': ['CSV','Zeitraum / Export'],
  '⚠️': ['Problem melden','Gleichstände','Gleichstände auflösen','Zusatzplätze entscheiden','Andere Spiele abschließen'],
  '🗑️': ['Entfernen','Testdaten löschen','Kein Logo / Logo entfernen','Banner aus'],
  'ℹ️': ['Hilfe','? So funktioniert es','? Erklärung','? Erklärung schließen'],
  '🌐': ['Website gestalten'],
  '🎨': ['Farben'],
  '🖼️': ['Logo ändern','Seitenlogo','Laufbanner setzen','Sponsoren'],
  '📍': ['Spielfelder','Feld & Helfer zuweisen','Feld wieder öffnen'],
  '🧪': ['Testdaten','Testdaten erstellen'],
  '🧾': ['Änderungsverlauf'],
  '🔔': ['Gruppen & Updates'],
  '🎯': ['Erweitert'],
  '◀️': ['Vorherige'],
  '➡️': ['Weitere','Weiter'],
  '🔓': ['Offen'],
  '🏁': ['Sitzung beenden','Nach aktuellem Spiel schließen'],
};
const labels = new Map(Object.entries(groups).flatMap(([symbol, names])=>names.map(name=>[name,symbol])));
const already = /^[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u;
export function buttonLabel(text,data=''){
  const label=String(text);
  // Dynamic person/team choices must not acquire an icon based on their names.
  if(label==='-1'||data==='noop'||already.test(label)||/^(subject:|form:pick:|report_preview:|person:|team:|assign_check:|pickhelper:)/.test(data))return [...label].slice(0,60).join('');
  const metric=data.startsWith('metric:')?data.split(':'):null;
  const symbol=labels.get(label)||
    (label.startsWith('Freigaben (')?'✅':label.startsWith('Laufende Spiele (')?'▶️':label.startsWith('Werte: ')?'📊':label.startsWith('Import #')?'📥':
      metric?.[4]==='zero'?'0️⃣':metric?.[3]==='hits'?'🎯':metric?.[3]==='misses'?'✖️':metric?.[3]==='empty_round'?'🍺':['received','distributed'].includes(metric?.[3])?'🍺':
      data.startsWith('match:')?({'Läuft':'▶️','Pausiert':'⏸️','Wartet auf Freigabe':'✅','Abgeschlossen':'🏁','Abgesagt':'❌','Korrektur erforderlich':'⚠️','Offen':'📋','Zugewiesen':'📍'})[label.split(' · ')[0]]:null)||
    (data.startsWith('form:save:')?'✅':null);
  return [...(symbol?symbol+' '+label:label)].slice(0,60).join('');
}
const messages=[
  [/^FTB ·/,'🏠'],[/^(MCP-Zugriff|Website-Anmeldung)/,'🔐'],
  [/^(Gespeichert\.|Import gespeichert|Liste wurde bereits gespeichert|\d+ Spieler hinzugefügt|Anfrage übermittelt)/,'✅'],
  [/^(Neue Beitrittsanfrage|Beitrittsanfragen)/,'👤'],[/^(Neue Spielzuweisung|Spiel verlegt)/,'📍'],
  [/^(Teambeitritt|Team beitreten|Spieler & Team|Teilnehmer & Teams|Spieler hinzufügen|Personen & Rollen)/,'👥'],
  [/^(Gewinner|Sieger korrigieren|Jahresrangliste|Jahreswertung)/,'🏆'],
  [/^(Spiel nachtragen|Weitere Aktionen)/,'📝'],[/^(Letzte Spieltage|Begegnungen|Meine Spiele|Spielplan)/,'📅'],
  [/^(Website gestalten)/,'🌐'],[/^(Zugänge & Einstellungen|Einstellungen)/,'⚙️'],
  [/^(Importentwürfe|Import #|Keine offenen Importe)/,'📥'],[/^(Spielfelder|Freies Zielfeld)/,'📍'],
  [/^(Bedienung:|Keine Eingabe erwartet)/,'ℹ️'],[/^(Entwurf verworfen|Einladung widerrufen)/,'❌'],
  [/^(Du hast einen ungespeicherten Dialog|Aktion fehlgeschlagen|Feld schließen\?|Entwurf ist nicht mehr gültig)/,'⚠️'],
];
export function messageLabel(text){
 const label=String(text);
 if(already.test(label))return label;
 const icon=messages.find(([pattern])=>pattern.test(label))?.[1];
 return icon?icon+' '+label:label;
}
