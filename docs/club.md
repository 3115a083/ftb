# FTB mit Homepage und abschaltbarem Turnier

Die [Compose-Datei](../compose.club.yaml) ist eine vollständige Alternative für Dockge mit Turbo, Turnier, Gateway, MCP und bestehender PostgreSQL-Datenbank. Sie verwendet das externe Netzwerk newt. Das normale Deployment bleibt ohne Docker-Socket nutzbar.

## Vor dem Wechsel

1. Datenbank sichern. Bestehenden Compose-Projektnamen, Datenbank-Volume und Secrets beibehalten. Die Vorlage verwendet ftb-deploy und damit üblicherweise ftb-deploy_ftb-deploy-db. Bei einem anderen Projekt den Namen anpassen. Keinen zweiten Stack mit derselben Datenbank starten.
2. Im bisherigen Stack-Verzeichnis die folgenden Werte ermitteln. Die Befehle legen nur bei Bedarf einen neuen Ordner an. Für einen schon vorhandenen Ordner dem App-Nutzer Lese- und Schreibrechte über die Dataset-ACL geben. Einen eigenen Ordner ohne private Dateien verwenden.

```sh
sudo docker compose exec -T turbo id
stat -c '%g' /var/run/docker.sock
openssl rand -hex 32
```

Die Gruppennummer des Sockets ist DOCKER_GID. Der generierte Zufallswert ist FTB_CONTROL_SECRET. FTB_PAGES ist ein absoluter Pfad. Beispiel für einen neuen Ordner mit den IDs des laufenden Turbo-Containers.

```sh
sudo install -d -m 755 -o "$(sudo docker compose exec -T turbo id -u)" -g "$(sudo docker compose exec -T turbo id -g)" "$PWD/pages"
printf 'FTB_PAGES=%s/pages\n' "$PWD"
```

3. Bestehende .env ergänzen. Unter FTB_IMAGE den freigegebenen SHA-Tag eintragen. Das MCP-Plugin nach Aktivierung von content:write erneut autorisieren und die Werkzeugliste aktualisieren.

```dotenv
DOCKER_GID=<Gruppennummer>
FTB_CONTROL_SECRET=<Zufallswert>
FTB_PAGES=<absoluter Pfad>
MCP_CONTENT=1
```

4. Die Compose-Datei in Dockge einsetzen, pullen und neu erstellen. Die Vorlage veröffentlicht keine LAN-Ports. Bei Bedarf vorhandene lokale Portzuordnungen übernehmen.

## Pangolin

Im selben Newt-Site vier getrennte HTTPS-Ressourcen mit HTTP-Zielen und unverändertem Pfad verwenden. Host und X-Forwarded-Proto beibehalten.

| Ressource | Ziel |
| --- | --- |
| Homepage | ftb-static:8080 |
| Turnier inklusive Ersatzseite | ftb-static:8081 |
| Turbo | turbo:3000 |
| MCP einschließlich OAuth | mcp:3000 |

Auf der Turnieradresse liefert der Proxy bei nicht erreichbarem Backend für GET und HEAD die 404.html mit Status 404. Schreibzugriffe erhalten 503. Sobald das Turnier wieder erreichbar ist, wird es automatisch durchgereicht. Keine Cache-Regel für die Ersatzseite einrichten. Für eine eigenständige 404-Seite auf der Homepage /404.html aufrufen. Die Ersatzseite ist kein allgemeiner Ausfallschutz für Newt oder den Host.

## Verwaltung

Im privaten Turbo-Bot unter Zugänge & Einstellungen → Turnier & Homepage starten oder stoppen. Erst nach Ende aller Spiele stoppen. Die Instanz muss bereits als Container existieren. Ein erneutes Stack-Deployment kann sie wieder starten. Turbo, Gateway, MCP und die gemeinsame Datenbank bleiben aktiv.

index.html und 404.html direkt in FTB_PAGES ablegen oder über die jeweiligen Buttons im privaten Bot als vollständiges UTF-8-Dokument bis 96 KiB senden. Ein Upload ersetzt die Datei sofort. Selbstständiges HTML mit eingebettetem CSS und eingebetteten Bildern für die Ersatzseite verwenden. Auf der Homepage sind auch CSS, PNG, JPEG, WebP, ICO und WOFF2 im selben Ordner möglich. JavaScript und Formulare sind gesperrt.

## Sicherheit

Der Steuerdienst ist nur mit dem internen control-Netz verbunden. Niemals einen Port dafür öffnen oder den Dienst über Pangolin freigeben. Der Docker-Socket ermöglicht bei Kompromittierung des Steuerdienstes weitreichenden Zugriff auf den Host. Der Dienst akzeptiert nur Status, Start und Stopp für einen einzelnen, über Projektname, Dienst und zusätzliches Label bestimmten Container. Wer dieses Risiko ausschließen will, bleibt beim bisherigen Stack und bedient das Turnier über Dockge.

MCP_CONTENT ist optional und standardmäßig aus. get_content liefert die aktuelle Revision, set_awards ersetzt die validierte Liste sofort. prepare_rules legt einen formatierten Entwurf an, der unter Zugänge & Einstellungen → Regelwerk-Entwurf im Bot geprüft und veröffentlicht wird. Es werden weder frei ausführbare Regeln noch beliebiges HTML über MCP akzeptiert.
