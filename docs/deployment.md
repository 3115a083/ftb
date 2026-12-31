# FTB 0.5.0-rc.1 für Turnier und Turbo

Frischer Stack auf Linux amd64 mit Docker, aktuellem Docker Compose v2 (ab 2.23.1), Git, OpenSSL und curl. Für Dockge den geklonten Ordner als Stack benutzen und den Inhalt von [compose.deploy.yaml](../compose.deploy.yaml) als Stackdefinition übernehmen. Die normale compose.yaml ist eine andere Konfiguration. Die neuen Volumes übernehmen keine Bestandsdaten automatisch.

```sh
git clone --branch test --single-branch https://github.com/3115a083/ftb.git
cd ftb
```

## Webtest ohne Telegram

```sh
sh tools/preview.sh
# Nach dem Test
sh tools/preview.sh down
```

Öffne [Turnier](http://localhost:3180/) und [Turbo](http://localhost:3181/statistik). Der Test startet leere, lokal zugängliche Websites und eine eigene Datenbank ohne Gateway. Er prüft beide /readyz-Endpunkte. Das Projekt ftb-preview und die Datei .env.preview sind vom normalen Betrieb getrennt. Beim Stoppen bleiben die Daten erhalten. Keine echte Teamverwaltung oder Anmeldung in dieser Vorschau.

## Mit Telegram starten

```sh
sh tools/configure.sh
nano .env
```

Das Skript erzeugt zufällige Schlüssel und überschreibt keine Datei. Setze TELEGRAM_BOT_TOKEN aus BotFather und TELEGRAM_ADMIN_IDS mit numerischen Benutzer-IDs, durch Kommas getrennt. Nur ein Gateway darf diesen Bot abfragen. Für Tests mit parallelem Bestand einen eigenen Bot verwenden. Keine Zugangsdaten ins Git oder in Screenshots schreiben. Die generierten Datenbankkennwörter nach Initialisierung beibehalten.

```sh
docker compose -f compose.deploy.yaml config -q
docker compose -f compose.deploy.yaml pull
docker compose -f compose.deploy.yaml up -d --wait
docker compose -f compose.deploy.yaml ps
```

- [Turnier](http://localhost:3080/) startet öffentlich. [Turbo](http://localhost:3081/) startet mit Telegram-Anmeldung. TURBO_PRIVATE=0 deaktiviert diesen Standard nur bei Ersteinrichtung. Spätere Änderungen über Zugänge & Einstellungen im Bot. Der Standort der Website und die Zeitzone des Spieltags müssen stimmen.
- Im privaten Chat /instanzen senden, Turbo wählen und über Spieler & Team → Spieler hinzufügen einen oder mehrere Namen in einer Nachricht senden (pro Zeile oder durch Kommas getrennt). Vorschau prüfen und Spieler speichern wählen. Vorhandene Namen werden unabhängig von Groß- und Kleinschreibung übersprungen. Mit Teammitglied einladen einen widerrufbaren Link für 24 Stunden erstellen. Behandelt ihn wie einen Zugangsschlüssel. Mitglieder können selbst Spiele eintragen. Bei einer Telegram-Verknüpfung bleibt der gespeicherte Spielername in Profilen, Begegnungen, Statistiken und Exporten sichtbar; der Telegram-Name dient ausschließlich der Kontoverwaltung.
- Jetzt spielen oder Spiel nachtragen öffnen. Der erste gespeicherte Eintrag legt die Erfassung pro Kalenderdatum fest. Einfach speichert das Ergebnis. Standard ergänzt Treffer, verteilte und erhaltene Strafbiere sowie Runden bis leer. Erweitert ergänzt Fehlwürfe und Trefferquote. Fehlende Angaben bleiben unbekannt.
- Zum Testen drei verschiedene Daten nutzen, eine Revanche eintragen, einen Sieger korrigieren. In /statistik nach Jahr und Spieltag prüfen. Ein Gast darf die persönliche Rangliste nicht verändern. Im Turnier bleiben Ergebnisfreigaben getrennt. Die Stadionansicht öffnet über /?display=1. Die Website bietet neutrale helle und dunkle Oberflächen samt Systemmodus. Nach der Anmeldung steht Abmelden direkt rechts neben der Darstellungswahl im Kopfbereich.
- Unter Zugänge & Einstellungen → Testdaten sind markierte Website-Vorschaudaten aktivierbar. Sie erscheinen auf Live, Spielplan, Statistik und Personen/Teams. Sie werden nicht in reale Spiele, Ranglisten, MCP oder Exporte geschrieben. Testdaten löschen blendet die Vorschau aus.
- Nach Neustart Daten und Rollen erneut prüfen. Ein grüner Webcheck allein bestätigt keinen Telegram-Dialog.

## Pangolin

| Öffentliche Domain | Internes Ziel |
| --- | --- |
| turnier.website.de | http://DOCKER-HOST:3080 |
| turbo.website.de | http://DOCKER-HOST:3081 |

Zwei HTTP-Ressourcen ohne Pfadumschreibung einrichten. TOURNAMENT_URL und TURBO_URL auf die jeweiligen externen HTTPS-Adressen setzen, ALLOW_HTTP_TEST=0 setzen. Bei getrenntem Newt die vom Connector erreichbare interne Host-IP als BIND_IP setzen und die Ports per Firewall auf den Connector begrenzen. 127.0.0.1 im Newt-Container verweist auf den Container selbst. TRUST_PROXY=1 nur bei genau einem vertrauenswürdigen Proxy mit bereinigten Forwarded-Headern. Danach den Startbefehl wiederholen. Keine Datenbank- oder Gateway-Ports veröffentlichen.

## Optionales MCP für Turbo

OAuth und MCP laufen gemeinsam auf einer HTTPS-Subdomain (Port 3090). Standardmäßig bestätigt der vorhandene Telegram-Bot den OAuth-Zugriff. Kein zusätzlicher Auth-Dienst oder Bot-Token erforderlich.

```dotenv
MCP_PORT=3090
MCP_ORIGIN=https://mcp.website.de
MCP_AUTH_MODE=telegram
MCP_ADMIN_ID=NUMERISCHE_TELEGRAM_ADMIN_ID
MCP_PSEUDONYMS=1
MCP_IMPORTS=1
# Optional: genaue Rückruf-URL aus der ChatGPT-Pluginverwaltung
MCP_REDIRECT_URIS=
```

Der Admin muss in Turbo bereits Administrator sein. Der bisherige externe Modus bleibt mit MCP_AUTH_MODE=external und MCP_ISSUER, MCP_JWKS_URL, MCP_SUBJECT nutzbar. Diese drei Variablen werden im Telegram-Modus ignoriert.

```sh
docker compose -f compose.deploy.yaml -f compose.mcp.yaml pull
docker compose -f compose.deploy.yaml -f compose.mcp.yaml up -d --wait
```

Pangolin: HTTP-Ressource mcp.website.de, internes Ziel DOCKER-HOST:3090, HTTPS aktiv, kein Path Rewrite und keine zusätzliche Pangolin-Anmeldung. Alle Pfade einschließlich /.well-known, /register, /authorize, /token, /revoke, /oauth/complete und /mcp müssen erreichbar sein.

In ChatGPT ein eigenes Plugin mit der MCP-URL https://mcp.website.de/mcp und OAuth erstellen. Dynamische Clientregistrierung (DCR) verwenden. Die URL der Rückleitung aus der Pluginverwaltung kann exakt über MCP_REDIRECT_URIS zugelassen werden. Ohne diese Einstellung akzeptiert FTB die regulären HTTPS-Callbacks von chatgpt.com. Die Discovery-Endpunkte liefern die OAuth-Einstellungen automatisch.

Im Browser Telegram öffnen, den angezeigten Code vergleichen, im privaten Bot den MCP-Zugriff bestätigen und im Browser auf Weiter zu ChatGPT klicken. Der Anmeldevorgang ist fünf Minuten gültig. Zugriffstokens gelten 15 Minuten, Refresh-Tokens maximal 30 Tage und rotieren bei Verwendung. Zum Widerruf in der Turbo-Instanz /mcp_widerrufen senden. Nur der konfigurierte Administrator kann Zugang erhalten. Scope stats:read erlaubt Statistikabfragen. MCP_IMPORTS=1 und Scope imports:draft erlauben Entwürfe. Der Admin bestätigt oder verwirft Spiele und Altbilanzen weiterhin separat mit /importe. MCP_PSEUDONYMS=0 erlaubt Namen. Eine erfolgreiche OAuth-Anmeldung übernimmt keine Spieländerungen.

Für prepare_history sind bis zu 100 Einträge pro Entwurf möglich. Spieler-IDs zuerst mit players abfragen. Beispiel für ein einzelnes Spiel mit optionalen Werten einer Person.

```json
{"games":[{"date":"2025-07-12","profile":"advanced","a":[1],"b":[2],"winner":"A","measurements":[{"person":1,"hits":3,"misses":1}]}]}
```

Profile sind simple, standard und advanced. Wenn das Profil fehlt, gilt das bestehende Tagesprofil, sonst simple. Eine reine Jahresbilanz ohne Einzelspiele kann als {"balances":[{"person":1,"year":2024,"wins":12,"losses":5}]} vorgeschlagen werden. Ein Jahr mit Altbilanz ist für diese Person für weitere Einzelspiele gesperrt. Vor der Bestätigung die Vorschau vollständig prüfen.

## Sicherung und Updates

Vor Änderungen Schreibvorgänge beenden. Im Wartungsfenster Gateway, Turnier, Turbo und ggf. MCP stoppen, db laufen lassen. Mit sh tools/backup.sh drei separate PostgreSQL-Archive erzeugen. Das Skript prüft die Inhaltsverzeichnisse. Die Archive, den Git-Stand und die .env getrennt verschlüsselt extern sichern. Keine automatische Aufbewahrungsregel. Ein Restore-Test in einer frischen, isolierten Installation mit initialisierter db und gestoppten Apps ist empfohlen.

```sh
# Nur im leeren Zielstack ausführen, Sicherungspfad anpassen
dir=backups/ZEITSTEMPEL
for db in ftb_tournament ftb_turbo ftb_gateway; do
  docker compose -f compose.deploy.yaml exec -T db pg_restore -U postgres --exit-on-error --single-transaction -d "$db" < "$dir/$db.dump" || exit 1
done
```

FTB_IMAGE folgt standardmäßig dem beweglichen Tag ghcr.io/3115a083/ftb:test. Für reproduzierbare Starts nach grüner Veröffentlichung die Ausgabe von folgendem Befehl als FTB_IMAGE in .env eintragen.

```sh
echo "ghcr.io/3115a083/ftb:sha-$(git rev-parse HEAD)"
```

Für Updates git pull --ff-only ausführen, ggf. den fixierten Tag aktualisieren, anschließend pull und up wie oben. Für einen Rücksprung den gesicherten Stand samt passender Datenbank wiederherstellen. docker compose down -v löscht Volumes und ist kein Update. Alternativ lokal aus dem Checkout bauen.

```sh
docker compose -f compose.deploy.yaml -f compose.local.yaml up --build -d --wait
```


## Optionale Telegram-Gruppensteuerung

- Im privaten Bot die gewünschte Instanz auswählen, unter Zugänge & Einstellungen → Gruppen & Updates → Gruppe verbinden einen Code erzeugen und als Leitung in der Zielgruppe senden. Mit /steuerung an Spielaktionen aktivieren; /steuerung aus deaktiviert sie. /ftb öffnet die Spielübersicht. /ftb_trennen trennt die Gruppe. /updates an/aus ist separat.
- Alternativ je Instanz genau eine optionale negative Chat-ID in .env setzen: TURNIER_GROUP_ID und TURBO_GROUP_ID. Unterschiedliche IDs verwenden. Nach Compose-Up sind diese Gruppen direkt der jeweiligen Instanz zugeordnet. Entfernen/Wechsel durch Compose-Konfiguration. Die Steuerung kann per /steuerung aus pausiert werden.
- Jede Aktion prüft die Telegram-ID und aktuelle FTB-Rolle, nicht Telegram-Gruppenadminrechte. Person/Team, Zugänge, Einladungen, MCP, Website und sonstige Konfiguration bleiben im privaten Bot. Gruppendialoge sind pro Person und Chat getrennt. Texteingaben mit /ftb_eingabe <Text>, /abbrechen beendet den eigenen Dialog.
- Gruppenmitglieder sehen die in ihrer Gruppe gesendeten Spielinformationen. Daher nur vertraute bzw. passende Gruppen verbinden. Der Bot benötigt keine deaktivierte Privacy-Einstellung. Zum Löschen von Verbindungscodes kann die Telegram-Berechtigung zum Löschen von Nachrichten hilfreich sein.
- Nachrichtenkopf verwendet den aktuellen Seitentitel; ein hochgeladenes PNG/JPEG wird auch unter /favicon.ico ausgeliefert.

### Spielsteuerung und Wiederherstellung

- Eigene laufende, pausierte oder in Korrektur befindliche Spiele stehen oben im Menü. Verknüpfte Spieler, zugewiesene Helfer und Rundenzähler bekommen zusätzlich eine eigene, stumm angepinnte Telegram-Nachricht mit dauerhaftem Öffnen-Button. Beim regulären Abschluss oder Abbruch wird nur dieser FTB-Pin entfernt. Falls Telegram das Anpinnen ablehnt, bleibt das Spiel über das Menü erreichbar. Der Bot muss bereits im privaten Chat erreicht worden sein.
- Spielkarte: Gruppe A links, Gruppe B rechts; Namen wählen, Werte gezielt mit +1/-1 korrigieren, Leer melden bzw. zurücknehmen. 0 erfassen bleibt für ausdrücklich gemessene Nullwerte möglich. Runde weiter/zurück ändert die Rundenzählung; ein Rücksprung ist blockiert, wenn noch Werte in der späteren Runde existieren. Probleme, Ergebnis und Pause/Abbruch stehen unten.
- Abbruch und Wiederherstellung erfordern Bestätigung. In Turbo dürfen die Leitung, der Ersteller oder verknüpfte Beteiligte abbrechen. Im Turnier nur die Leitung. Abgebrochene Spiele zählen nicht in Statistiken; Daten bleiben als Verlauf erhalten. Unter Meine Spiele → Abgebrochen sieben Tage wiederherstellbar, sofern keine Feld-/Spielerkollision oder fortgeschrittene Turnierphase vorliegt. Ein zuvor laufendes Spiel wird pausiert wiederhergestellt.

## Telegram Mini Apps und Topics (optional, Gateway)

Beide Instanzen verwenden ihre vorhandenen HTTPS-Domains. Bei BotFather unter demselben Bot zwei benannte Mini Apps mit URL https://turnier.website.de/app und https://turbo.website.de/app registrieren. Die Kurzbezeichnungen in .env eintragen. Das Gateway benötigt die aktuelle Telegram Bot API. Die Einstellungen für private Topics wirken für den ganzen Bot. Vor Aktivierung bestehende Topic-Einstellungen prüfen.

```dotenv
TURNIER_MINI_APP=turnier
TURBO_MINI_APP=jahresrunde
FTB_TOPICS=1
FTB_MODERN=1
FTB_SHARE_URL=
```

Compose aus diesem Branch übernehmen, danach wie oben aktualisieren. Kein neuer Port. Pangolin leitet /app, /app/api und /assets/ ohne vorgeschaltete Anmeldung an die jeweilige Instanz. /internal und das Gateway niemals extern freigeben. Die App verlangt ein freigeschaltetes Telegram-Konto. Die Sitzung endet nach einer Stunde oder bei Neustart. Dann über den Bot neu öffnen. /instanzen und in jeder Instanz /start aufrufen. /bilanz zeigt einen privaten Statistik-Schnappschuss. Inline-Modus optional bei BotFather aktivieren und FTB_SHARE_URL ausschließlich auf eine öffentliche Turnierseite setzen.

Gruppe mit dem privaten Bot unter Verwaltung → Gruppen & Updates verbinden. Den erzeugten Befehl im Zieltopic senden. Pro Gruppe und Instanz eine Bindung. Für getrennte Topics in derselben Gruppe die festen Gruppen-IDs leer lassen. Mitglieder aller Topics können Gruppeninhalte lesen. In verbundenen Gruppen startet `/live` eine gemeinsame Nachricht für laufende Spiele. Sie aktualisiert sich automatisch und bleibt nach Neustarts erhalten. Ein erneutes `/live` verwendet dieselbe Nachricht. Die Leitung beendet die Anzeige mit `/live aus`. Einzelmeldungen zu Spielstart und Ergebnis über `/updates an` pausieren während der Anzeige. Mit `/updates aus` schaltet die Leitung diese Einzelmeldungen dauerhaft ab. /steuerung an aktiviert zusätzlich die Bedienung per Chat. App-Zugriff richtet sich stets nach der eigenen FTB-Rolle. Ein Link allein genügt nicht. Privacy Mode kann aktiviert bleiben.

Rollback der Funktionen durch leere Kurzbezeichnungen, FTB_MODERN=0 und FTB_TOPICS=0. Den Telegram-Themenmodus anschließend in BotFather separat zurückstellen. Bestehende Nachrichten werden dabei nicht von FTB gelöscht.
