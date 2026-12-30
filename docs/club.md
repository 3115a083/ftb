# FTB mit Homepage und abschaltbarem Turnier

Die [Compose-Datei](../compose.club.yaml) enthält Turbo, Turnier, Gateway, MCP, PostgreSQL und die statische Website. Kein Dienst braucht Zugriff auf die Docker-API. Das externe Netzwerk heißt newt.

## Umstieg in Dockge

1. Datenbank sichern. Den bisherigen Projektnamen, das Datenbank-Volume und alle bisherigen Zugangsdaten beibehalten. Die Vorlage verwendet ftb-deploy. Bei abweichendem Namen die Vorlage vor dem Wechsel anpassen.
2. Die bestehende Compose-Datei ersetzen. FTB_CONTROL_SECRET und DOCKER_GID aus der .env entfernen. Den bisherigen Ordner FTB_PAGES beibehalten. Bei Neuinstallation einen leeren Ordner anlegen und dem Turbo-Nutzer Schreibrechte geben. Seine IDs zeigt `sudo docker compose exec -T turbo id`.
3. Image aktualisieren und neu erstellen. Falls die vorige Club-Version mit Steuercontainer installiert war, diesen einmalig entfernen. Im bestehenden Stack-Ordner nach dem Aktualisieren der Compose-Datei ausführen. Die Befehle entfernen ausschließlich den früheren Steuercontainer im gleichen Projekt.

```sh
project=$(sudo docker inspect "$(sudo docker compose ps -q turbo)" --format '{{index .Config.Labels "com.docker.compose.project"}}') &&
test -n "$project" &&
sudo docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=turnier-control" | xargs -r sudo docker rm -f
```

## Eine Zeile für den Turnierbetrieb

In der .env von Dockge `TURNIER_SCALE=0` für die Pause oder `TURNIER_SCALE=1` für den Betrieb setzen. Ohne Angabe ist das Turnier aktiv. Anschließend den Stack mit der geänderten Konfiguration neu erstellen oder `sudo docker compose up -d` ausführen. Ein bloßer Neustart übernimmt die Änderung nicht. Vorher laufende Spiele abschließen. Die Datenbank bleibt bestehen.

## Pangolin

Im selben Newt-Site vier getrennte HTTPS-Ressourcen mit HTTP-Zielen und unverändertem Pfad verwenden. Host und X-Forwarded-Proto beibehalten.

| Ressource | Ziel |
| --- | --- |
| Homepage | ftb-static:8080 |
| Turnier inklusive Ersatzseite | ftb-static:8081 |
| Turbo | turbo:3000 |
| MCP einschließlich OAuth | mcp:3000 |

Auf der Turnieradresse liefert der Proxy bei nicht erreichbarem Backend für GET und HEAD die 404.html mit Status 404. Schreibzugriffe erhalten 503. Sobald das Turnier wieder erreichbar ist, wird es automatisch durchgereicht. Keine Cache-Regel für die Ersatzseite einrichten.

## Statische Seiten

index.html und 404.html direkt in FTB_PAGES ablegen oder über Zugänge & Einstellungen → Homepage im privaten Turbo-Bot als vollständiges UTF-8-Dokument bis 96 KiB senden. Ein Upload ersetzt die Datei sofort. Selbstständiges HTML mit eingebettetem CSS und eingebetteten Bildern für die Ersatzseite verwenden. Auf der Homepage sind auch CSS, PNG, JPEG, WebP, ICO und WOFF2 im selben Ordner möglich. JavaScript und Formulare sind gesperrt.

## Statistik und MCP

Die Biergröße wird pro Spiel in Millilitern gespeichert. Bei alten Spielen bleibt sie unbekannt. Die Auswahl im Zeitraumfilter beschränkt Statistik und Export auf die Größe. Über MCP verwenden standings und die Spieleranalyse beerMl mit 330 oder 500. Bei Nachträgen sind beerMl und die Anzahl parade je Person optional.

MCP_CONTENT ist optional und standardmäßig aus. Nach Aktivierung mit MCP_CONTENT=1 erneut autorisieren. get_content liefert die aktuelle Revision, set_awards ersetzt die validierte Liste sofort. prepare_rules legt einen formatierten Entwurf an, der unter Zugänge & Einstellungen → Regelwerk-Entwurf im Bot geprüft und veröffentlicht wird.
