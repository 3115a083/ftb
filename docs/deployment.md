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
- Im privaten Chat /instanzen senden, Turbo wählen, zwei Personen anlegen. Mit Team einladen einen widerrufbaren Link für 24 Stunden erstellen. Behandelt ihn wie einen Zugangsschlüssel. Mitglieder können selbst Spiele eintragen.
- Jetzt spielen oder Spiel nachtragen öffnen. Der erste gespeicherte Eintrag legt die Erfassung pro Kalenderdatum fest. Einfach speichert das Ergebnis. Standard ergänzt Treffer, verteilte und erhaltene Strafbiere sowie Runden bis leer. Erweitert ergänzt Fehlwürfe und Trefferquote. Fehlende Angaben bleiben unbekannt.
- Zum Testen drei verschiedene Daten nutzen, eine Revanche eintragen, einen Sieger korrigieren. In /statistik nach Jahr und Spieltag prüfen. Ein Gast darf die persönliche Rangliste nicht verändern. Im Turnier bleiben Ergebnisfreigaben getrennt. Die Stadionansicht öffnet über /?display=1.
- Nach Neustart Daten und Rollen erneut prüfen. Ein grüner Webcheck allein bestätigt keinen Telegram-Dialog.

## Pangolin

| Öffentliche Domain | Internes Ziel |
| --- | --- |
| turnier.website.de | http://DOCKER-HOST:3080 |
| turbo.website.de | http://DOCKER-HOST:3081 |

Zwei HTTP-Ressourcen ohne Pfadumschreibung einrichten. TOURNAMENT_URL und TURBO_URL auf die jeweiligen externen HTTPS-Adressen setzen, ALLOW_HTTP_TEST=0 setzen. Bei getrenntem Newt die vom Connector erreichbare interne Host-IP als BIND_IP setzen und die Ports per Firewall auf den Connector begrenzen. 127.0.0.1 im Newt-Container verweist auf den Container selbst. TRUST_PROXY=1 nur bei genau einem vertrauenswürdigen Proxy mit bereinigten Forwarded-Headern. Danach den Startbefehl wiederholen. Keine Datenbank- oder Gateway-Ports veröffentlichen.

## Optionales MCP für Turbo

Separater HTTPS-Host zum internen Port 3090. Ein externer OAuth-Anbieter muss JWT-Zugriffstoken mit passendem Aussteller, Schlüsseln, Subject und der Audience https://mcp.website.de/mcp ausstellen. Telegram bestätigt Importe. FTB stellt selbst keine OAuth-Token aus.

```dotenv
MCP_ORIGIN=https://mcp.website.de
MCP_ISSUER=https://auth.website.de
MCP_JWKS_URL=https://auth.website.de/.well-known/jwks.json
MCP_SUBJECT=SUBJECT_BEIM_ANBIETER
MCP_ADMIN_ID=NUMERISCHE_TELEGRAM_ADMIN_ID
MCP_PSEUDONYMS=1
MCP_IMPORTS=0
```

Die Beispielwerte in .env ergänzen und anpassen. Ein freigeschaltetes Konto, Scope stats:read. Für Importentwürfe zusätzlich MCP_IMPORTS=1 und Scope imports:draft. Der Admin bestätigt oder verwirft Spiele und Altbilanzen privat mit /importe. MCP_PSEUDONYMS=0 erlaubt Klarnamen. Bei jedem Stack-Befehl mit MCP beide Dateien angeben.

```sh
docker compose -f compose.deploy.yaml -f compose.mcp.yaml up -d --wait
```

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
