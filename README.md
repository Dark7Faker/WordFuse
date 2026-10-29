# Bombenspiel

Ein kleiner Browser-Prototyp mit Spielräumen, Raumcode, serverseitigem Countdown, Wortprüfung gegen die mitgelieferte Wortliste, drei Leben und Rundenchat. Der Python-Server verwendet ausschließlich die Standardbibliothek; eine Datenbank oder kostenpflichtige API ist nicht erforderlich.

## Start unter Linux

1. Python 3.10 oder neuer installieren.
2. Im Ordner `Bomb Game` ein Terminal öffnen.
3. `python3 server.py` ausführen.
4. `http://localhost:8000` im Browser öffnen.

Zum gemeinsamen Spielen im selben WLAN öffnen die anderen Personen `http://<IP-Adresse-des-Computers>:8000`. Die IP-Adresse lässt sich mit `hostname -I` anzeigen. Für Freunde außerhalb des eigenen Netzwerks braucht der Server eine öffentliche Erreichbarkeit. Das ist der nächste Schritt nach dem lokalen Prototyp und hängt von Hosting- und Netzwerklimits ab.

## Wörterlisten

Die drei Originaldateien wurden unverändert nach `data/` kopiert. Für die Buchstabenfolgen verwendet die aktuelle Version die ersten 100 zweibuchstabigen Einträge aus `syllables23.txt`; die Wörterbuchdatei bleibt unverändert. Beim Start lädt der Server die Wortliste einmal in den Arbeitsspeicher. Wörter werden bei der Prüfung ohne Beachtung der Groß-/Kleinschreibung verglichen. Ein bereits korrekt verwendetes Wort in derselben Schreibweise ist für den Rest dieser Runde gesperrt. Spielerbilder werden verkleinert im Raum gehalten und separat geladen, damit sie nicht bei jedem Spielzustandsabruf erneut übertragen werden.

## Spielregeln im Prototyp

- Zwei bis zehn Personen pro Raum; der erste Spieler kann die Runde starten.
- Drei Leben je Spieler; das Wort muss vor Ablauf des serverseitigen Timers abgeschickt werden.
- Ein falsches oder bereits gespieltes Wort kostet keine zusätzliche Zeit; der Zug läuft mit dem vorhandenen Countdown weiter.
- Bei Ablauf verliert die Person am Zug ein Leben; ausgeschiedene Spieler werden übersprungen.
- Der Chat und die Räume bleiben nur erhalten, solange der Serverprozess läuft. Ein Neustart setzt alles zurück. 

Der Server ist für kleine private Runden gedacht. Python-Speicherbedarf und die Gratislimits eines späteren Hosters sollten vor einer öffentlichen Bereitstellung geprüft werden.
