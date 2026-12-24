# Saison, Team und Bilder

In Turbo unter Spieler & Team die Saisonwertung öffnen, ein Training mit Datum, Ort und Besetzung festhalten oder ein Ergebnis gegen ein externes Team erfassen. Eine Turnierphase kennzeichnet ein Turnierspiel. Als Finale zählt die Phase Finale. Im Spielplan stehen Ort, Veranstaltung und Phase. Der Gegner erhält keinen Account. Teilnahme allein ändert keine Siege oder Niederlagen.

Auf der Website steht die Saisonwertung unter Statistik. Das Jahr bezeichnet den Beginn am 1. Juli. Spielerprofile zeigen Position, Funktion, Nummer und Trainings. Die Jahresrangliste, die Exporte und die normalen Spielfilter zählen weiterhin die tatsächlich eingetragenen Spiele und die bisherigen Jahresbilanzen. Sie verwenden keine Saisonhochrechnung.

## Fotos

Mit einem Spieler verknüpfte Konten können privat unter Spieler & Team das eigene Bild ändern oder entfernen. PNG oder JPEG bis 2 MB. Ein separater, ressourcenbegrenzter Prozess richtet das Foto aus, entfernt Metadaten und erzeugt ein mittig zugeschnittenes JPEG mit 384 × 384 Pixeln. Website und Verzeichnis zeigen es mit 96 × 96 CSS-Pixeln. Bei offenem Webzugang ist das Bild öffentlich. Eingeschränkte öffentliche Ansichten einer geschützten Instanz liefern keine Fotos oder Saisonprofile. Die Docker-Images enthalten ImageMagick. Außerhalb von Docker wird convert oder mit FTB_IMAGE_COMMAND=magick das Programm magick benötigt.

## Historie

Als Administrator privat /importdatei senden und ein JSON-Dokument bis 96 KiB hochladen. Alternativ das MCP-Werkzeug prepare_history nutzen. Unter /importe alle Vorschauseiten prüfen. Erst die Bestätigung übernimmt den Entwurf. Die Vorschau läuft nach 24 Stunden ab. Frühere Entwürfe mit denselben Spielen verwerfen.

- games nimmt pro Spiel entweder b mit Spieler-IDs oder opponent mit einem externen Namen entgegen. Die Felder event, phase, location, teamName, tournament und final sind optional. reference ist eine stabile Kennung gegen erneute Übernahme.
- trainings enthält date, event, location und people. Gleiche Person, Datum, Ort und Veranstaltung zählen einmal.
- profiles setzt person, number, position und role. Eine Aktualisierung behält das Bild.
- expectedPlayers mit person und name prüft die ID-Zuordnung beim Import.
- seasons enthält person, season, wins und losses. through ist der letzte vollständig abgedeckte Tag. Ohne dieses Datum dient die Bilanz nur als Vergleich. Die Bilanz ersetzt die Summe der Einzelspiele bis zum Stichtag, spätere Spiele kommen hinzu. Übersteigen erfasste Siege oder Niederlagen die Bilanz, zeigt FTB den Konflikt und zählt vorläufig nur Einzelspiele. Eine neue Bilanz ersetzt die vorherige derselben Person und Saison. Keine Saisonwerte zusätzlich als Jahresbilanz importieren.
- Saisonattribute verwenden Trefferquote in Prozent, Durchschnittsrunden, Bestzeit in Sekunden, Strafbiere, Bonustreffer, Turnierspiele und Titel. Es gelten die Teamformeln, gerundet auf ganze Punkte. Die Formeln können von alten Spielerwerten abweichen. Fehlende Messwerte bleiben leer. Für die Erfahrung zählen ohne entsprechende Vorgabe die als Turnier markierten Spiele und gewonnenen Finals.

Das MCP-Werkzeug season liest die Wertung mit dem Startjahr als Zahl. Nach einem Update gegebenenfalls die Werkzeugliste aktualisieren.
